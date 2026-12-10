import { v, type Infer } from "convex/values";

export const voteStatus = v.union(v.literal("open"), v.literal("held"), v.literal("passed"), v.literal("declined"), v.literal("closed"));
export const ballotVisibility = v.union(v.literal("anonymous"), v.literal("named"));
export const payoutStatus = v.union(v.literal("reserved"), v.literal("prepared"), v.literal("authorised"), v.literal("sent"),
  v.literal("uncertain"), v.literal("paid"), v.literal("released"));
export const payoutReviewMode = v.union(v.literal("oneTreasurer"), v.literal("twoTreasurers"));
export type PayoutReviewMode = Infer<typeof payoutReviewMode>;
export const loanPlan = v.object({ firstDueDay: v.string(), installments: v.number() });
export const decisionLimits = v.object({
  requested: v.number(), costShare: v.number(), eventRemaining: v.number(), memberRemaining: v.number(),
  availableCash: v.number(), minimumReserve: v.number(), cashAboveReserve: v.number(), maximum: v.number(),
  version: v.number(), exception: v.boolean(), reasons: v.array(v.string()),
  exceptionMaximum: v.optional(v.number()),
  cashBeforeCommitments: v.optional(v.number()), otherCommitments: v.optional(v.number()), expenseSharePercent: v.optional(v.number()),
  votingThresholds: v.optional(v.object({
    majorityThroughPence: v.number(), supermajorityThroughPence: v.number(), supermajorityPercent: v.number(),
  })),
});
