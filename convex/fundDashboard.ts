import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { query } from "./_generated/server";
import { claimCategory, claimStatus } from "./claimValidators";
import { proposedFundRules } from "./constitutionRules";
import { fundRole, paginated } from "./fundValidators";
import { getCurrentFundMember } from "./lib/fundAccess";
import { constitutionConsent } from "./lib/constitutionConsent";
import { contributionMonth, contributionProgram, includedForMonth } from "./lib/contributionSchedule";
import { cashPeriod, getAccount, needsBankCheck } from "./lib/fundLedger";
import { londonMidnight, londonMonth, monthAfter } from "./lib/londonCalendar";
import { currentConstitution } from "./lib/publishConstitution";
import { voteBlock } from "./lib/fundVoting";

const fund = { fundId: v.id("funds") };
const empty = { page: [], continueCursor: "", isDone: true };
const optionalMoney = v.union(v.number(), v.null());

export const home = query({
  args: { ...fund, refreshKey: v.optional(v.number()) },
  returns: v.union(v.null(), v.object({
    viewer: v.object({ roles: v.array(fundRole), agreementName: v.optional(v.string()) }),
    forecastPence: optionalMoney, cashPence: optionalMoney, reservedPence: v.number(), goalPence: v.number(),
    lastMatchedDay: v.optional(v.string()), bankCheckNeeded: v.boolean(), scheduledPence: v.number(), receivedPence: v.number(),
    month: v.string(), monthDuePence: v.number(), monthReceivedPence: v.number(), needsAgreement: v.boolean(),
    next: v.union(v.null(), v.object({ at: v.number(), pence: v.number() })),
    outstanding: v.union(v.null(), v.object({ month: v.string(), pence: v.number() })),
    vote: v.union(v.null(), v.id("fundClaims")), canManageLedger: v.boolean(),
    latest: v.array(v.object({ id: v.id("fundClaims"), summary: v.string(), status: claimStatus, paidPence: v.optional(v.number()), day: v.optional(v.string()) })),
  })),
  handler: async (ctx, { fundId }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member) return null;
    const now = Date.now();
    const month = londonMonth(now);
    const [account, program, consent, obligations, votes, recent, currentMonth, movements] = await Promise.all([
      getAccount(ctx, fundId), contributionProgram(ctx, fundId), constitutionConsent(ctx, fundId, member.userId, now),
      ctx.db.query("fundContributionObligations").withIndex("by_membership_and_month", (q) =>
        q.eq("membershipId", member._id)).order("desc").take(12),
      ctx.db.query("fundVotes").withIndex("by_fund_and_status", (q) => q.eq("fundId", fundId).eq("status", "open")).take(100),
      ctx.db.query("fundClaims").withIndex("by_fund_and_public_at", (q) => q.eq("fundId", fundId).gt("publicAt", 0)).order("desc").take(5),
      contributionMonth(ctx, fundId, month), cashPeriod(ctx, fundId, "month", month),
    ]);
    const rules = consent.active?.rules ?? proposedFundRules;
    const scheduledPence = program?.scheduledPence ?? 0;
    const upcomingMonth = monthAfter(month);
    const nextMonth = program && program.firstMonth > upcomingMonth ? program.firstMonth : upcomingMonth;
    const dueAt = londonMidnight(nextMonth + "-01");
    const upcomingVersion = program && await includedForMonth(ctx, member, nextMonth, dueAt) ? await currentConstitution(ctx, fundId, dueAt) : null;
    const late = obligations.find((item) => item.amountPence > (item.paidPence ?? 0));
    let actionable = null;
    for (const vote of votes) {
      if (consent.needsAgreement || vote.closesAt <= now || !vote.voters.includes(member._id)) continue;
      const [ballot, claim] = await Promise.all([
        ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) => q.eq("voteId", vote._id).eq("membershipId", member._id)).unique(),
        ctx.db.get("fundClaims", vote.claimId),
      ]);
      if (!ballot && claim && !await voteBlock(ctx, claim, vote, now)) { actionable = vote.claimId; break; }
    }
    return {
      viewer: { roles: member.roles, agreementName: consent.acceptance?.fullName },
      forecastPence: account ? account.openingPence + scheduledPence - account.payoutPence : null,
      cashPence: account?.balancePence ?? null, goalPence: rules.savingsGoalPence, reservedPence: account?.reservedPence ?? 0,
      lastMatchedDay: account?.lastMatchedDay, bankCheckNeeded: !account || needsBankCheck(account, rules.bankCheckDays ?? 30, now),
      scheduledPence, receivedPence: account?.receivedPence ?? 0, month, monthDuePence: currentMonth?.duePence ?? 0, monthReceivedPence: movements?.receivedPence ?? 0,
      needsAgreement: consent.needsAgreement,
      outstanding: late ? { month: late.month, pence: late.amountPence - (late.paidPence ?? 0) } : null,
      next: upcomingVersion ? { at: dueAt, pence: upcomingVersion.rules?.monthlyContributionPence ?? proposedFundRules.monthlyContributionPence } : null,
      canManageLedger: member.roles.includes("treasurer"), vote: actionable,
      latest: await Promise.all(recent.map(async (claim) => {
        const payout = claim.payoutId ? await ctx.db.get("fundPayouts", claim.payoutId) : null;
        return { id: claim._id, summary: claim.publicSummary ?? "Fund claim", status: claim.status,
          paidPence: payout?.state === "paid" ? payout.actualPence ?? payout.amountPence : undefined, day: payout?.settledDay };
      })),
    };
  },
});

export const claims = query({
  args: { ...fund, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundClaims"), category: v.optional(claimCategory), summary: v.string(),
    status: claimStatus, submittedAt: v.optional(v.number()), requestedPence: v.optional(v.number()),
    approvedPence: v.optional(v.number()), paidPence: v.optional(v.number()), paidDay: v.optional(v.string()) })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    if (!await getCurrentFundMember(ctx, fundId)) return empty;
    const page = await ctx.db.query("fundClaims").withIndex("by_fund_and_public_at", (q) =>
      q.eq("fundId", fundId).gt("publicAt", 0)).order("desc").paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async (claim) => {
      const [vote, payout] = await Promise.all([
        claim.voteId ? ctx.db.get("fundVotes", claim.voteId) : null, claim.payoutId ? ctx.db.get("fundPayouts", claim.payoutId) : null,
      ]);
      return { id: claim._id, category: claim.details.category, summary: claim.publicSummary ?? "Fund claim",
        status: claim.status, submittedAt: claim.submittedAt, requestedPence: claim.details.requestedPence,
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
    id: v.id("fundClaims"), summary: v.string(), status: claimStatus, category: v.optional(claimCategory), paidPence: v.optional(v.number()), day: v.optional(v.string()),
  })),
  handler: async (ctx, { fundId, id }) => {
    if (!await getCurrentFundMember(ctx, fundId)) return null;
    const claimId = ctx.db.normalizeId("fundClaims", id);
    const item = claimId && await ctx.db.get("fundClaims", claimId);
    if (!item || item.fundId !== fundId || !item.publicAt || !item.publicSummary) return null;
    const payout = item.payoutId ? await ctx.db.get("fundPayouts", item.payoutId) : null;
    return { id: item._id, summary: item.publicSummary, status: item.status, category: item.details.category,
      paidPence: payout?.state === "paid" ? payout.actualPence ?? payout.amountPence : undefined, day: payout?.settledDay };
  },
});
