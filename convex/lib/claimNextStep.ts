import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { ClaimNextAction, ClaimNextStep } from "../claimValidators";
import type { PayoutReviewMode } from "../fundDecisionValidators";
import { constitutionConsent, fundMemberDisplayName } from "./constitutionConsent";
import { activeFundMembersWithRole, getActiveFundMembership } from "./fundAccess";
import { showsPendingVoterNames } from "./fundVoting";
import { canRecordMeeting, canSeeNamedVoters } from "./claimAccess";

type Member = Doc<"fundMemberships">;
const nameLimit = 4;

async function namesFor(ctx: QueryCtx, fundId: Id<"funds">, users: Id<"users">[]) {
  const names = await Promise.all(users.slice(0, nameLimit).map((id) => fundMemberDisplayName(ctx, fundId, id)));
  return names.filter((name): name is string => Boolean(name && name !== "Fund member"));
}

async function actionFor(ctx: QueryCtx, viewer: Member, kind: ClaimNextAction, users: Id<"users">[], canAct: boolean) {
  const names = await namesFor(ctx, viewer.fundId, users);
  return { kind, names, morePeople: names.length < users.length, canAct };
}

async function forTreasurers(ctx: QueryCtx, viewer: Member, claim: Doc<"fundClaims">, kind: ClaimNextAction,
  excluding: (Id<"users"> | undefined)[] = [], minimum = 1, meetingRecorder = false) {
  const excluded = new Set([claim.claimantId, ...excluding]);
  const available = (await activeFundMembersWithRole(ctx, claim.fundId, "treasurer", nameLimit + 4))
    .flatMap(({ userId }) => excluded.has(userId) ? [] : [userId]);
  if (available.length < minimum) {
    const admins = await activeFundMembersWithRole(ctx, claim.fundId, "administrator", nameLimit + 1);
    return actionFor(ctx, viewer, "assignTreasurer", admins.map(({ userId }) => userId), viewer.roles.includes("administrator"));
  }
  return actionFor(ctx, viewer, kind, available, meetingRecorder || (viewer.roles.includes("treasurer") && !excluded.has(viewer.userId)));
}

async function forVote(ctx: QueryCtx, viewer: Member, claim: Doc<"fundClaims">, vote: Doc<"fundVotes">, now: number): Promise<ClaimNextStep> {
  const remaining = Math.max(0, vote.voters.length - vote.yes - vote.no);
  if (vote.closesAt <= now || remaining === 0) return { kind: "finishVote" };
  const assigned = vote.voters.includes(viewer._id);
  const ballot = assigned ? await ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) =>
    q.eq("voteId", vote._id).eq("membershipId", viewer._id)).unique() : null;
  const reviewRules = assigned && !ballot && (await constitutionConsent(ctx, vote.fundId, viewer.userId, now)).needsAgreement;
  let names: string[] = [];
  if (showsPendingVoterNames(vote) && canSeeNamedVoters(viewer, claim)) {
    const ballots = await ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) => q.eq("voteId", vote._id)).take(200);
    const voted = new Set(ballots.map(({ membershipId }) => membershipId));
    const next = vote.voters.filter((id) => !voted.has(id)).slice(0, nameLimit);
    const members = await Promise.all(next.map((id) => ctx.db.get("fundMemberships", id)));
    names = await namesFor(ctx, vote.fundId, members.flatMap((member) =>
      member?.fundId === vote.fundId && member.status === "active" ? [member.userId] : []));
  }
  return { kind: "vote", names, remaining, yesRequired: vote.yesRequired, canVote: assigned && !ballot && !reviewRules, reviewRules };
}

type PaymentReview = { payout: Doc<"fundPayouts">; mode: PayoutReviewMode };

async function forPayment(ctx: QueryCtx, viewer: Member, claim: Doc<"fundClaims">, { payout, mode }: PaymentReview) {
  const state = payout.state;
  const meetingRecorder = canRecordMeeting(viewer, claim);
  if (state === "reserved") return forTreasurers(ctx, viewer, claim, "preparePayment", [], mode === "oneTreasurer" ? 1 : 2, meetingRecorder);
  const senderId = payout.senderId;
  if (state === "sent" || (state === "uncertain" && payout.proofId)) {
    return forTreasurers(ctx, viewer, claim, state === "sent" ? "confirmPayment" : "confirmPaymentOnHold",
      mode === "oneTreasurer" ? [] : [senderId, payout.recordedBy, payout.recordedOnBehalfOf], 1, meetingRecorder);
  }
  const sender = senderId && await getActiveFundMembership(ctx, senderId, claim.fundId);
  const eligibleSender = sender && sender.roles.includes("treasurer") && sender.userId !== claim.claimantId ? sender : null;
  if (state === "prepared") {
    return eligibleSender ? forTreasurers(ctx, viewer, claim, "approveTransfer", [senderId], 1, meetingRecorder)
      : forTreasurers(ctx, viewer, claim, "resetPayment", [], 1, meetingRecorder);
  }
  if (state === "authorised" || state === "uncertain") {
    const kind = state === "authorised" ? "recordTransfer" : "recoverTransfer";
    if (eligibleSender) {
      return actionFor(ctx, viewer, kind, [eligibleSender.userId], meetingRecorder || viewer.userId === eligibleSender.userId);
    }
    return forTreasurers(ctx, viewer, claim, state === "authorised" ? "checkBank" : kind, [], 1, meetingRecorder);
  }
}

export async function claimNextStep(ctx: QueryCtx, viewer: Member, claim: Doc<"fundClaims">, vote: Doc<"fundVotes"> | null,
  payment: PaymentReview | null, voteOnHold: boolean, now: number): Promise<ClaimNextStep | undefined> {
  const owner = viewer.userId === claim.claimantId;
  const meetingRecorder = canRecordMeeting(viewer, claim);
  switch (claim.status) {
    case "draft":
    case "needsInformation": {
      const identify = owner || viewer.roles.includes("treasurer") || claim.shareRequesterName;
      const canEditForMember = claim.openedOnBehalfBy && viewer.roles.includes("administrator") &&
        await getActiveFundMembership(ctx, claim.claimantId, claim.fundId);
      return actionFor(ctx, viewer, claim.status === "draft" ? "submit" : "reply", identify ? [claim.claimantId] : [],
        owner || Boolean(canEditForMember));
    }
    case "submitted": {
      if ((meetingRecorder || claim.openedOnBehalfBy) && !claim.voteId) {
        const admins = await activeFundMembersWithRole(ctx, claim.fundId, "administrator", nameLimit + 1);
        return actionFor(ctx, viewer, "recordMeetingApproval", admins.filter(({ userId }) => userId !== claim.claimantId).map(({ userId }) => userId), meetingRecorder);
      }
      return forTreasurers(ctx, viewer, claim, "review");
    }
    case "voting": return vote && !voteOnHold && vote.status === "open"
      ? forVote(ctx, viewer, claim, vote, now) : meetingRecorder && !viewer.roles.includes("treasurer")
        ? actionFor(ctx, viewer, "recordMeetingApproval", [viewer.userId], true)
        : forTreasurers(ctx, viewer, claim, "resolveVote");
    case "paymentHold": return meetingRecorder
      ? actionFor(ctx, viewer, "retryPayment", [viewer.userId], true)
      : forTreasurers(ctx, viewer, claim, "retryPayment");
    case "approved": return payment ? forPayment(ctx, viewer, claim, payment) : undefined;
  }
}
