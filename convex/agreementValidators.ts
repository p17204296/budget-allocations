import { v } from "convex/values";

export const agreementRecipient = v.object({
  acceptedAt: v.number(),
  fullName: v.string(),
  verifiedEmail: v.optional(v.string()),
});

export const providerDelivery = v.union(
  v.literal("sent"), v.literal("delayed"), v.literal("delivered"),
  v.literal("failed"), v.literal("bounced"), v.literal("suppressed"),
);

export const agreementDeliveryStatus = v.union(
  v.literal("pending"), v.literal("sending"), v.literal("reviewNeeded"), providerDelivery,
);

export const agreementDeliveryAction = v.union(v.literal("retry"), v.literal("resend"));

export const agreementSummary = v.object({
  id: v.id("constitutionAcceptances"),
  fullName: v.string(),
  version: v.number(),
  acceptedAt: v.number(),
  canPreview: v.boolean(),
  canVerifyDelivery: v.boolean(),
  delivery: v.union(v.null(), v.object({
    id: v.id("fundAgreementEmails"),
    status: agreementDeliveryStatus,
    action: v.union(v.null(), agreementDeliveryAction),
  })),
});
