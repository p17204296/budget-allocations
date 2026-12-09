import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { proposedFundRules } from "./constitutionRules";
import { contributionMonth, contributionObligation, includedForMonth, updateContributionMonth } from "./lib/contributionSchedule";
import { londonMidnight, londonMonth, monthAfter } from "./lib/londonCalendar";
import { currentConstitution } from "./lib/publishConstitution";

export const dispatch = internalMutation({
  args: { cursor: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const current = londonMonth(Date.now());
    const page = await ctx.db.query("fundContributionPrograms").withIndex("by_fund")
      .paginate({ cursor: cursor ?? null, numItems: 24 });
    for (const program of page.page) {
      if (program.nextMonth <= current) await ctx.scheduler.runAfter(0, internal.fundContributionScheduler.process, { programId: program._id });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.fundContributionScheduler.dispatch, { cursor: page.continueCursor });
    return null;
  },
});

export const process = internalMutation({
  args: { programId: v.id("fundContributionPrograms") }, returns: v.null(),
  handler: async (ctx, { programId }) => {
    const program = await ctx.db.get("fundContributionPrograms", programId);
    const current = londonMonth(Date.now());
    if (!program || program.nextMonth > current) return null;
    const { fundId, nextMonth: month } = program;
    const dueAt = londonMidnight(`${month}-01`);
    let monthRules = program.monthRules;
    if (!monthRules) {
      const existing = program.memberCursor && await ctx.db.query("fundContributionObligations")
        .withIndex("by_fund_and_month", (q) => q.eq("fundId", fundId).eq("month", month)).first();
      const version = existing ? await ctx.db.get("constitutionVersions", existing.versionId) : await currentConstitution(ctx, fundId, dueAt);
      if (!version) throw new Error("The contribution month has no effective constitution.");
      monthRules = { versionId: version._id, ratePence: version.rules?.monthlyContributionPence ?? proposedFundRules.monthlyContributionPence };
    }
    const { versionId, ratePence: rate } = monthRules;
    const page = await ctx.db.query("fundMemberships").withIndex("by_fund_and_user", (q) => q.eq("fundId", fundId))
      .paginate({ cursor: program.memberCursor, numItems: 32 });
    let scheduledPence = program.scheduledPence;
    for (const membership of page.page) {
      if (!await includedForMonth(ctx, membership, month, dueAt)) continue;
      if (await contributionObligation(ctx, membership._id, month)) continue;
      scheduledPence += rate;
      await ctx.db.insert("fundContributionObligations", {
        fundId, membershipId: membership._id, month, dueAt, originalPence: rate, amountPence: rate, versionId, revision: 0,
      });
    }
    if (!Number.isSafeInteger(scheduledPence)) throw new Error("The scheduled contribution total exceeds the supported amount.");
    const nextMonth = page.isDone ? monthAfter(month) : month;
    if (!await contributionMonth(ctx, fundId, month)) await ctx.db.insert("fundContributionMonths", { fundId, month, duePence: 0 });
    await updateContributionMonth(ctx, fundId, month, scheduledPence - program.scheduledPence);
    await ctx.db.patch("fundContributionPrograms", programId, {
      nextMonth, memberCursor: page.isDone ? null : page.continueCursor, scheduledPence, monthRules: page.isDone ? undefined : monthRules,
    });
    if (nextMonth <= current) await ctx.scheduler.runAfter(0, internal.fundContributionScheduler.process, { programId });
    return null;
  },
});
