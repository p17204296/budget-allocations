import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { ClaimProgress } from "../claimValidators";

export async function readClaimProgress(ctx: QueryCtx, claim: Doc<"fundClaims">, includePaymentDetails: boolean) {
  const [vote, payout] = await Promise.all([
    claim.voteId ? ctx.db.get("fundVotes", claim.voteId) : null,
    claim.payoutId ? ctx.db.get("fundPayouts", claim.payoutId) : null,
  ]);
  const currentVote = vote?.fundId === claim.fundId && vote.claimId === claim._id ? vote : null;
  const currentPayout = payout?.fundId === claim.fundId && payout.claimId === claim._id ? payout : null;
  const paid = currentPayout?.state === "paid" ? currentPayout : null;
  const progress: ClaimProgress = {
    submittedAt: claim.submittedAt, sharedAt: claim.publicAt, withdrawnAt: claim.withdrawnAt,
    voteOnHold: currentVote?.status === "held", votePassed: currentVote?.status === "passed",
    paymentState: includePaymentDetails ? currentPayout?.state : undefined,
    paymentReservedAt: currentPayout?._creationTime,
    paidDay: paid?.settledDay,
  };
  return { progress, paidPence: paid ? paid.actualPence ?? paid.amountPence : undefined };
}
