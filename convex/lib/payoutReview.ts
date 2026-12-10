import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { PayoutReviewMode } from "../fundDecisionValidators";

export const defaultPayoutReviewMode: PayoutReviewMode = "twoTreasurers";

export async function readPayoutReviewMode(ctx: QueryCtx, payout: Doc<"fundPayouts">): Promise<PayoutReviewMode> {
  if (payout.reviewMode) return payout.reviewMode;
  // Existing payouts with a preparation or transfer attempt used two treasurers.
  if (payout.state !== "reserved" || payout.preparationRevision || payout.transferAttempt) return defaultPayoutReviewMode;
  return (await ctx.db.get("funds", payout.fundId))?.payoutReviewMode ?? defaultPayoutReviewMode;
}

export function canVerifyPayout(mode: PayoutReviewMode, payout: Doc<"fundPayouts">, userId: Id<"users">) {
  return mode === "oneTreasurer" || (payout.senderId !== userId && payout.recordedOnBehalfOf !== userId && payout.recordedBy !== userId);
}
