import { v } from "convex/values";

export const voteStatus = v.union(v.literal("open"), v.literal("held"), v.literal("passed"), v.literal("declined"), v.literal("closed"));
export const ballotVisibility = v.union(v.literal("anonymous"), v.literal("named"));
export const payoutStatus = v.union(v.literal("reserved"), v.literal("prepared"), v.literal("authorised"), v.literal("sent"),
  v.literal("uncertain"), v.literal("paid"), v.literal("released"));
export const loanPlan = v.object({ firstDueDay: v.string(), installments: v.number() });
export const decisionLimits = v.object({
  requested: v.number(), costShare: v.number(), eventRemaining: v.number(), memberRemaining: v.number(),
  availableCash: v.number(), minimumReserve: v.number(), cashAboveReserve: v.number(), maximum: v.number(),
  version: v.number(), exception: v.boolean(), reasons: v.array(v.string()),
});
