import { v, type Validator } from "convex/values";

export const fundRole = v.union(v.literal("administrator"), v.literal("treasurer"));
export const membershipStatus = v.union(v.literal("active"), v.literal("suspended"), v.literal("former"));
export const paymentVisibility = v.union(v.literal("treasurers"), v.literal("members"));
export const inviteDelivery = v.union(v.literal("sending"), v.literal("sent"), v.literal("failed"));
export const inviteSourceArgs = { token: v.optional(v.string()), invitationId: v.optional(v.string()) };
export const inviteLookupValidator = v.union(v.object({ tokenDigest: v.string() }), v.object({ invitationId: v.string() }));

export function paginated<T extends Validator<unknown, "required", string>>(item: T) {
  return v.object({
    page: v.array(item),
    isDone: v.boolean(),
    continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
  });
}
