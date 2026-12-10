import { v, type Infer } from "convex/values";
import { payoutReviewMode, payoutStatus } from "./fundDecisionValidators";

export const claimCategory = v.union(
  v.literal("repairs"), v.literal("medical"), v.literal("funeral"), v.literal("insurance"),
  v.literal("jobLoss"), v.literal("urgentTravel"), v.literal("appliance"), v.literal("excluded"), v.literal("other"),
);
export const claimCategories = {
  repairs: "Urgent car or home repair",
  medical: "Medical or dental expense",
  funeral: "Funeral costs",
  insurance: "Insurance excess",
  jobLoss: "Job loss",
  urgentTravel: "Urgent travel",
  appliance: "Essential appliance replacement",
  excluded: "Holiday, party, servicing, fine, investment, routine bill or debt",
  other: "Something else",
} satisfies Record<Infer<typeof claimCategory>, string>;

export const claimDetails = v.object({
  category: v.optional(claimCategory), expenseDate: v.optional(v.string()), description: v.string(),
  totalPence: v.optional(v.number()), requestedPence: v.optional(v.number()),
});
export const claimStatus = v.union(v.literal("draft"), v.literal("submitted"), v.literal("needsInformation"), v.literal("withdrawn"),
  v.literal("voting"), v.literal("paymentHold"), v.literal("approved"), v.literal("paid"), v.literal("declined"));
const claimNextAction = v.union(
  v.literal("submit"), v.literal("reply"), v.literal("review"), v.literal("recordMeetingApproval"), v.literal("resolveVote"), v.literal("retryPayment"),
  v.literal("preparePayment"), v.literal("approveTransfer"), v.literal("recordTransfer"), v.literal("recoverTransfer"), v.literal("checkBank"),
  v.literal("confirmPayment"), v.literal("confirmPaymentOnHold"), v.literal("resetPayment"), v.literal("assignTreasurer"),
);
const claimNextStep = v.union(
  v.object({ kind: claimNextAction, names: v.array(v.string()), morePeople: v.boolean(), canAct: v.boolean() }),
  v.object({ kind: v.literal("vote"), names: v.array(v.string()), remaining: v.number(), yesRequired: v.number(),
    canVote: v.boolean(), reviewRules: v.boolean() }),
  v.object({ kind: v.literal("finishVote") }),
);
export const meetingPayoutAction = v.union(v.literal("preparation"), v.literal("approval"), v.literal("transfer"), v.literal("paid"));
export const claimProgress = v.object({
  submittedAt: v.optional(v.number()), sharedAt: v.optional(v.number()), withdrawnAt: v.optional(v.number()),
  voteOnHold: v.boolean(), votePassed: v.boolean(),
  paymentState: v.optional(payoutStatus), paymentReservedAt: v.optional(v.number()), paidDay: v.optional(v.string()),
  paymentReviewMode: v.optional(payoutReviewMode),
  nextStep: v.optional(claimNextStep),
  meetingActivity: v.optional(v.array(v.object({
    action: v.union(v.literal("opened"), v.literal("submitted"), v.literal("decision"), meetingPayoutAction),
    recorder: v.string(), subject: v.string(), earlierAttempt: v.optional(v.number()), archivedId: v.optional(v.id("fundPayoutMeetingHistory")),
  }))),
});
export const claimEvidenceType = v.union(v.literal("application/pdf"), v.literal("image/jpeg"), v.literal("image/png"));
export const claimEvidencePurpose = v.optional(v.union(v.literal("voter"), v.literal("transfer")));
export const claimMessageKind = v.union(v.literal("help"), v.literal("request"), v.literal("reply"));
export const claimRef = { fundId: v.id("funds"), id: v.id("fundClaims") };
export const claimEvidenceLimit = 5;

export type ClaimDetails = Infer<typeof claimDetails>;
export type ClaimStatus = Infer<typeof claimStatus>;
export type ClaimProgress = Infer<typeof claimProgress>;
export type ClaimNextStep = Infer<typeof claimNextStep>;
export type ClaimNextAction = Infer<typeof claimNextAction>;
export type ClaimEvidenceType = Infer<typeof claimEvidenceType>;

export const claimStage = v.union(v.literal("active"), v.literal("awaitingPayment"), v.literal("approved"), v.literal("closed"), v.literal("all"));
export type ClaimStage = Infer<typeof claimStage>;

export function matchesClaimStage(status: Infer<typeof claimStatus>, stage: ClaimStage = "all") {
  if (stage === "all") return true;
  if (stage === "awaitingPayment") return status === "approved";
  if (stage === "approved") return status === "approved" || status === "paid";
  if (stage === "closed") return status === "declined" || status === "withdrawn";
  return status !== "paid" && status !== "declined" && status !== "withdrawn";
}
