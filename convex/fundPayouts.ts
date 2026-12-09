import { ConvexError, v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { claimEvidenceLimit, claimEvidenceType, claimRef } from "./claimValidators";
import { payoutStatus } from "./fundDecisionValidators";
import { getActiveFundMembership, getCurrentFundMember, requireFundTreasurer } from "./lib/fundAccess";
import { evaluateClaim } from "./lib/fundEligibility";
import { audit, bankDay, bankReferenceAvailable, changeReserved, label, pence, post, requireAccount, requiredBankCheckDay } from "./lib/fundLedger";
import { londonDay } from "./lib/londonCalendar";
import type { fundRole } from "./fundValidators";

const payoutRef = { fundId: v.id("funds"), payoutId: v.id("fundPayouts") };

async function context(ctx: MutationCtx, fundId: Id<"funds">, payoutId: Id<"fundPayouts">) {
  const [actor, payout] = await Promise.all([requireFundTreasurer(ctx, fundId), ctx.db.get("fundPayouts", payoutId)]);
  if (payout?.fundId !== fundId || actor.userId === payout.claimantId) throw new ConvexError("An independent treasurer must handle this payout.");
  const claim = await ctx.db.get("fundClaims", payout.claimId);
  if (claim?.payoutId !== payoutId || claim.fundId !== fundId) throw new ConvexError("Payout unavailable.");
  return { actor, payout, claim };
}

export const detail = query({
  args: claimRef,
  returns: v.union(v.null(), v.object({
    id: v.id("fundPayouts"), state: payoutStatus, amountPence: v.number(), actualPence: v.optional(v.number()),
    loanPence: v.optional(v.number()),
    transferDay: v.optional(v.string()), payee: v.optional(v.string()), bankReference: v.optional(v.string()),
    proofId: v.optional(v.id("fundClaimEvidence")), isSender: v.boolean(), canAct: v.boolean(), canRecover: v.boolean(),
    recordedProof: v.optional(v.object({ id: v.id("fundClaimEvidence"), filename: v.string(), mimeType: claimEvidenceType })),
    isRecorder: v.boolean(), preparationRevision: v.number(), transferAttempt: v.number(), transferRevision: v.number(),
    attemptProof: v.array(v.object({ id: v.id("fundClaimEvidence"), filename: v.string() })),
  })),
  handler: async (ctx, { fundId, id }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    const claim = await ctx.db.get("fundClaims", id);
    if (!actor || claim?.fundId !== fundId || !claim.payoutId) return null;
    const owner = actor.userId === claim.claimantId;
    const isTreasurer = actor.roles.includes("treasurer");
    if (!owner && !isTreasurer) return null;
    const payout = await ctx.db.get("fundPayouts", claim.payoutId);
    if (payout?.fundId !== fundId) return null;
    const [sender, files, loan, proof] = await Promise.all([
      payout.senderId && getActiveFundMembership(ctx, payout.senderId, fundId),
      isTreasurer && !owner && (payout.state === "authorised" || payout.state === "uncertain")
        ? ctx.db.query("fundClaimEvidence").withIndex("by_payout_and_attempt", (q) =>
          q.eq("payoutId", payout._id).eq("transferAttempt", payout.transferAttempt ?? 0)).take(claimEvidenceLimit) : [],
      payout.state === "paid" ? ctx.db.query("fundLoans").withIndex("by_payout", (q) => q.eq("payoutId", payout._id)).unique() : null,
      payout.proofId ? ctx.db.get("fundClaimEvidence", payout.proofId) : null,
    ]);
    return {
      id: payout._id, state: payout.state, amountPence: payout.amountPence, actualPence: payout.actualPence,
      loanPence: loan?.fundId === fundId ? loan.principalPence : undefined,
      transferDay: payout.transferDay, payee: isTreasurer ? payout.payee : undefined,
      bankReference: isTreasurer ? payout.bankReference : undefined, proofId: payout.proofId,
      recordedProof: proof?.claimId === claim._id && proof.purpose === "transfer" ? { id: proof._id, filename: proof.filename, mimeType: proof.mimeType } : undefined,
      isSender: actor.userId === payout.senderId, canAct: !owner && isTreasurer,
      isRecorder: actor.userId === payout.recordedBy, preparationRevision: payout.preparationRevision ?? 0,
      transferAttempt: payout.transferAttempt ?? 0, transferRevision: payout.transferRevision ?? 0,
      attemptProof: files.map(({ _id: id, filename }) => ({ id, filename })),
      canRecover: !owner && isTreasurer && payout.state === "uncertain" && (!sender || !sender.roles.includes("treasurer")),
    };
  },
});

export const resetPreparation = mutation({
  args: { ...payoutRef, reason: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reason }) => {
    const { actor, payout } = await context(ctx, fundId, payoutId);
    if (payout.state !== "prepared") throw new ConvexError("Only a payout awaiting authorisation can be reset.");
    await ctx.db.patch("fundPayouts", payoutId, { state: "reserved", senderId: undefined, payee: undefined });
    await audit(ctx, fundId, actor.userId, "payoutPreparationReset", payoutId, label(reason));
    return null;
  },
});

export const releaseForReview = mutation({
  args: { ...payoutRef, reason: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reason }) => {
    const { actor, payout, claim } = await context(ctx, fundId, payoutId);
    if (payout.state !== "reserved" && payout.state !== "prepared") throw new ConvexError("Resolve the manual transfer before releasing its reservation.");
    const account = await requireAccount(ctx, fundId);
    await changeReserved(ctx, account, -payout.amountPence, Date.now());
    await ctx.db.patch("fundPayouts", payoutId, { state: "released", active: false });
    await ctx.db.patch("fundClaims", claim._id, { payoutId: undefined, status: "submitted" });
    await audit(ctx, fundId, actor.userId, "reservationReleasedForReview", payoutId, label(reason));
    return null;
  },
});

export const prepare = mutation({
  args: { ...payoutRef, payee: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, payee }) => {
    const { actor, payout } = await context(ctx, fundId, payoutId);
    if (payout.state !== "reserved" && !(payout.state === "prepared" && payout.senderId === actor.userId)) throw new ConvexError("Payout unavailable for preparation.");
    const roleSets: Infer<typeof fundRole>[][] = [["treasurer"], ["administrator", "treasurer"], ["treasurer", "administrator"]];
    const members = await Promise.all(roleSets.map((roles) => ctx.db.query("fundMemberships").withIndex("by_fund_status_roles", (q) =>
      q.eq("fundId", fundId).eq("status", "active").eq("roles", roles)).take(3)));
    if (!members.flat().some((member) => member.userId !== payout.claimantId && member.userId !== actor.userId)) {
      throw new ConvexError("Payment on hold until a second independent treasurer is available.");
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: "prepared", senderId: actor.userId, payee: label(payee, 1),
      preparationRevision: (payout.preparationRevision ?? 0) + 1 });
    await audit(ctx, fundId, actor.userId, "payoutPrepared", payoutId);
    return null;
  },
});

export const authorise = mutation({
  args: { ...payoutRef, reviewedRevision: v.number() }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reviewedRevision }) => {
    const { actor, payout, claim } = await context(ctx, fundId, payoutId);
    if ((payout.preparationRevision ?? 0) !== reviewedRevision) throw new ConvexError("The preparation changed. Review the current payee before authorising.");
    if (payout.state === "authorised" && payout.authorisedBy === actor.userId) return null;
    if (payout.state !== "prepared" || !payout.senderId || payout.senderId === actor.userId) throw new ConvexError("A treasurer who did not prepare the payment must authorise it.");
    const sender = await getActiveFundMembership(ctx, payout.senderId, fundId);
    const claimant = await getActiveFundMembership(ctx, payout.claimantId, fundId);
    const vote = await ctx.db.get("fundVotes", payout.voteId);
    const review = await evaluateClaim(ctx, claim, Date.now(), payoutId);
    if (!sender?.roles.includes("treasurer") || !claimant || vote?.status !== "passed") throw new ConvexError("Payment on hold. Review current fund access and the approved vote.");
    if (!review || review.limits.maximum < payout.amountPence ||
        (review.limits.exception && !vote.limits.exception) || (vote.loanPence && (!review.rules.allowLoans ||
          (vote.loanPlan && vote.loanPlan.firstDueDay <= londonDay(Date.now()))))) {
      throw new ConvexError(review?.limits.reasons[0] ?? "Payment on hold. The proposal no longer fits the current rules.");
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: "authorised", authorisedBy: actor.userId });
    await audit(ctx, fundId, actor.userId, "transferAuthorised", payoutId);
    return null;
  },
});

export const uncertain = mutation({
  args: { ...payoutRef, reason: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reason }) => {
    const { actor, payout } = await context(ctx, fundId, payoutId);
    if (payout.state !== "authorised" && payout.state !== "sent") {
      throw new ConvexError("Transfer unavailable.");
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: "uncertain" });
    await audit(ctx, fundId, actor.userId, "transferUncertain", payoutId, label(reason));
    return null;
  },
});

export const resolveNoTransfer = mutation({
  args: { ...payoutRef, reviewedAttempt: v.number(), reviewedRevision: v.number(), reason: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reviewedAttempt, reviewedRevision, reason }) => {
    const { actor, payout } = await context(ctx, fundId, payoutId);
    if (payout.state !== "uncertain" || payout.senderId === actor.userId || payout.recordedBy === actor.userId) {
      throw new ConvexError("A treasurer who did not send or record the transfer must verify the bank before reopening it.");
    }
    const attempt = payout.transferAttempt ?? 0;
    if (attempt !== reviewedAttempt || (payout.transferRevision ?? 0) !== reviewedRevision) {
      throw new ConvexError("The transfer changed. Review the current attempt and check the bank again before reopening it.");
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: "reserved", senderId: undefined, authorisedBy: undefined,
      payee: undefined, transferDay: undefined, bankReference: undefined, bankReferenceKey: undefined,
      actualPence: undefined, proofId: undefined, recordedBy: undefined, transferAttempt: attempt + 1 });
    await audit(ctx, fundId, actor.userId, "bankVerifiedNoTransfer", payoutId, label(reason));
    return null;
  },
});

export const recordTransfer = mutation({
  args: { ...payoutRef, day: v.string(), reference: v.string(), amountPence: v.number(), proofId: v.id("fundClaimEvidence") },
  returns: v.null(),
  handler: async (ctx, { fundId, payoutId, day, reference, amountPence, proofId }) => {
    const { actor, payout } = await context(ctx, fundId, payoutId);
    const ref = label(reference);
    if (payout.state === "sent" && payout.transferDay === day && payout.bankReference === ref &&
        payout.actualPence === amountPence && payout.proofId === proofId && (payout.recordedBy ?? payout.senderId) === actor.userId) return null;
    const sender = payout.senderId && await getActiveFundMembership(ctx, payout.senderId, fundId);
    const replacement = payout.state === "uncertain" && (!sender || !sender.roles.includes("treasurer"));
    if ((payout.state !== "authorised" && payout.state !== "uncertain") || (payout.senderId !== actor.userId && !replacement)) {
      throw new ConvexError("The designated sender must record the transfer proof.");
    }
    const proof = await ctx.db.get("fundClaimEvidence", proofId);
    if (proof?.claimId !== payout.claimId || proof.purpose !== "transfer" || proof.payoutId !== payoutId ||
        proof.transferAttempt !== (payout.transferAttempt ?? 0)) throw new ConvexError("Attach proof from this transfer attempt.");
    const account = await requireAccount(ctx, fundId);
    if (bankDay(day, Date.now()) < account.openingDay) throw new ConvexError("The transfer date predates the fund's opening balance.");
    pence(amountPence, 1);
    const bankReferenceKey = await bankReferenceAvailable(ctx, fundId, ref, payoutId);
    if (!bankReferenceKey) throw new ConvexError("This bank reference is already recorded.");
    await ctx.db.patch("fundPayouts", payoutId, { state: "sent", transferDay: day, bankReference: ref, bankReferenceKey,
      actualPence: amountPence, proofId, recordedBy: actor.userId, transferRevision: (payout.transferRevision ?? 0) + 1 });
    await audit(ctx, fundId, actor.userId, "transferRecorded", payoutId);
    return null;
  },
});

export const confirm = mutation({
  args: { ...payoutRef, reviewedRevision: v.number(), discrepancyReason: v.optional(v.string()) }, returns: v.id("fundLedgerEntries"),
  handler: async (ctx, { fundId, payoutId, reviewedRevision, discrepancyReason }) => {
    const { actor, payout, claim } = await context(ctx, fundId, payoutId);
    if (payout.senderId === actor.userId || payout.recordedBy === actor.userId) throw new ConvexError("A treasurer who did not send or record the transfer must confirm it.");
    if ((payout.transferRevision ?? 0) !== reviewedRevision) throw new ConvexError("The recorded transfer changed. Review the current transfer before confirming.");
    if (payout.state === "paid" && payout.entryId) return payout.entryId;
    const { transferDay, bankReference, bankReferenceKey, actualPence, proofId } = payout;
    if ((payout.state !== "sent" && payout.state !== "uncertain") || !transferDay || !bankReference || !bankReferenceKey || !actualPence || !proofId) {
      throw new ConvexError("Record the actual transfer and attach proof before confirming it.");
    }
    const [account, vote, review] = await Promise.all([
      requireAccount(ctx, fundId), ctx.db.get("fundVotes", payout.voteId), evaluateClaim(ctx, claim, Date.now(), payoutId),
    ]);
    if (!await bankReferenceAvailable(ctx, fundId, bankReference, payoutId)) throw new ConvexError("This bank reference is already posted. Review the bank entries before confirming.");
    const discrepancy = actualPence !== payout.amountPence || !review || review.limits.maximum < actualPence;
    const reason = discrepancy ? label(discrepancyReason ?? "") : undefined;
    const now = Date.now();
    const entryId = await post(ctx, account, { fundId, day: transferDay, cashPence: -actualPence,
      kind: "payout", actorId: actor.userId, reference: bankReference, referenceKey: bankReferenceKey, payoutId, reason });
    await changeReserved(ctx, account, -payout.amountPence, now);
    if (discrepancy) {
      const previousRequiredDay = await requiredBankCheckDay(ctx, account);
      await ctx.db.patch("fundLedgerAccounts", account._id, { bankCheckNeeded: true,
        bankCheckRequiredThrough: previousRequiredDay && previousRequiredDay > transferDay ? previousRequiredDay : transferDay });
      await audit(ctx, fundId, actor.userId, "transferDiscrepancy", payoutId, reason);
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: "paid", active: false, settledDay: transferDay, entryId, confirmedBy: actor.userId });
    await ctx.db.patch("fundClaims", claim._id, { status: "paid", holdReason: undefined });
    if (vote?.loanPence && vote.loanTerms) {
      const principalPence = Math.min(actualPence, vote.loanPence);
      await ctx.db.insert("fundLoans", { fundId, payoutId, borrowerId: payout.claimantId, terms: vote.loanTerms, principalPence,
        outstandingPence: principalPence, plan: vote.loanPlan });
    }
    return entryId;
  },
});
