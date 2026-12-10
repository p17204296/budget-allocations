import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { proposedFundRules } from "../constitutionRules";
import { getActiveFundMembership } from "./fundAccess";
import { evaluateClaim } from "./fundEligibility";
import { audit, changeReserved } from "./fundLedger";
import { currentConstitution } from "./publishConstitution";

export function showsPendingVoterNames(vote: Doc<"fundVotes">) {
  return vote.ballotVisibility === "named" && vote.showPendingVoterNames === true;
}

export function approvedLimit(limits: Doc<"fundVotes">["limits"], vote: Doc<"fundVotes">) {
  if (limits.exception && !vote.limits.exception) return 0;
  const unanimous = vote.voters.length > 0 && vote.yesRequired === vote.voters.length &&
    vote.yes === vote.voters.length && vote.no === 0;
  if (vote.amountException && !unanimous) return 0;
  const maximum = vote.amountException ? limits.exceptionMaximum ?? 0 : limits.maximum;
  return Math.min(vote.amountPence, maximum);
}

export async function voteBlock(ctx: QueryCtx, claim: Doc<"fundClaims">, vote: Doc<"fundVotes">, now: number) {
  if (claim.voteId !== vote._id || claim.revision !== vote.claimRevision || claim.status !== "voting") return "The claim changed after this vote opened.";
  const [current, original, currentConsent, claimant, ...voters] = await Promise.all([
    currentConstitution(ctx, claim.fundId, now), ctx.db.get("constitutionVersions", vote.versionId),
    ctx.db.query("constitutionVersions").withIndex("by_fund_agreement_and_effective_at", (q) =>
      q.eq("fundId", claim.fundId).eq("requiresAgreement", true).lte("effectiveAt", now)).order("desc").first(),
    getActiveFundMembership(ctx, claim.claimantId, claim.fundId),
    ...vote.voters.map((id) => ctx.db.get("fundMemberships", id)),
  ]);
  if (!current || !original || (current._id !== original._id &&
      (JSON.stringify(current.rules ?? proposedFundRules) !== JSON.stringify(original.rules ?? proposedFundRules) ||
        (currentConsent?.version ?? 0) > original.version))) return "The constitution changed during this vote.";
  if (!claimant || voters.some((voter) => voter?.fundId !== claim.fundId || voter.status !== "active")) return "A participant is no longer eligible.";
  return null;
}

export async function holdVote(ctx: MutationCtx, claim: Doc<"fundClaims">, vote: Doc<"fundVotes">, reason: string) {
  await ctx.db.patch("fundVotes", vote._id, { status: "held", holdReason: reason });
  if (claim.voteId === vote._id && claim.status === "voting") await ctx.db.patch("fundClaims", claim._id, { holdReason: reason });
  await audit(ctx, claim.fundId, undefined, "voteHeld", vote._id, reason);
}

export async function reserveVote(ctx: MutationCtx, claim: Doc<"fundClaims">, vote: Doc<"fundVotes">, now: number) {
  const existing = await ctx.db.query("fundPayouts").withIndex("by_vote", (q) => q.eq("voteId", vote._id)).unique();
  if (existing) return;
  const review = await evaluateClaim(ctx, claim, now);
  if (!review?.account || approvedLimit(review.limits, vote) < vote.amountPence) {
    const holdReason = review?.limits.reasons[0] ?? "The approved amount no longer fits the current rules or available cash.";
    await ctx.db.patch("fundClaims", claim._id, { status: "paymentHold", holdReason });
    await audit(ctx, claim.fundId, undefined, "reservationHeld", vote._id, holdReason);
    return;
  }
  const payoutId = await ctx.db.insert("fundPayouts", {
    fundId: claim.fundId, claimId: claim._id, claimantId: claim.claimantId, eventId: claim.eventId ?? claim._id,
    voteId: vote._id, amountPence: vote.amountPence, state: "reserved", active: true,
  });
  await changeReserved(ctx, review.account, vote.amountPence, now);
  await ctx.db.patch("fundClaims", claim._id, { status: "approved", payoutId, holdReason: undefined });
  await audit(ctx, claim.fundId, undefined, "payoutReserved", payoutId);
}

export async function finishVote(ctx: MutationCtx, claim: Doc<"fundClaims">, vote: Doc<"fundVotes">, now: number) {
  const passed = vote.yes >= vote.yesRequired;
  // A passed vote may contend with other approvals for the same cash and rolling limits.
  await ctx.db.patch("fundVotes", vote._id, { status: passed ? "passed" : "declined" });
  if (passed) await reserveVote(ctx, claim, vote, now);
  else await ctx.db.patch("fundClaims", claim._id, { status: "declined", holdReason: undefined });
  await audit(ctx, claim.fundId, undefined, passed ? "votePassed" : "voteDeclined", vote._id);
}
