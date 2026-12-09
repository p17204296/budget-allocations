import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { membershipStatus, paginated, paymentVisibility } from "./fundValidators";
import { activeAt, contributionObligation, contributionProgram, updateContributionMonth } from "./lib/contributionSchedule";
import { getCurrentFundMember, requireFundAdministrator, requireFundTreasurer } from "./lib/fundAccess";
import { audit } from "./lib/fundLedger";
import { londonMidnight, londonMonth, validateContributionMonth } from "./lib/londonCalendar";
import { currentConstitution } from "./lib/publishConstitution";
import { fundMemberDisplayName } from "./lib/constitutionConsent";

const fund = { fundId: v.id("funds") };
const member = { ...fund, membershipId: v.id("fundMemberships") };
const optionalMember = { ...fund, membershipId: v.optional(v.id("fundMemberships")) };
const memberMonth = { ...member, month: v.string() };
const emptyPage = { page: [], isDone: true, continueCursor: "" };

function referenceText(value: string) {
  const text = value.trim();
  if (text.length < 3 || text.length > 300) throw new ConvexError("Enter a reason and approval reference within 300 characters.");
  return text;
}

export const summary = query({
  args: fund,
  returns: v.union(v.null(), v.object({
    scheduledPence: v.number(), firstMonth: v.union(v.string(), v.null()), nextMonth: v.union(v.string(), v.null()), canManage: v.boolean(),
    paymentVisibility, canViewRoster: v.boolean(),
  })),
  handler: async (ctx, { fundId }) => {
    const membership = await getCurrentFundMember(ctx, fundId);
    if (!membership) return null;
    const [program, record] = await Promise.all([contributionProgram(ctx, fundId), ctx.db.get("funds", fundId)]);
    if (!record) return null;
    const visibility = record.paymentVisibility ?? "treasurers";
    const canManage = membership.roles.includes("treasurer");
    return {
      scheduledPence: program?.scheduledPence ?? 0, firstMonth: program?.firstMonth ?? null, nextMonth: program?.nextMonth ?? null,
      canManage, paymentVisibility: visibility, canViewRoster: canManage || visibility === "members",
    };
  },
});

export const setPaymentVisibility = mutation({
  args: { ...fund, visibility: paymentVisibility }, returns: v.null(),
  handler: async (ctx, { fundId, visibility }) => {
    const administrator = await requireFundAdministrator(ctx, fundId);
    const record = await ctx.db.get("funds", fundId);
    if (!record) throw new ConvexError("Fund unavailable.");
    if ((record.paymentVisibility ?? "treasurers") === visibility) return null;
    await ctx.db.patch("funds", fundId, { paymentVisibility: visibility });
    await audit(ctx, fundId, administrator.userId, "paymentVisibilityChanged", fundId,
      visibility === "members" ? "Shared with active fund members" : "Limited to treasurers");
    return null;
  },
});

export const start = mutation({
  args: { ...fund, firstMonth: v.string(), approvalReference: v.string() }, returns: v.id("fundContributionPrograms"),
  handler: async (ctx, { fundId, firstMonth, approvalReference }) => {
    const treasurer = await requireFundTreasurer(ctx, fundId);
    validateContributionMonth(firstMonth);
    const reference = referenceText(approvalReference);
    const existing = await contributionProgram(ctx, fundId);
    if (existing) {
      if (existing.firstMonth === firstMonth && existing.approvalReference === reference) return existing._id;
      throw new ConvexError("The first contribution month is already recorded.");
    }
    if (!await currentConstitution(ctx, fundId, londonMidnight(`${firstMonth}-01`))) {
      throw new ConvexError("Choose a first month with a constitution effective at the start of that month.");
    }
    const programId = await ctx.db.insert("fundContributionPrograms", {
      fundId, firstMonth, nextMonth: firstMonth, memberCursor: null, scheduledPence: 0, approvedBy: treasurer.userId, approvalReference: reference,
    });
    if (firstMonth <= londonMonth(Date.now())) await ctx.scheduler.runAfter(0, internal.fundContributionScheduler.process, { programId });
    return programId;
  },
});

async function visibleMembership(ctx: QueryCtx, fundId: Id<"funds">, membershipId?: Id<"fundMemberships">) {
  const actor = await getCurrentFundMember(ctx, fundId);
  if (!actor || !membershipId || actor._id === membershipId) return actor;
  if (!actor.roles.includes("treasurer")) return null;
  const selected = await ctx.db.get("fundMemberships", membershipId);
  return selected?.fundId === fundId ? selected : null;
}

export const list = query({
  args: { ...optionalMember, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundContributionObligations"), month: v.string(), dueAt: v.number(),
    originalPence: v.number(), amountPence: v.number(), paidPence: v.number(), revision: v.number() })),
  handler: async (ctx, { fundId, membershipId, paginationOpts }) => {
    const selected = await visibleMembership(ctx, fundId, membershipId);
    if (!selected) return emptyPage;
    const page = await ctx.db.query("fundContributionObligations").withIndex("by_membership_and_month", (q) =>
      q.eq("membershipId", selected._id)).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map(({ _id: id, month, dueAt, originalPence, amountPence, paidPence, revision }) => ({
      id, month, dueAt, originalPence, amountPence, paidPence: paidPence ?? 0, revision,
    })) };
  },
});

export const members = query({
  args: { ...fund, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundMemberships"), name: v.string(), status: membershipStatus })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    if (!actor?.roles.includes("treasurer")) return emptyPage;
    const page = await ctx.db.query("fundMemberships").withIndex("by_fund_and_user", (q) => q.eq("fundId", fundId)).paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async (item) => {
      const user = await ctx.db.get("users", item.userId);
      return { id: item._id, name: user?.name || user?.email || "Fund member", status: item.status };
    })) };
  },
});

export const monthRoster = query({
  args: { ...fund, month: v.string(), payment: v.union(v.literal("all"), v.literal("outstanding"), v.literal("paid")), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({
    id: v.id("fundContributionObligations"), membershipId: v.id("fundMemberships"), name: v.string(),
    duePence: v.number(), paidPence: v.number(),
  })),
  handler: async (ctx, { fundId, month, payment, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    if (!actor) return emptyPage;
    const treasurer = actor.roles.includes("treasurer");
    if (!treasurer && (await ctx.db.get("funds", fundId))?.paymentVisibility !== "members") return emptyPage;
    validateContributionMonth(month);
    const page = await ctx.db.query("fundContributionObligations").withIndex("by_fund_and_month", (q) =>
      q.eq("fundId", fundId).eq("month", month)).paginate({ ...paginationOpts, maximumRowsRead: 32 });
    const rows = await Promise.all(page.page.filter(({ amountPence, paidPence = 0 }) => {
      if (payment === "all") return true;
      return amountPence > 0 && (payment === "outstanding" ? paidPence < amountPence : paidPence >= amountPence);
    }).map(async (row) => {
      const member = await ctx.db.get("fundMemberships", row.membershipId);
      if (!treasurer && (member?.fundId !== fundId || member.status !== "active")) return null;
      const name = member?.fundId === fundId ? await fundMemberDisplayName(ctx, fundId, member.userId) : null;
      return { id: row._id, membershipId: row.membershipId, name: name ?? "Fund member", duePence: row.amountPence, paidPence: row.paidPence ?? 0 };
    }));
    return { ...page, page: rows.filter((row) => row !== null) };
  },
});

export const changeSchedule = mutation({
  args: { ...memberMonth, included: v.boolean(), approvalReference: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, membershipId, month, included, approvalReference }) => {
    const actor = await requireFundTreasurer(ctx, fundId);
    validateContributionMonth(month);
    const reference = referenceText(approvalReference);
    const [program, membership] = await Promise.all([contributionProgram(ctx, fundId), ctx.db.get("fundMemberships", membershipId)]);
    if (!program || membership?.fundId !== fundId) throw new ConvexError("Contribution schedule unavailable.");
    if (month < program.firstMonth || month <= londonMonth(Date.now())) throw new ConvexError("Choose a future contribution month. Use a correction for a past obligation.");
    const latest = await ctx.db.query("fundContributionSchedules").withIndex("by_membership_and_month", (q) =>
      q.eq("membershipId", membershipId).eq("month", month)).order("desc").first();
    if (latest?.included === included && latest.approvalReference === reference) return null;
    await ctx.db.insert("fundContributionSchedules", { fundId, membershipId, month, included, approvedBy: actor.userId, approvalReference: reference });
    return null;
  },
});

export const obligation = query({
  args: memberMonth,
  returns: v.union(v.null(), v.object({ amountPence: v.number(), revision: v.number() })),
  handler: async (ctx, { fundId, membershipId, month }) => {
    const selected = await visibleMembership(ctx, fundId, membershipId);
    if (!selected) return null;
    const record = await contributionObligation(ctx, selected._id, month);
    return record ? { amountPence: record.amountPence, revision: record.revision } : null;
  },
});

export const correct = mutation({
  args: { ...memberMonth, expectedRevision: v.union(v.number(), v.null()), amountPence: v.number(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { fundId, membershipId, month, expectedRevision, amountPence, reason }) => {
    const actor = await requireFundTreasurer(ctx, fundId);
    const memo = referenceText(reason);
    validateContributionMonth(month);
    if (!Number.isSafeInteger(amountPence) || amountPence < 0) throw new ConvexError("Enter a valid amount in pounds and pence.");
    const [program, membership, record] = await Promise.all([
      contributionProgram(ctx, fundId), ctx.db.get("fundMemberships", membershipId), contributionObligation(ctx, membershipId, month),
    ]);
    if (!program || membership?.fundId !== fundId) throw new ConvexError("Contribution unavailable.");
    if (month < program.firstMonth || month >= program.nextMonth) throw new ConvexError("Choose a month that has already been scheduled.");
    if ((record?.revision ?? null) !== expectedRevision) throw new ConvexError("The amount changed. Review the latest obligation before applying a correction.");
    const beforePence = record?.amountPence ?? 0;
    if (amountPence < (record?.paidPence ?? 0)) throw new ConvexError("Reverse or reallocate the posted receipt before reducing the obligation below its paid amount.");
    if (beforePence === amountPence) throw new ConvexError("Enter a different amount for the correction.");
    const scheduledPence = program.scheduledPence + (amountPence - beforePence);
    if (!Number.isSafeInteger(scheduledPence)) throw new ConvexError("The scheduled contribution total exceeds the supported amount.");
    let obligationId: Id<"fundContributionObligations">;
    if (record) {
      obligationId = record._id;
      await ctx.db.patch("fundContributionObligations", record._id, { amountPence, revision: record.revision + 1 });
    } else {
      const dueAt = londonMidnight(`${month}-01`);
      const version = await currentConstitution(ctx, fundId, dueAt);
      if (!version || !await activeAt(ctx, membership, dueAt)) throw new ConvexError("This person did not have an active membership when the obligation was due.");
      obligationId = await ctx.db.insert("fundContributionObligations", {
        fundId, membershipId, month, dueAt, originalPence: 0, amountPence, versionId: version._id, revision: 1,
      });
    }
    await ctx.db.insert("fundContributionCorrections", {
      fundId, membershipId, obligationId, month, beforePence, afterPence: amountPence, reason: memo, reviewedBy: actor.userId,
    });
    await ctx.db.patch("fundContributionPrograms", program._id, { scheduledPence });
    await updateContributionMonth(ctx, fundId, month, amountPence - beforePence);
    return null;
  },
});

export const corrections = query({
  args: { ...member, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({
    id: v.id("fundContributionCorrections"), month: v.string(), beforePence: v.number(), afterPence: v.number(), reason: v.string(), reviewedAt: v.number(), reviewer: v.string(),
  })),
  handler: async (ctx, { fundId, membershipId, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    if (!actor?.roles.includes("treasurer") || (await ctx.db.get("fundMemberships", membershipId))?.fundId !== fundId) return emptyPage;
    const page = await ctx.db.query("fundContributionCorrections").withIndex("by_membership_and_month", (q) =>
      q.eq("membershipId", membershipId)).order("desc").paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async (item) => {
      const user = await ctx.db.get("users", item.reviewedBy);
      return { id: item._id, month: item.month, beforePence: item.beforePence, afterPence: item.afterPence,
        reason: item.reason, reviewedAt: item._creationTime, reviewer: user?.name || user?.email || "Fund treasurer" };
    })) };
  },
});

export const scheduleChanges = query({
  args: { ...member, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundContributionSchedules"), month: v.string(), included: v.boolean(), approvalReference: v.string() })),
  handler: async (ctx, { fundId, membershipId, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    if (!actor?.roles.includes("treasurer") || (await ctx.db.get("fundMemberships", membershipId))?.fundId !== fundId) return emptyPage;
    const page = await ctx.db.query("fundContributionSchedules").withIndex("by_membership_and_month", (q) =>
      q.eq("membershipId", membershipId)).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map(({ _id: id, month, included, approvalReference }) => ({ id, month, included, approvalReference })) };
  },
});
