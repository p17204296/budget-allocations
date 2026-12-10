import { paginationOptsValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { claimRef } from "./claimValidators";
import { ballotVisibility, decisionLimits, loanPlan, voteStatus } from "./fundDecisionValidators";
import { paginated } from "./fundValidators";
import { getActiveFundMembership, getCurrentFundMember, requireFundAdministrator, requireFundTreasurer } from "./lib/fundAccess";
import { constitutionConsent, fundMemberDisplayName, latestAcceptance, requireConstitutionConsent } from "./lib/constitutionConsent";
import type { ConstitutionRules } from "./constitutionRules";
import { evaluateClaim, yesThreshold } from "./lib/fundEligibility";
import { audit, bankDay, label, pence } from "./lib/fundLedger";
import { auditOnBehalf } from "./lib/meetingAudit";
import { canSeeNamedVoters } from "./lib/claimAccess";
import { finishVote, holdVote, reserveVote, showsPendingVoterNames, voteBlock } from "./lib/fundVoting";
import { nextConstitution } from "./lib/publishConstitution";
import { londonDay } from "./lib/londonCalendar";

const voteRef = { fundId: v.id("funds"), voteId: v.id("fundVotes") };
const empty = { page: [], continueCursor: "", isDone: true };
const dayMs = 86_400_000;
const visibleVoteCounts = { yes: v.optional(v.number()), no: v.optional(v.number()), votesCast: v.number() };
const defaultLoanTerms = "Monthly interest-free instalments.";
const proposalFields = { amountPence: v.number(), publicSummary: v.string(), exceptionReason: v.optional(v.string()), amountException: v.optional(v.boolean()),
  loanPence: v.optional(v.number()), loanTerms: v.optional(v.string()), loanPlan: v.optional(loanPlan) };

function proposalLimits(limits: Infer<typeof decisionLimits>, amount: number, amountExceptionRequested?: boolean, reason?: string) {
  pence(amount, 1);
  const amountException = amount > limits.maximum;
  if (amountException && (!amountExceptionRequested || amount > (limits.exceptionMaximum ?? 0))) {
    throw new ConvexError(limits.reasons[0] ?? (amountExceptionRequested
      ? "The amount exceeds what is available even with an exception."
      : "The amount exceeds the fund limit. A one-off exception requires unanimous approval."));
  }
  const exception = limits.exception || amountException;
  return { limits: { ...limits, exception }, amountException: amountException ? true : undefined,
    exceptionReason: exception ? label(reason ?? "") : undefined };
}

async function eligibleMembers(ctx: QueryCtx, fundId: Id<"funds">, claimantId: Id<"users">) {
  const members = await ctx.db.query("fundMemberships").withIndex("by_fund_status_roles", (q) =>
    q.eq("fundId", fundId).eq("status", "active")).take(201);
  if (members.length > 200) throw new ConvexError("This fund exceeds the voting snapshot limit.");
  return members.filter((member) => member.userId !== claimantId);
}

function repaymentTerms(rules: ConstitutionRules, cutoff: number, proposal: Pick<Doc<"fundVotes">, "amountPence" | "loanPence" | "loanTerms" | "loanPlan">) {
  const { amountPence, loanPence, loanTerms, loanPlan: plan } = proposal;
  if (loanPence === undefined) return undefined;
  pence(loanPence, 1);
  if (loanPence > amountPence || !rules.allowLoans) throw new ConvexError("Loan support is not enabled for these rules.");
  const due = plan && Date.parse(plan.firstDueDay);
  if (!plan || due === undefined || !Number.isFinite(due) || new Date(due).toISOString().slice(0, 10) !== plan.firstDueDay ||
      plan.firstDueDay <= londonDay(cutoff) || !Number.isInteger(plan.installments) || plan.installments < 1 ||
      plan.installments > Math.min(120, loanPence)) throw new ConvexError("Choose a first repayment date after the vote deadline and a valid number of monthly instalments.");
  return loanTerms ? label(loanTerms) : defaultLoanTerms;
}

function voteCounts(vote: Doc<"fundVotes">) {
  const showSplit = !showsPendingVoterNames(vote) || (vote.status !== "open" && vote.status !== "held");
  return { yes: showSplit ? vote.yes : undefined, no: showSplit ? vote.no : undefined, votesCast: vote.yes + vote.no };
}

export const settings = query({
  args: { fundId: v.id("funds") }, returns: v.union(v.null(), ballotVisibility),
  handler: async (ctx, { fundId }) => {
    if (!await getCurrentFundMember(ctx, fundId)) return null;
    const fund = await ctx.db.get("funds", fundId);
    return fund?.ballotVisibility ?? "anonymous";
  },
});

export const setVisibility = mutation({
  args: { fundId: v.id("funds"), visibility: ballotVisibility }, returns: v.null(),
  handler: async (ctx, { fundId, visibility }) => {
    const admin = await requireFundAdministrator(ctx, fundId);
    const fund = await ctx.db.get("funds", fundId);
    const previous = fund?.ballotVisibility ?? "anonymous";
    if (previous === visibility) return null;
    await ctx.db.patch("funds", fundId, { ballotVisibility: visibility });
    await audit(ctx, fundId, admin.userId, "ballotVisibilityChanged", fundId, `${previous} → ${visibility}`);
    return null;
  },
});

export const review = query({
  args: claimRef, returns: v.union(v.null(), decisionLimits),
  handler: async (ctx, { fundId, id }) => {
    const [actor, claim] = await Promise.all([getCurrentFundMember(ctx, fundId), ctx.db.get("fundClaims", id)]);
    if (!actor || claim?.fundId !== fundId || !claim.submittedAt ||
      (!actor.roles.includes("treasurer") && !actor.roles.includes("administrator"))) return null;
    const data = await evaluateClaim(ctx, claim, Date.now(), claim.payoutId);
    return data?.limits ?? null;
  },
});

export const linkEvent = mutation({
  args: { ...claimRef, rootId: v.union(v.null(), v.id("fundClaims")), reason: v.string() }, returns: v.null(),
  handler: async (ctx, { fundId, id, rootId, reason }) => {
    const actor = await requireFundTreasurer(ctx, fundId);
    const claim = await ctx.db.get("fundClaims", id);
    const root = rootId ? await ctx.db.get("fundClaims", rootId) : null;
    if (claim?.fundId !== fundId || claim.status !== "submitted" || claim.voteId) throw new ConvexError("Link expenses before the first vote opens.");
    if (rootId && (!root || root.fundId !== fundId || root.claimantId !== claim.claimantId || root.eventId ||
        root._id === id || !root.submittedAt)) throw new ConvexError("Choose a root claim from the same member and fund.");
    const linked = await ctx.db.query("fundClaims").withIndex("by_event", (q) => q.eq("eventId", id)).first();
    if (linked) throw new ConvexError("This claim already groups other expenses.");
    await ctx.db.patch("fundClaims", id, { eventId: root?._id, revision: claim.revision + 1 });
    await audit(ctx, fundId, actor.userId, "claimEventLinked", id, label(reason));
    return null;
  },
});

export const start = mutation({
  args: { ...claimRef, ...proposalFields, reissueReason: v.optional(v.string()),
    expectedVisibility: v.optional(ballotVisibility) },
  returns: v.id("fundVotes"),
  handler: async (ctx, { fundId, id, amountPence, publicSummary, exceptionReason, amountException, reissueReason, loanPence, loanTerms, loanPlan: proposedPlan, expectedVisibility }) => {
    const now = Date.now();
    const actor = await requireFundTreasurer(ctx, fundId);
    const visibility = (await ctx.db.get("funds", fundId))?.ballotVisibility ?? "anonymous";
    if (expectedVisibility && expectedVisibility !== visibility) {
      throw new ConvexError("Voting privacy changed. Review the new setting before opening the vote.");
    }
    const claim = await ctx.db.get("fundClaims", id);
    if (claim?.fundId !== fundId || !["submitted", "voting", "paymentHold", "declined"].includes(claim.status) || claim.payoutId) {
      throw new ConvexError("Claim unavailable for voting.");
    }
    if (actor.userId === claim.claimantId) throw new ConvexError("Another treasurer must open this vote.");
    const previous = claim.voteId ? await ctx.db.get("fundVotes", claim.voteId) : null;
    if (previous) {
      const blocker = previous.status === "open" ? await voteBlock(ctx, claim, previous, now) : previous.holdReason;
      if (previous.status === "open" && !blocker) throw new ConvexError("Resolve the open vote before issuing a new one.");
      const rationale = label(reissueReason ?? "");
      await ctx.db.patch("fundVotes", previous._id, {
        status: previous.status === "open" || previous.status === "held" ? "closed" : previous.status,
        holdReason: blocker ?? previous.holdReason,
      });
      await audit(ctx, fundId, actor.userId, "voteReissued", previous._id, rationale);
    }
    await requireConstitutionConsent(ctx, fundId, actor.userId, now);
    if (!await getActiveFundMembership(ctx, claim.claimantId, fundId)) throw new ConvexError("The member's fund access is no longer active.");
    await requireConstitutionConsent(ctx, fundId, claim.claimantId, now);
    const data = await evaluateClaim(ctx, claim, now);
    if (!data) throw new ConvexError("Publish the fund rules before approving a payment.");
    const decision = proposalLimits(data.limits, amountPence, amountException, exceptionReason);
    const voters = (await eligibleMembers(ctx, fundId, claim.claimantId)).map((member) => member._id);
    const evidence = await ctx.db.query("fundClaimEvidence").withIndex("by_claim_and_purpose", (q) =>
      q.eq("claimId", id).eq("purpose", "voter")).take(5);
    const voterEvidence = evidence.filter((file) => file.purpose === "voter").map((file) => file._id);
    const summary = label(publicSummary);
    const closesAt = now + (data.rules.ballotDays ?? 7) * dayMs;
    const terms = repaymentTerms(data.rules, closesAt, { amountPence, loanPence, loanTerms, loanPlan: proposedPlan });
    const holdReason = voters.length ? undefined : "There are no eligible voters.";
    const voteId = await ctx.db.insert("fundVotes", {
      fundId, claimId: id, versionId: data.version._id, claimRevision: claim.revision, startedBy: actor.userId,
      voters, voterEvidence, status: holdReason ? "held" : "open", amountPence,
      yesRequired: yesThreshold(voters.length, amountPence, decision.limits.exception, data.rules),
      yes: 0, no: 0, closesAt, ...decision, holdReason, loanPence, loanTerms: terms,
      loanPlan: loanPence ? proposedPlan : undefined, ballotVisibility: visibility,
      showPendingVoterNames: visibility === "named" ? true : undefined,
    });
    await ctx.db.patch("fundClaims", id, { voteId, status: "voting", publicSummary: summary, publicAt: claim.publicAt ?? now, holdReason });
    await audit(ctx, fundId, actor.userId, "voteOpened", voteId);
    if (!holdReason) {
      await ctx.scheduler.runAt(closesAt, internal.fundVotes.expire, { fundId, voteId });
      const upcoming = await nextConstitution(ctx, fundId, now);
      if (upcoming && upcoming.effectiveAt <= closesAt) await ctx.scheduler.runAt(upcoming.effectiveAt, internal.fundVotes.reviewOpen, { fundId });
    }
    return voteId;
  },
});

export const recordMeetingApproval = mutation({
  args: { ...claimRef, ...proposalFields, day: v.string(), reference: v.string(), yes: v.number(), no: v.number(), attested: v.boolean(),
    replacingVoteId: v.optional(v.id("fundVotes")) },
  returns: v.id("fundVotes"),
  handler: async (ctx, { fundId, id, day, reference, yes, no, attested, replacingVoteId, ...proposal }) => {
    const [admin, claim] = await Promise.all([requireFundAdministrator(ctx, fundId), ctx.db.get("fundClaims", id)]);
    if (claim?.fundId !== fundId || !claim.submittedAt || claim.claimantId === admin.userId) throw new ConvexError("Meeting claim unavailable.");
    if (!attested || !Number.isSafeInteger(yes) || !Number.isSafeInteger(no) || yes < 0 || no < 0) throw new ConvexError("Confirm the actual vote and enter whole-number totals.");
    const now = Date.now();
    bankDay(day, now);
    const meeting = { day, reference: label(reference) };
    const summary = label(proposal.publicSummary);
    const termsRequested = proposal.loanPence === undefined ? undefined : proposal.loanTerms ? label(proposal.loanTerms) : defaultLoanTerms;
    const existing = claim.voteId ? await ctx.db.get("fundVotes", claim.voteId) : null;
    if (existing?.meeting && existing._id !== replacingVoteId && claim.status !== "submitted" &&
      existing.startedBy === admin.userId && existing.meeting.day === day && existing.meeting.reference === meeting.reference &&
      existing.amountPence === proposal.amountPence && existing.yes === yes && existing.no === no && claim.publicSummary === summary &&
      existing.loanPence === proposal.loanPence && existing.loanTerms === termsRequested &&
      existing.loanPlan?.firstDueDay === proposal.loanPlan?.firstDueDay && existing.loanPlan?.installments === proposal.loanPlan?.installments &&
      existing.exceptionReason === (existing.limits.exception ? label(proposal.exceptionReason ?? "") : undefined)) return existing._id;
    if (!["submitted", "voting", "declined", "paymentHold"].includes(claim.status) || claim.payoutId) {
      throw new ConvexError("This claim has a payment in progress or is awaiting more information.");
    }
    if (claim.voteId !== replacingVoteId) throw new ConvexError("The current proposal changed. Review the claim before recording a meeting decision.");
    if (!await getActiveFundMembership(ctx, claim.claimantId, fundId)) throw new ConvexError("The claimant must be an active fund member.");
    await requireConstitutionConsent(ctx, fundId, claim.claimantId, now);
    const [data, members, required] = await Promise.all([
      evaluateClaim(ctx, claim, now), eligibleMembers(ctx, fundId, claim.claimantId),
      ctx.db.query("constitutionVersions").withIndex("by_fund_agreement_and_effective_at", (q) =>
        q.eq("fundId", fundId).eq("requiresAgreement", true).lte("effectiveAt", now)).order("desc").first(),
    ]);
    const { amountPence, loanPence, loanPlan } = proposal;
    if (!data) throw new ConvexError("Publish the fund rules before approving a payment.");
    const decision = proposalLimits(data.limits, amountPence, proposal.amountException, proposal.exceptionReason);
    const agreements = await Promise.all(members.map(({ userId }) => latestAcceptance(ctx, fundId, userId)));
    if (!members.length || yes + no > agreements.filter((agreement) => agreement && agreement.version >= (required?.version ?? 0)).length) {
      throw new ConvexError("Only eligible members who have agreed to the fund rules can be counted. The claimant sits out.");
    }
    const yesRequired = yesThreshold(members.length, amountPence, decision.limits.exception, data.rules);
    if (yes < yesRequired) throw new ConvexError(`The fund rules require ${yesRequired} yes votes from ${members.length} eligible members for this amount.`);
    const loanTerms = repaymentTerms(data.rules, now, proposal);
    const voteId = await ctx.db.insert("fundVotes", {
      fundId, claimId: id, versionId: data.version._id, claimRevision: claim.revision, startedBy: admin.userId,
      voters: members.map(({ _id }) => _id), voterEvidence: [], status: "passed", amountPence, yesRequired, yes, no, closesAt: now,
      ...decision,
      ballotVisibility: "anonymous", loanPence, loanTerms, loanPlan: loanPence === undefined ? undefined : loanPlan, meeting,
    });
    if (existing) {
      const reason = "The family made a new decision at a meeting. Earlier ballots were kept with this proposal.";
      if (existing.status === "open" || existing.status === "held") {
        await ctx.db.patch("fundVotes", existing._id, { status: "closed", holdReason: reason });
      }
      await audit(ctx, fundId, admin.userId, "voteReissued", existing._id, reason);
    }
    await ctx.db.patch("fundClaims", id, { voteId, publicSummary: summary, publicAt: claim.publicAt ?? now });
    const recorded = await ctx.db.get("fundVotes", voteId);
    if (!recorded) throw new ConvexError("Meeting decision unavailable.");
    await auditOnBehalf(ctx, fundId, admin.userId, "meetingApprovalRecorded", id, claim.claimantId,
      `Meeting ${day}. ${yes} yes and ${no} no. Reference ${meeting.reference}.`);
    await reserveVote(ctx, claim, recorded, now);
    return voteId;
  },
});

export const cast = mutation({
  args: { ...voteRef, yes: v.boolean(), expectedVisibility: v.optional(ballotVisibility) },
  returns: v.union(v.literal("recorded"), v.literal("held"), v.literal("closed")),
  handler: async (ctx, { fundId, voteId, yes, expectedVisibility }) => {
    const now = Date.now();
    const [actor, vote] = await Promise.all([getCurrentFundMember(ctx, fundId), ctx.db.get("fundVotes", voteId)]);
    if (!actor || vote?.fundId !== fundId || !vote.voters.includes(actor._id)) throw new ConvexError("You are not eligible to vote on this proposal.");
    const visibility = vote.ballotVisibility ?? "anonymous";
    if ((expectedVisibility ?? "anonymous") !== visibility) {
      throw new ConvexError("Review who can see your ballot before voting. Reload the proposal if the privacy setting is missing.");
    }
    const existing = await ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) =>
      q.eq("voteId", voteId).eq("membershipId", actor._id)).unique();
    if (existing?.yes === yes) return "recorded";
    if (existing) throw new ConvexError("Your ballot has already been recorded.");
    if (vote.status !== "open") return vote.status === "held" ? "held" : "closed";
    const claim = await ctx.db.get("fundClaims", vote.claimId);
    if (!claim) throw new ConvexError("Claim unavailable.");
    const blocker = await voteBlock(ctx, claim, vote, now);
    if (blocker) { await holdVote(ctx, claim, vote, blocker); return "held"; }
    if (now >= vote.closesAt) { await finishVote(ctx, claim, vote, now); return "closed"; }
    await requireConstitutionConsent(ctx, fundId, actor.userId, now);
    const voterName = visibility === "named" ? await fundMemberDisplayName(ctx, fundId, actor.userId) ?? undefined : undefined;
    await ctx.db.insert("fundBallots", { fundId, voteId, membershipId: actor._id, userId: actor.userId, yes, voterName });
    const counts = { yes: vote.yes + Number(yes), no: vote.no + Number(!yes) };
    await ctx.db.patch("fundVotes", vote._id, counts);
    await audit(ctx, fundId, actor.userId, "ballotRecorded", voteId);
    if (counts.yes >= vote.yesRequired || vote.voters.length - counts.no < vote.yesRequired) {
      await finishVote(ctx, claim, { ...vote, ...counts }, now);
    }
    return "recorded";
  },
});

export const expire = internalMutation({
  args: voteRef, returns: v.null(),
  handler: async (ctx, { fundId, voteId }) => {
    const vote = await ctx.db.get("fundVotes", voteId);
    const now = Date.now();
    if (vote?.fundId !== fundId || vote.status !== "open" || vote.closesAt > now) return null;
    const claim = await ctx.db.get("fundClaims", vote.claimId);
    if (!claim) return null;
    const blocker = await voteBlock(ctx, claim, vote, now);
    if (blocker) await holdVote(ctx, claim, vote, blocker);
    else await finishVote(ctx, claim, vote, now);
    return null;
  },
});

export const resolve = mutation({
  args: { ...voteRef, reason: v.string(), reopenReview: v.boolean() }, returns: v.null(),
  handler: async (ctx, { fundId, voteId, reason, reopenReview }) => {
    const actor = await requireFundTreasurer(ctx, fundId);
    const vote = await ctx.db.get("fundVotes", voteId);
    const claim = vote && await ctx.db.get("fundClaims", vote.claimId);
    if (!vote || claim?.fundId !== fundId || vote.fundId !== fundId || claim.voteId !== voteId || claim.status !== "voting" ||
        (vote.status !== "open" && vote.status !== "held")) throw new ConvexError("Vote unavailable.");
    if (actor.userId === claim.claimantId) throw new ConvexError("An independent treasurer must resolve this vote.");
    const memo = label(reason);
    await ctx.db.patch("fundVotes", voteId, { status: "closed", holdReason: "The treasurer closed this proposal." });
    await ctx.db.patch("fundClaims", claim._id, { status: reopenReview ? "submitted" : "declined", holdReason: undefined, voteId: undefined });
    await audit(ctx, fundId, actor.userId, "voteResolved", voteId, memo);
    return null;
  },
});

export const retryReservation = mutation({
  args: claimRef, returns: v.null(),
  handler: async (ctx, { fundId, id }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    const claim = await ctx.db.get("fundClaims", id);
    const vote = claim?.voteId ? await ctx.db.get("fundVotes", claim.voteId) : null;
    if (claim?.fundId !== fundId || claim.status !== "paymentHold" || vote?.status !== "passed" || claim.payoutId) throw new ConvexError("Reservation unavailable.");
    if (!actor || actor.userId === claim.claimantId || (!actor.roles.includes("treasurer") && !actor.roles.includes("administrator"))) {
      throw new ConvexError("An independent treasurer or administrator must review this payment.");
    }
    const now = Date.now();
    const blocker = await voteBlock(ctx, { ...claim, status: "voting" }, vote, now);
    if (blocker) throw new ConvexError("Reissue the proposal under the current rules and membership.");
    await audit(ctx, fundId, actor.userId, "reservationRetried", vote._id);
    await reserveVote(ctx, claim, vote, now);
    return null;
  },
});

export const detail = query({
  args: { fundId: v.id("funds"), id: v.string() },
  returns: v.union(v.null(), v.object({
    claimId: v.id("fundClaims"), voteId: v.id("fundVotes"), summary: v.string(), status: voteStatus,
    amountPence: v.number(), ...visibleVoteCounts, yesRequired: v.number(), voters: v.number(),
    visibility: ballotVisibility, showPendingVoterNames: v.boolean(), canSeeNamedBallots: v.boolean(),
    meetingDay: v.optional(v.string()),
    amountException: v.optional(v.object({ normalMaximum: v.number(), reason: v.string() })),
    closesAt: v.number(), version: v.number(), canVote: v.boolean(), agreementRequired: v.boolean(), ballot: v.union(v.null(), v.boolean()),
    holdReason: v.union(v.null(), v.string()), loanPence: v.optional(v.number()), loanTerms: v.optional(v.string()),
    loanPlan: v.optional(loanPlan),
    spending: v.object({ uncommittedPence: v.number(), minimumReservePence: v.number(), exception: v.boolean() }),
    evidence: v.array(v.object({ id: v.id("fundClaimEvidence"), filename: v.string(), mimeType: v.string() })),
  })),
  handler: async (ctx, { fundId, id }) => {
    const claimId = ctx.db.normalizeId("fundClaims", id);
    const [actor, claim] = await Promise.all([getCurrentFundMember(ctx, fundId), claimId ? ctx.db.get("fundClaims", claimId) : null]);
    if (!actor || claim?.fundId !== fundId || !claim.voteId) return null;
    const vote = await ctx.db.get("fundVotes", claim.voteId);
    if (vote?.fundId !== fundId) return null;
    const assigned = vote.voters.includes(actor._id);
    const ballot = assigned ? await ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) =>
      q.eq("voteId", vote._id).eq("membershipId", actor._id)).unique() : null;
    const now = Date.now();
    const blocker = vote.status === "open" ? await voteBlock(ctx, claim, vote, now) : null;
    const agreementRequired = assigned && !ballot && vote.status === "open" && (await constitutionConsent(ctx, fundId, actor.userId, now)).needsAgreement;
    const files = assigned ? await Promise.all(vote.voterEvidence.map((file) => ctx.db.get("fundClaimEvidence", file))) : [];
    const canSeeNames = canSeeNamedVoters(actor, claim);
    return {
      claimId: claim._id, voteId: vote._id, summary: claim.publicSummary ?? "Fund claim",
      status: blocker ? "held" : vote.status, amountPence: vote.amountPence, ...voteCounts(vote), yesRequired: vote.yesRequired,
      visibility: vote.ballotVisibility ?? "anonymous", showPendingVoterNames: canSeeNames && showsPendingVoterNames(vote),
      canSeeNamedBallots: canSeeNames && vote.ballotVisibility === "named",
      meetingDay: vote.meeting?.day,
      amountException: vote.amountException && vote.exceptionReason
        ? { normalMaximum: vote.limits.maximum, reason: vote.exceptionReason } : undefined,
      voters: vote.voters.length, closesAt: vote.closesAt, version: vote.limits.version, loanPence: vote.loanPence, loanTerms: vote.loanTerms,
      loanPlan: vote.loanPlan,
      spending: { uncommittedPence: vote.limits.availableCash, minimumReservePence: vote.limits.minimumReserve, exception: vote.limits.exception },
      canVote: assigned && !ballot && !blocker && !agreementRequired && vote.status === "open" && vote.closesAt > now,
      agreementRequired, ballot: ballot?.yes ?? null,
      holdReason: blocker ?? vote.holdReason ?? claim.holdReason ?? null,
      evidence: files.flatMap((file) => file?.claimId === claim._id && file.purpose === "voter" ? [{ id: file._id, filename: file.filename, mimeType: file.mimeType }] : []),
    };
  },
});

export const namedBallots = query({
  args: voteRef,
  returns: v.union(v.null(), v.array(v.object({ id: v.id("fundBallots"), name: v.string(), yes: v.boolean() }))),
  handler: async (ctx, { fundId, voteId }) => {
    const [viewer, vote] = await Promise.all([getCurrentFundMember(ctx, fundId), ctx.db.get("fundVotes", voteId)]);
    if (!viewer || vote?.fundId !== fundId || vote.ballotVisibility !== "named" || vote.status === "open" || vote.status === "held") return null;
    const claim = await ctx.db.get("fundClaims", vote.claimId);
    if (!claim || claim.fundId !== fundId || !canSeeNamedVoters(viewer, claim)) return null;
    const ballots = await ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) => q.eq("voteId", voteId)).take(200);
    return ballots.map((ballot) => ({ id: ballot._id, name: ballot.voterName ?? "Fund member", yes: ballot.yes }));
  },
});

export const history = query({
  args: { ...claimRef, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundVotes"), at: v.number(), status: voteStatus, amountPence: v.number(),
    ...visibleVoteCounts, yesRequired: v.number(), voterCount: v.number(), version: v.number(), visibility: ballotVisibility,
    canSeeNamedBallots: v.boolean(), reason: v.optional(v.string()) })),
  handler: async (ctx, { fundId, id, paginationOpts }) => {
    const [member, claim] = await Promise.all([getCurrentFundMember(ctx, fundId), ctx.db.get("fundClaims", id)]);
    if (!member || claim?.fundId !== fundId || !claim.publicSummary) return empty;
    const page = await ctx.db.query("fundVotes").withIndex("by_claim", (q) => q.eq("claimId", id)).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map((vote) => ({
      id: vote._id, at: vote._creationTime, status: vote.status, amountPence: vote.amountPence, ...voteCounts(vote),
      yesRequired: vote.yesRequired, voterCount: vote.voters.length, version: vote.limits.version, visibility: vote.ballotVisibility ?? "anonymous",
      canSeeNamedBallots: vote.ballotVisibility === "named" && canSeeNamedVoters(member, claim), reason: vote.holdReason,
    })) };
  },
});

export const relatedClaims = query({
  args: { ...claimRef, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundClaims"), description: v.string(), at: v.number() })),
  handler: async (ctx, { fundId, id, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    const claim = await ctx.db.get("fundClaims", id);
    if (!actor?.roles.includes("treasurer") || claim?.fundId !== fundId) return empty;
    const page = await ctx.db.query("fundClaims").withIndex("by_fund_and_claimant", (q) =>
      q.eq("fundId", fundId).eq("claimantId", claim.claimantId)).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.flatMap((item) => item._id !== id && item.submittedAt && !item.eventId
      ? [{ id: item._id, description: item.publicSummary ?? item.details.description.slice(0, 100), at: item.submittedAt }] : []) };
  },
});

export const reviewOpen = internalMutation({
  args: { fundId: v.id("funds"), cursor: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, { fundId, cursor }) => {
    const page = await ctx.db.query("fundVotes").withIndex("by_fund_and_status", (q) =>
      q.eq("fundId", fundId).eq("status", "open")).paginate({ cursor: cursor ?? null, numItems: 12 });
    const now = Date.now();
    for (const vote of page.page) {
      const claim = await ctx.db.get("fundClaims", vote.claimId);
      if (!claim) continue;
      const reason = await voteBlock(ctx, claim, vote, now);
      if (reason) await holdVote(ctx, claim, vote, reason);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.fundVotes.reviewOpen, { fundId, cursor: page.continueCursor });
    return null;
  },
});
