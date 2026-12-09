import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { paginated } from "./fundValidators";
import { getCurrentFundMember, requireFundTreasurer } from "./lib/fundAccess";
import { audit, bankDay, bankReferenceAvailable, cashAt, getAccount, label, pence, post, requireAccount, requiredBankCheckDay } from "./lib/fundLedger";

const fund = { fundId: v.id("funds") };
const receiptRef = { ...fund, receiptId: v.id("fundReceipts") };
const allocation = v.object({ obligationId: v.id("fundContributionObligations"), amountPence: v.number() });
const empty = { page: [], continueCursor: "", isDone: true };

export const checkBank = mutation({
  args: { ...fund, day: v.string(), bankPence: v.number(), reason: v.string() }, returns: v.id("fundBankChecks"),
  handler: async (ctx, { fundId, day, bankPence, reason }) => {
    const actor = await requireFundTreasurer(ctx, fundId);
    const now = Date.now();
    bankDay(day, now);
    pence(bankPence);
    const reference = label(reason);
    let account = await getAccount(ctx, fundId);
    if (!account) {
      const id = await ctx.db.insert("fundLedgerAccounts", {
        fundId, openingDay: day, openingPence: bankPence, balancePence: 0, receivedPence: 0, payoutPence: 0,
        reservedPence: 0, bankCheckNeeded: true,
      });
      const opening = await requireAccount(ctx, fundId);
      await post(ctx, opening, { fundId, day, cashPence: bankPence, kind: "opening", actorId: actor.userId, reference });
      account = await ctx.db.get("fundLedgerAccounts", id);
      if (!account) throw new Error("Opening account was not recorded.");
    }
    const previous = account.lastCheckId ? await ctx.db.get("fundBankChecks", account.lastCheckId) : null;
    if (day < (previous?.day ?? account.openingDay)) throw new ConvexError("Choose the date of the last bank check or a later closing date.");
    const { balancePence: ledgerPence } = await cashAt(ctx, account, day, now);
    const differencePence = bankPence - ledgerPence;
    // Legacy accounts recorded the flag without the date of the discrepancy.
    const requiredThrough = await requiredBankCheckDay(ctx, account);
    const clearsCheck = differencePence === 0 && (!requiredThrough || day >= requiredThrough);
    if (previous?.day === day && previous.bankPence === bankPence && previous.ledgerPence === ledgerPence &&
        previous.reason === reference && previous.reviewerId === actor.userId && !account.bankCheckNeeded) return previous._id;
    const id = await ctx.db.insert("fundBankChecks", { fundId, day, ledgerPence, bankPence, differencePence, reviewerId: actor.userId, reason: reference });
    await ctx.db.patch("fundLedgerAccounts", account._id, {
      lastCheckId: id, bankCheckNeeded: !clearsCheck,
      bankCheckRequiredThrough: clearsCheck ? undefined : requiredThrough && requiredThrough > day ? requiredThrough : day,
      lastMatchedDay: differencePence === 0 ? day : account.lastMatchedDay,
    });
    await audit(ctx, fundId, actor.userId, differencePence === 0 ? "bankMatched" : "bankDiscrepancy", id, reference);
    return id;
  },
});

async function applyAllocations(ctx: MutationCtx, receipt: Doc<"fundReceipts">, actorId: Id<"users">, items: { obligationId: Id<"fundContributionObligations">; amountPence: number }[]) {
  if (receipt.reversed || items.length > 24) throw new ConvexError("Choose up to 24 obligations on an active receipt.");
  const prior = await ctx.db.query("fundReceiptAllocations").withIndex("by_receipt", (q) => q.eq("receiptId", receipt._id)).take(121);
  if (prior.length + items.length > 120) throw new ConvexError("This receipt already has the maximum number of allocations.");
  let unappliedPence = receipt.unappliedPence;
  for (const item of items) {
    pence(item.amountPence, 1);
    const obligation = await ctx.db.get("fundContributionObligations", item.obligationId);
    if (obligation?.fundId !== receipt.fundId || obligation.membershipId !== receipt.membershipId) throw new ConvexError("Select an obligation for this member.");
    const paidPence = (obligation.paidPence ?? 0) + item.amountPence;
    unappliedPence -= item.amountPence;
    if (unappliedPence < 0 || paidPence > obligation.amountPence) throw new ConvexError("The allocation exceeds the receipt or the outstanding obligation.");
    await ctx.db.patch("fundContributionObligations", obligation._id, { paidPence });
    await ctx.db.insert("fundReceiptAllocations", { receiptId: receipt._id, obligationId: obligation._id, amountPence: item.amountPence, actorId });
  }
  await ctx.db.patch("fundReceipts", receipt._id, { unappliedPence });
  if (items.length) await audit(ctx, receipt.fundId, actorId, "receiptAllocated", receipt._id);
}

async function postReceipt(ctx: MutationCtx, account: Doc<"fundLedgerAccounts">, entry: {
  membershipId: Id<"fundMemberships">; day: string; amountPence: number; reference: string; actorId: Id<"users">;
  referenceKey?: string; linkedId?: Id<"fundLedgerEntries">;
}, allocations: { obligationId: Id<"fundContributionObligations">; amountPence: number }[]) {
  const { amountPence, ...fields } = entry;
  const entryId = await post(ctx, account, { ...fields, fundId: account.fundId, cashPence: amountPence, kind: "receipt" });
  const receiptId = await ctx.db.insert("fundReceipts", { fundId: account.fundId, membershipId: entry.membershipId, entryId,
    amountPence, unappliedPence: amountPence, classifiedPence: 0, reversed: false });
  const receipt = await ctx.db.get("fundReceipts", receiptId);
  if (!receipt) throw new Error("Receipt was not recorded.");
  if (allocations.length) await applyAllocations(ctx, receipt, entry.actorId, allocations);
  return receiptId;
}

export const recordReceipt = mutation({
  args: { ...fund, membershipId: v.id("fundMemberships"), day: v.string(), reference: v.string(), amountPence: v.number(), allocations: v.array(allocation) },
  returns: v.id("fundReceipts"),
  handler: async (ctx, { fundId, membershipId, day, amountPence, reference, allocations }) => {
    const [actor, account, member] = await Promise.all([requireFundTreasurer(ctx, fundId), requireAccount(ctx, fundId), ctx.db.get("fundMemberships", membershipId)]);
    if (member?.fundId !== fundId) throw new ConvexError("Member unavailable.");
    bankDay(day, Date.now());
    pence(amountPence, 1);
    const bankRef = label(reference);
    const referenceKey = await bankReferenceAvailable(ctx, fundId, bankRef);
    if (!referenceKey) throw new ConvexError("This bank reference is already recorded.");
    return postReceipt(ctx, account, { day, amountPence, actorId: actor.userId, reference: bankRef, referenceKey, membershipId }, allocations);
  },
});

async function authorizedReceipt(ctx: MutationCtx, fundId: Id<"funds">, receiptId: Id<"fundReceipts">) {
  const [actor, receipt] = await Promise.all([requireFundTreasurer(ctx, fundId), ctx.db.get("fundReceipts", receiptId)]);
  if (receipt?.fundId !== fundId) throw new ConvexError("Receipt unavailable.");
  return { actor, receipt };
}

export const replaceReceipt = mutation({
  args: { ...receiptRef, membershipId: v.id("fundMemberships"), allocations: v.array(allocation) },
  returns: v.id("fundReceipts"),
  handler: async (ctx, { fundId, receiptId, membershipId, allocations }) => {
    const { actor, receipt } = await authorizedReceipt(ctx, fundId, receiptId);
    if (!receipt.reversed || receipt.replacedBy) throw new ConvexError("Choose a reversed receipt without a replacement.");
    const [account, original, member, reversal] = await Promise.all([
      requireAccount(ctx, fundId), ctx.db.get("fundLedgerEntries", receipt.entryId), ctx.db.get("fundMemberships", membershipId),
      ctx.db.query("fundLedgerEntries").withIndex("by_linked_and_kind", (q) =>
        q.eq("linkedId", receipt.entryId).eq("kind", "receiptReversal")).unique(),
    ]);
    if (member?.fundId !== fundId || original?.fundId !== fundId || reversal?.fundId !== fundId) throw new ConvexError("Receipt or member unavailable.");
    // The original posting keeps its unique bank reference key for the whole chain.
    const replacement = await postReceipt(ctx, account, { membershipId, day: reversal.day, amountPence: receipt.amountPence,
      reference: original.reference, linkedId: original._id, actorId: actor.userId }, allocations);
    await ctx.db.patch("fundReceipts", receiptId, { replacedBy: replacement });
    await audit(ctx, fundId, actor.userId, "receiptReplaced", replacement);
    return replacement;
  },
});

export const allocate = mutation({
  args: { ...receiptRef, allocations: v.array(allocation), expectedUnappliedPence: v.number() }, returns: v.null(),
  handler: async (ctx, { fundId, receiptId, allocations, expectedUnappliedPence }) => {
    const { actor, receipt } = await authorizedReceipt(ctx, fundId, receiptId);
    if (receipt.unappliedPence !== expectedUnappliedPence) throw new ConvexError("The available amount changed. Review the receipt again.");
    await applyAllocations(ctx, receipt, actor.userId, allocations);
    return null;
  },
});

export const classifyRemainder = mutation({
  args: { ...receiptRef, reason: v.string(), expectedUnappliedPence: v.number() }, returns: v.null(),
  handler: async (ctx, { fundId, receiptId, reason, expectedUnappliedPence }) => {
    const { actor, receipt } = await authorizedReceipt(ctx, fundId, receiptId);
    if (receipt.reversed || !receipt.unappliedPence || receipt.unappliedPence !== expectedUnappliedPence) throw new ConvexError("The available amount changed. Review the receipt again.");
    await ctx.db.patch("fundReceipts", receiptId, { unappliedPence: 0, classifiedPence: receipt.classifiedPence + receipt.unappliedPence });
    await audit(ctx, fundId, actor.userId, "receiptRemainderClassified", receiptId, label(reason));
    return null;
  },
});

export const reverseReceipt = mutation({
  args: { ...receiptRef, day: v.string(), reason: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, receiptId, day, reason }) => {
    const { actor, receipt } = await authorizedReceipt(ctx, fundId, receiptId);
    if (receipt.reversed) return null;
    const account = await requireAccount(ctx, fundId);
    const original = await ctx.db.get("fundLedgerEntries", receipt.entryId);
    if (!original || bankDay(day, Date.now()) < original.day) throw new ConvexError("Choose the original receipt date or a later bank date.");
    const memo = label(reason);
    const allocations = await ctx.db.query("fundReceiptAllocations").withIndex("by_receipt", (q) => q.eq("receiptId", receiptId)).take(120);
    for (const entry of allocations) {
      const obligation = await ctx.db.get("fundContributionObligations", entry.obligationId);
      if (!obligation) throw new ConvexError("An allocated obligation is unavailable.");
      await ctx.db.patch("fundContributionObligations", obligation._id, { paidPence: pence((obligation.paidPence ?? 0) - entry.amountPence) });
    }
    await post(ctx, account, { fundId, day, cashPence: -receipt.amountPence, kind: "receiptReversal", actorId: actor.userId,
      reference: original.reference, linkedId: original._id, membershipId: receipt.membershipId, reason: memo });
    await ctx.db.patch("fundReceipts", receiptId, { reversed: true, unappliedPence: 0 });
    return null;
  },
});

export const adjust = mutation({
  args: { ...fund, entryId: v.id("fundLedgerEntries"), day: v.string(), cashPence: v.number(), reason: v.string(), reference: v.string() }, returns: v.id("fundLedgerEntries"),
  handler: async (ctx, { fundId, entryId, day, cashPence, reason, reference }) => {
    const [actor, account, entry] = await Promise.all([requireFundTreasurer(ctx, fundId), requireAccount(ctx, fundId), ctx.db.get("fundLedgerEntries", entryId)]);
    if (entry?.fundId !== fundId || bankDay(day, Date.now()) < entry.day || !cashPence) throw new ConvexError("Choose a linked entry, adjustment amount and valid bank date.");
    if (entry.kind === "receipt") throw new ConvexError("Use the receipt reversal workflow to correct allocated money.");
    pence(Math.abs(cashPence), 1);
    const ref = label(reference);
    const referenceKey = await bankReferenceAvailable(ctx, fundId, ref);
    if (!referenceKey) throw new ConvexError("This bank reference is already recorded.");
    const kind = entry.kind === "payout" || entry.kind === "payoutCorrection" ? "payoutCorrection" : "adjustment";
    return post(ctx, account, { fundId, day, cashPence, kind, actorId: actor.userId, reference: ref,
      referenceKey, linkedId: entryId, payoutId: entry.payoutId, reason: label(reason) });
  },
});

export const receipts = query({
  args: { ...fund, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundReceipts"), entryId: v.id("fundLedgerEntries"), name: v.string(),
    day: v.string(), reference: v.string(), amountPence: v.number(), unappliedPence: v.number(),
    reversed: v.boolean(), replaced: v.boolean(), membershipId: v.id("fundMemberships") })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    if (!actor?.roles.includes("treasurer")) return empty;
    const page = await ctx.db.query("fundReceipts").withIndex("by_fund", (q) => q.eq("fundId", fundId)).order("desc").paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async (receipt) => {
      const [entry, membership] = await Promise.all([ctx.db.get("fundLedgerEntries", receipt.entryId), ctx.db.get("fundMemberships", receipt.membershipId)]);
      const person = membership ? await ctx.db.get("users", membership.userId) : null;
      return { id: receipt._id, entryId: receipt.entryId, membershipId: receipt.membershipId, name: person?.name || person?.email || "Fund member",
        day: entry?.day ?? "", reference: entry?.reference ?? "", amountPence: receipt.amountPence, unappliedPence: receipt.unappliedPence,
        reversed: receipt.reversed, replaced: !!receipt.replacedBy };
    })) };
  },
});

export const checks = query({
  args: { ...fund, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundBankChecks"), day: v.string(), bankPence: v.number(), ledgerPence: v.number(), differencePence: v.number(), reason: v.string(), reviewer: v.string() })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    if (!actor?.roles.includes("treasurer")) return empty;
    const page = await ctx.db.query("fundBankChecks").withIndex("by_fund_and_day", (q) => q.eq("fundId", fundId)).order("desc").paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async ({ _id: id, day, bankPence, ledgerPence, differencePence, reason, reviewerId }) => {
      const user = await ctx.db.get("users", reviewerId);
      return { id, day, bankPence, ledgerPence, differencePence, reason, reviewer: user?.name || user?.email || "Fund treasurer" };
    })) };
  },
});

export const entries = query({
  args: { ...fund, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundLedgerEntries"), day: v.string(), kind: v.string(), cashPence: v.number(), reference: v.string(), reason: v.optional(v.string()) })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    if (!(await getCurrentFundMember(ctx, fundId))?.roles.includes("treasurer")) return empty;
    const page = await ctx.db.query("fundLedgerEntries").withIndex("by_fund_and_day", (q) => q.eq("fundId", fundId)).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map(({ _id: id, day, kind, cashPence, reference, reason }) => ({ id, day, kind, cashPence, reference, reason })) };
  },
});
