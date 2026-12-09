import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { ClaimProgress } from "../claimValidators";
import { claimNextStep } from "./claimNextStep";
import { voteBlock } from "./fundVoting";
import { readPayoutReviewMode } from "./payoutReview";

export async function readClaimProgress(ctx: QueryCtx, claim: Doc<"fundClaims">, viewer: Doc<"fundMemberships">, includePaymentDetails: boolean) {
  const [vote, payout] = await Promise.all([
    claim.voteId ? ctx.db.get("fundVotes", claim.voteId) : null,
    claim.payoutId ? ctx.db.get("fundPayouts", claim.payoutId) : null,
  ]);
  const currentVote = vote?.fundId === claim.fundId && vote.claimId === claim._id ? vote : null;
  const currentPayout = payout?.fundId === claim.fundId && payout.claimId === claim._id ? payout : null;
  const payment = currentPayout && { payout: currentPayout, mode: await readPayoutReviewMode(ctx, currentPayout) };
  const paid = currentPayout?.state === "paid" ? currentPayout : null;
  const now = Date.now();
  const voteOnHold = currentVote?.status === "held" || Boolean(currentVote?.status === "open" && claim.status === "voting" &&
    await voteBlock(ctx, claim, currentVote, now));
  const progress: ClaimProgress = {
    submittedAt: claim.submittedAt, sharedAt: claim.publicAt, withdrawnAt: claim.withdrawnAt,
    voteOnHold, votePassed: currentVote?.status === "passed",
    paymentState: includePaymentDetails ? currentPayout?.state : undefined,
    paymentReviewMode: payment?.mode,
    paymentReservedAt: currentPayout?._creationTime,
    paidDay: paid?.settledDay,
    nextStep: await claimNextStep(ctx, viewer, claim, currentVote, payment, voteOnHold, now),
  };
  return { progress, paidPence: paid ? paid.actualPence ?? paid.amountPence : undefined };
}
