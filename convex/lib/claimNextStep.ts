import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { ClaimNextAction, ClaimNextStep } from "../claimValidators";
import { constitutionConsent, fundMemberDisplayName } from "./constitutionConsent";
import { getActiveFundMembership } from "./fundAccess";
import { showsPendingVoterNames } from "./fundVoting";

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

async function peopleWithRole(ctx: QueryCtx, fundId: Id<"funds">, role: "administrator" | "treasurer") {
  const roleSets: Member["roles"][] = [[role], ["administrator", "treasurer"], ["treasurer", "administrator"]];
  const groups = await Promise.all(roleSets.map((roles) => ctx.db.query("fundMemberships").withIndex("by_fund_status_roles", (q) =>
    q.eq("fundId", fundId).eq("status", "active").eq("roles", roles)).take(nameLimit + 4)));
  return groups.flat().map(({ userId }) => userId);
}

async function forTreasurers(ctx: QueryCtx, viewer: Member, claim: Doc<"fundClaims">, kind: ClaimNextAction,
  excluding: (Id<"users"> | undefined)[] = [], minimum = 1) {
  const excluded = new Set([claim.claimantId, ...excluding]);
  const available = (await peopleWithRole(ctx, claim.fundId, "treasurer")).filter((id) => !excluded.has(id));
  if (available.length < minimum) {
    return actionFor(ctx, viewer, "assignTreasurer", await peopleWithRole(ctx, claim.fundId, "administrator"), viewer.roles.includes("administrator"));
  }
  return actionFor(ctx, viewer, kind, available, viewer.roles.includes("treasurer") && !excluded.has(viewer.userId));
}

async function forVote(ctx: QueryCtx, viewer: Member, vote: Doc<"fundVotes">, now: number): Promise<ClaimNextStep> {
  const remaining = Math.max(0, vote.voters.length - vote.yes - vote.no);
  if (vote.closesAt <= now || remaining === 0) return { kind: "finishVote" };
  const assigned = vote.voters.includes(viewer._id);
  const ballot = assigned ? await ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) =>
    q.eq("voteId", vote._id).eq("membershipId", viewer._id)).unique() : null;
  const reviewRules = assigned && !ballot && (await constitutionConsent(ctx, vote.fundId, viewer.userId, now)).needsAgreement;
  let names: string[] = [];
  if (showsPendingVoterNames(vote)) {
    const ballots = await ctx.db.query("fundBallots").withIndex("by_vote_and_member", (q) => q.eq("voteId", vote._id)).take(200);
    const voted = new Set(ballots.map(({ membershipId }) => membershipId));
    const next = vote.voters.filter((id) => !voted.has(id)).slice(0, nameLimit);
    const members = await Promise.all(next.map((id) => ctx.db.get("fundMemberships", id)));
    names = await namesFor(ctx, vote.fundId, members.flatMap((member) =>
      member?.fundId === vote.fundId && member.status === "active" ? [member.userId] : []));
  }
  return { kind: "vote", names, remaining, yesRequired: vote.yesRequired, canVote: assigned && !ballot && !reviewRules, reviewRules };
}

async function forPayment(ctx: QueryCtx, viewer: Member, claim: Doc<"fundClaims">, payout: Doc<"fundPayouts"> | null) {
  if (!payout) return;
  const state = payout.state;
  if (state === "reserved") return forTreasurers(ctx, viewer, claim, "preparePayment", [], 2);
  const senderId = payout.senderId;
  if (state === "sent" || (state === "uncertain" && payout.proofId)) {
    return forTreasurers(ctx, viewer, claim, state === "sent" ? "confirmPayment" : "confirmPaymentOnHold", [senderId, payout.recordedBy]);
  }
  const sender = senderId && await getActiveFundMembership(ctx, senderId, claim.fundId);
  const eligibleSender = sender && sender.roles.includes("treasurer") && sender.userId !== claim.claimantId ? sender : null;
  if (state === "prepared") {
    return eligibleSender ? forTreasurers(ctx, viewer, claim, "approveTransfer", [senderId]) : forTreasurers(ctx, viewer, claim, "resetPayment");
  }
  if (state === "authorised" || state === "uncertain") {
    const kind = state === "authorised" ? "recordTransfer" : "recoverTransfer";
    if (eligibleSender) {
      return actionFor(ctx, viewer, kind, [eligibleSender.userId], viewer.userId === eligibleSender.userId);
    }
    return forTreasurers(ctx, viewer, claim, state === "authorised" ? "checkBank" : kind);
  }
}

export async function claimNextStep(ctx: QueryCtx, viewer: Member, claim: Doc<"fundClaims">, vote: Doc<"fundVotes"> | null,
  payout: Doc<"fundPayouts"> | null, voteOnHold: boolean, now: number): Promise<ClaimNextStep | undefined> {
  const owner = viewer.userId === claim.claimantId;
  switch (claim.status) {
    case "draft":
    case "needsInformation": {
      const identify = owner || viewer.roles.includes("treasurer") || claim.shareRequesterName;
      return actionFor(ctx, viewer, claim.status === "draft" ? "submit" : "reply", identify ? [claim.claimantId] : [], owner);
    }
    case "submitted": return forTreasurers(ctx, viewer, claim, "review");
    case "voting": return vote && !voteOnHold && vote.status === "open"
      ? forVote(ctx, viewer, vote, now) : forTreasurers(ctx, viewer, claim, "resolveVote");
    case "paymentHold": return forTreasurers(ctx, viewer, claim, "retryPayment");
    case "approved": return forPayment(ctx, viewer, claim, payout);
  }
}
