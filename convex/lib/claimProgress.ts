import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { ClaimProgress } from "../claimValidators";
import { claimNextStep } from "./claimNextStep";
import { voteBlock } from "./fundVoting";
import { readPayoutReviewMode } from "./payoutReview";
import { fundMemberDisplayName } from "./constitutionConsent";

async function meetingActivity(ctx: QueryCtx, claim: Doc<"fundClaims">, vote: Doc<"fundVotes"> | null, payout: Doc<"fundPayouts"> | null) {
  if (!claim.openedOnBehalfBy) return;
  type Entry = NonNullable<ClaimProgress["meetingActivity"]>[number];
  const events: { action: Entry["action"]; actor?: Id<"users">; subject?: Id<"users"> }[] = [
    { action: "opened", actor: claim.openedOnBehalfBy, subject: claim.claimantId },
    { action: "submitted", actor: claim.submittedOnBehalfBy, subject: claim.claimantId },
    { action: "decision", actor: vote?.meeting ? vote.startedBy : undefined, subject: claim.claimantId },
    { action: "preparation", actor: payout?.authorisedOnBehalfOf ? payout.authorisedBy : undefined, subject: payout?.senderId },
    { action: "approval", actor: payout?.authorisedBy, subject: payout?.authorisedOnBehalfOf },
    { action: "transfer", actor: payout?.recordedBy, subject: payout?.recordedOnBehalfOf },
    { action: "paid", actor: payout?.confirmedBy, subject: payout?.confirmedOnBehalfOf },
  ];
  const ids = new Set(events.flatMap(({ actor, subject }) => actor && subject ? [actor, subject] : []));
  const names = new Map(await Promise.all([...ids].map(async (id) => [id, await fundMemberDisplayName(ctx, claim.fundId, id)] as const)));
  return events.flatMap(({ action, actor, subject }) => actor && subject ? [{
    action, recorder: names.get(actor) ?? "Fund administrator", subject: names.get(subject) ?? "Fund member",
  }] : []);
}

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
    meetingActivity: includePaymentDetails ? await meetingActivity(ctx, claim, currentVote, currentPayout) : undefined,
  };
  return { progress, paidPence: paid ? paid.actualPence ?? paid.amountPence : undefined };
}
