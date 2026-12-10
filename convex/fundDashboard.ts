import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { claimCategories, claimCategory, claimProgress, claimStage, claimStatus, matchesClaimStage } from "./claimValidators";
import { proposedFundRules } from "./constitutionRules";
import { fundRole, paginated } from "./fundValidators";
import { getCurrentFundMember } from "./lib/fundAccess";
import { readClaimProgress } from "./lib/claimProgress";
import { constitutionConsent, fundMemberDisplayName } from "./lib/constitutionConsent";
import { contributionMonth, contributionProgram, includedForMonth } from "./lib/contributionSchedule";
import { cashPeriod, getAccount, needsBankCheck } from "./lib/fundLedger";
import { londonMidnight, londonMonth, monthAfter } from "./lib/londonCalendar";
import { currentConstitution } from "./lib/publishConstitution";
import { voteBlock } from "./lib/fundVoting";
import { spendingTier } from "./lib/fundEligibility";

const fund = { fundId: v.id("funds") };
const empty = { page: [], continueCursor: "", isDone: true };
const optionalMoney = v.union(v.number(), v.null());
const requesterFields = { owner: v.boolean(), claimant: v.optional(v.string()) };

async function requester(ctx: QueryCtx, claim: Doc<"fundClaims">, viewer: Doc<"fundMemberships">) {
  const owner = claim.claimantId === viewer.userId;
  const canSeeName = viewer.roles.includes("treasurer") || claim.shareRequesterName === true;
  return { owner, claimant: !owner && canSeeName ? await fundMemberDisplayName(ctx, claim.fundId, claim.claimantId) ?? undefined : undefined };
}

export const home = query({
  args: { ...fund, refreshKey: v.optional(v.number()) },
  returns: v.union(v.null(), v.object({
    viewer: v.object({ roles: v.array(fundRole), agreementName: v.optional(v.string()) }),
    forecastPence: optionalMoney, cashPence: optionalMoney, reservedPence: v.number(), goalPence: v.number(),
    protectedReservePence: optionalMoney, cashAboveReservePence: optionalMoney,
    lastMatchedDay: v.optional(v.string()), bankCheckNeeded: v.boolean(), scheduledPence: v.number(), receivedPence: v.number(),
    month: v.string(), monthDuePence: v.number(), monthReceivedPence: v.number(), needsAgreement: v.boolean(),
    next: v.union(v.null(), v.object({ at: v.number(), pence: v.number() })),
    canManageLedger: v.boolean(),
    latest: v.array(v.object({ id: v.id("fundClaims"), summary: v.string(), status: claimStatus, ...requesterFields,
      paidPence: v.optional(v.number()), day: v.optional(v.string()) })),
  })),
  handler: async (ctx, { fundId }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member) return null;
    const now = Date.now();
    const month = londonMonth(now);
    const [account, program, consent, recent, ownRecent, currentMonth, movements] = await Promise.all([
      getAccount(ctx, fundId), contributionProgram(ctx, fundId), constitutionConsent(ctx, fundId, member.userId, now),
      ctx.db.query("fundClaims").withIndex("by_fund_and_public_at", (q) => q.eq("fundId", fundId).gt("publicAt", 0)).order("desc").take(5),
      ctx.db.query("fundClaims").withIndex("by_fund_and_claimant", (q) => q.eq("fundId", fundId).eq("claimantId", member.userId)).order("desc").take(6),
      contributionMonth(ctx, fundId, month), cashPeriod(ctx, fundId, "month", month),
    ]);
    const rules = consent.active?.rules ?? proposedFundRules;
    const scheduledPence = program?.scheduledPence ?? 0;
    const uncommitted = account ? Math.max(0, account.balancePence - account.reservedPence) : null;
    const protectedReservePence = uncommitted === null || !consent.active ? null : spendingTier(uncommitted, rules)?.reservePence ?? 0;
    const upcomingMonth = monthAfter(month);
    const nextMonth = program && program.firstMonth > upcomingMonth ? program.firstMonth : upcomingMonth;
    const dueAt = londonMidnight(nextMonth + "-01");
    const upcomingVersion = program && await includedForMonth(ctx, member, nextMonth, dueAt) ? await currentConstitution(ctx, fundId, dueAt) : null;
    const publicIds = new Set(recent.map((claim) => claim._id));
    const activityAt = (claim: Doc<"fundClaims">) => claim.publicAt ?? claim.submittedAt ?? claim._creationTime;
    const activity = [...recent, ...ownRecent.filter((claim) => claim.submittedAt && !publicIds.has(claim._id))]
      .sort((left, right) => activityAt(right) - activityAt(left)).slice(0, 5);
    return {
      viewer: { roles: member.roles, agreementName: consent.acceptance?.fullName },
      forecastPence: account ? account.openingPence + scheduledPence - account.payoutPence : null,
      cashPence: account?.balancePence ?? null, goalPence: rules.savingsGoalPence, reservedPence: account?.reservedPence ?? 0,
      protectedReservePence, cashAboveReservePence: uncommitted === null || protectedReservePence === null ? null
        : Math.max(0, uncommitted - protectedReservePence),
      lastMatchedDay: account?.lastMatchedDay, bankCheckNeeded: !account || needsBankCheck(account, rules.bankCheckDays ?? 30, now),
      scheduledPence, receivedPence: account?.receivedPence ?? 0, month, monthDuePence: currentMonth?.duePence ?? 0, monthReceivedPence: movements?.receivedPence ?? 0,
      needsAgreement: consent.needsAgreement,
      next: upcomingVersion ? { at: dueAt, pence: upcomingVersion.rules?.monthlyContributionPence ?? proposedFundRules.monthlyContributionPence } : null,
      canManageLedger: member.roles.includes("treasurer"),
      latest: await Promise.all(activity.map(async (claim) => {
        const [payout, name] = await Promise.all([claim.payoutId ? ctx.db.get("fundPayouts", claim.payoutId) : null, requester(ctx, claim, member)]);
        const category = claim.details.category;
        return { id: claim._id, summary: claim.publicSummary ?? (category ? claimCategories[category] : "Fund claim"), status: claim.status, ...name,
          paidPence: payout?.state === "paid" ? payout.actualPence ?? payout.amountPence : undefined, day: payout?.settledDay };
      })),
    };
  },
});

export const outstanding = query({
  args: { ...fund, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ month: v.string(), pence: v.number() })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member) return empty;
    const month = londonMonth(Date.now());
    const obligations = await ctx.db.query("fundContributionObligations").withIndex("by_membership_and_month", (q) =>
      q.eq("membershipId", member._id).lte("month", month)).order("desc").paginate({ ...paginationOpts, maximumRowsRead: 24 });
    return { ...obligations, page: obligations.page.flatMap((item) => {
      const pence = item.amountPence - (item.paidPence ?? 0);
      return pence > 0 ? [{ month: item.month, pence }] : [];
    }) };
  },
});

export const pendingVotes = query({
  args: { ...fund, refreshKey: v.number(), paginationOpts: paginationOptsValidator },
  returns: paginated(v.id("fundClaims")),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const now = Date.now();
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member || (await constitutionConsent(ctx, fundId, member.userId, now)).needsAgreement) return empty;
    const votes = await ctx.db.query("fundVotes").withIndex("by_fund_status_and_close", (q) =>
      q.eq("fundId", fundId).eq("status", "open")).paginate({ ...paginationOpts, maximumRowsRead: 8 });
    for (const vote of votes.page) {
      if (vote.closesAt <= now || !vote.voters.includes(member._id)) continue;
      const [ballot, claim] = await Promise.all([
        ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) => q.eq("voteId", vote._id).eq("membershipId", member._id)).unique(),
        ctx.db.get("fundClaims", vote.claimId),
      ]);
      if (!ballot && claim && !await voteBlock(ctx, claim, vote, now)) return { ...votes, page: [vote.claimId] };
    }
    return { ...votes, page: [] };
  },
});

export const claims = query({
  args: { ...fund, stage: v.optional(claimStage), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundClaims"), category: v.optional(claimCategory), summary: v.string(),
    status: claimStatus, ...requesterFields, submittedAt: v.optional(v.number()), requestedPence: v.optional(v.number()),
    approvedPence: v.optional(v.number()), paidPence: v.optional(v.number()), paidDay: v.optional(v.string()) })),
  handler: async (ctx, { fundId, stage, paginationOpts }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member) return empty;
    const page = await ctx.db.query("fundClaims").withIndex("by_fund_and_public_at", (q) =>
      q.eq("fundId", fundId).gt("publicAt", 0)).order("desc").paginate({ ...paginationOpts, maximumRowsRead: 32 });
    return { ...page, page: await Promise.all(page.page.filter((claim) => matchesClaimStage(claim.status, stage)).map(async (claim) => {
      const [vote, payout, name] = await Promise.all([
        claim.voteId ? ctx.db.get("fundVotes", claim.voteId) : null, claim.payoutId ? ctx.db.get("fundPayouts", claim.payoutId) : null,
        requester(ctx, claim, member),
      ]);
      return { id: claim._id, category: claim.details.category, summary: claim.publicSummary ?? "Fund claim",
        status: claim.status, ...name, submittedAt: claim.submittedAt, requestedPence: claim.details.requestedPence,
        approvedPence: vote?.status === "passed" ? vote.amountPence : undefined,
        paidPence: payout?.state === "paid" ? payout.actualPence ?? payout.amountPence : undefined, paidDay: payout?.settledDay };
    })) };
  },
});

export const audit = query({
  args: { ...fund, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundAuditEvents"), actor: v.string(), action: v.string(), resource: v.string(), note: v.optional(v.string()), at: v.number() })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member?.roles.some((role) => role === "administrator" || role === "treasurer")) return empty;
    const page = await ctx.db.query("fundAuditEvents").withIndex("by_fund", (q) => q.eq("fundId", fundId)).order("desc").paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async ({ _id: id, actorId, action, resource, note, _creationTime: at }) => {
      // Ballot identities are shared only through the results of closed named votes.
      const actor = actorId && action !== "ballotRecorded" ? await ctx.db.get("users", actorId) : null;
      return { id, actor: actor?.name || actor?.email || "Fund system", action, resource, note, at };
    })) };
  },
});

export const claim = query({
  args: { ...fund, id: v.string() },
  returns: v.union(v.null(), v.object({
    id: v.id("fundClaims"), summary: v.string(), status: claimStatus, ...requesterFields, category: v.optional(claimCategory), paidPence: v.optional(v.number()), day: v.optional(v.string()),
    progress: claimProgress,
  })),
  handler: async (ctx, { fundId, id }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member) return null;
    const claimId = ctx.db.normalizeId("fundClaims", id);
    const item = claimId && await ctx.db.get("fundClaims", claimId);
    if (!item || item.fundId !== fundId || !item.publicAt || !item.publicSummary) return null;
    const [name, { progress, paidPence }] = await Promise.all([
      requester(ctx, item, member), readClaimProgress(ctx, item, member, false),
    ]);
    return { id: item._id, summary: item.publicSummary, status: item.status, category: item.details.category, ...name, progress,
      paidPence, day: progress.paidDay };
  },
});
