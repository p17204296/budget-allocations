import { v, type Validator } from "convex/values";

export const fundRole = v.union(v.literal("administrator"), v.literal("treasurer"));
export const membershipStatus = v.union(v.literal("active"), v.literal("suspended"), v.literal("former"));
export const inviteDelivery = v.union(v.literal("sending"), v.literal("sent"), v.literal("failed"));

export function paginated<T extends Validator<unknown, "required", string>>(item: T) {
  return v.object({
    page: v.array(item),
    isDone: v.boolean(),
    continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
  });
}
