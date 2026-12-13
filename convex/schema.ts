import { eventFields, eventItemFields } from "./eventValidators";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { scenarioFields, rowValidator, oneOffValidator } from "./scenarioValidators";
import { authTables } from "@convex-dev/auth/server";
import { workspace } from "./workspaceValidators";
import { feedbackPage } from "./feedbackValidators";
import { fundRole, inviteDelivery, membershipStatus, paymentVisibility } from "./fundValidators";
import { agreementDeliveryStatus } from "./agreementValidators";
import { constitutionDraftFields } from "./constitutionValidators";
import { constitutionRules } from "./constitutionRules";
import { claimDetails, claimEvidenceType, claimMessageKind, claimStatus, meetingPayoutAction } from "./claimValidators";
import { ballotVisibility, decisionLimits, loanPlan, payoutReviewMode, payoutStatus, voteStatus } from "./fundDecisionValidators";

const applicationTables = {
  funds: defineTable({
    name: v.string(),
    shortName: v.string(),
    key: v.optional(v.string()),
    createdBy: v.optional(v.id("users")),
    ballotVisibility: v.optional(ballotVisibility),
    paymentVisibility: v.optional(paymentVisibility),
    payoutReviewMode: v.optional(payoutReviewMode),
  }).index("by_key", ["key"]).index("by_creator", ["createdBy"]),
  fundMemberships: defineTable({
    fundId: v.id("funds"),
    userId: v.id("users"),
    status: membershipStatus,
    roles: v.array(fundRole),
    changedAt: v.optional(v.number()),
    reactivation: v.optional(v.object({ actorId: v.id("users"), reason: v.string(), expiresAt: v.number() })),
  }).index("by_fund_and_user", ["fundId", "userId"])
    .index("by_fund_status_roles", ["fundId", "status", "roles"])
    .index("by_user_and_status", ["userId", "status"]),
  fundMembershipEvents: defineTable({
    fundId: v.id("funds"),
    membershipId: v.id("fundMemberships"),
    actorId: v.optional(v.id("users")),
    reason: v.string(),
    at: v.number(),
    before: v.optional(v.object({ status: membershipStatus, roles: v.array(fundRole) })),
    after: v.object({ status: membershipStatus, roles: v.array(fundRole) }),
  }).index("by_membership_and_at", ["membershipId", "at"]),
  fundContributionPrograms: defineTable({
    fundId: v.id("funds"), firstMonth: v.string(), nextMonth: v.string(), memberCursor: v.union(v.string(), v.null()),
    scheduledPence: v.number(), approvedBy: v.id("users"), approvalReference: v.string(),
    monthRules: v.optional(v.object({ versionId: v.id("constitutionVersions"), ratePence: v.number() })),
  }).index("by_fund", ["fundId"]),
  fundContributionSchedules: defineTable({
    fundId: v.id("funds"), membershipId: v.id("fundMemberships"), month: v.string(), included: v.boolean(),
    approvedBy: v.id("users"), approvalReference: v.string(),
  }).index("by_membership_and_month", ["membershipId", "month"]),
  fundContributionObligations: defineTable({
    fundId: v.id("funds"), membershipId: v.id("fundMemberships"), month: v.string(), dueAt: v.number(),
    originalPence: v.number(), amountPence: v.number(), versionId: v.id("constitutionVersions"), revision: v.number(),
    paidPence: v.optional(v.number()),
  }).index("by_membership_and_month", ["membershipId", "month"]).index("by_fund_and_month", ["fundId", "month"]),
  fundContributionCorrections: defineTable({
    fundId: v.id("funds"), membershipId: v.id("fundMemberships"), obligationId: v.id("fundContributionObligations"),
    month: v.string(), beforePence: v.number(), afterPence: v.number(), reason: v.string(), reviewedBy: v.id("users"),
  }).index("by_membership_and_month", ["membershipId", "month"]),
  fundLedgerAccounts: defineTable({
    fundId: v.id("funds"), openingDay: v.string(), openingPence: v.number(), balancePence: v.number(),
    receivedPence: v.number(), payoutPence: v.number(), reservedPence: v.number(), bankCheckNeeded: v.boolean(),
    lastMatchedDay: v.optional(v.string()), lastCheckId: v.optional(v.id("fundBankChecks")), lastReportMonth: v.optional(v.string()),
    bankCheckRequiredThrough: v.optional(v.string()),
  }).index("by_fund", ["fundId"]),
  fundLedgerEntries: defineTable({
    fundId: v.id("funds"), day: v.string(), cashPence: v.number(),
    kind: v.union(v.literal("opening"), v.literal("receipt"), v.literal("receiptReversal"), v.literal("adjustment"), v.literal("payout"), v.literal("payoutCorrection"), v.literal("repayment")),
    actorId: v.id("users"), reference: v.string(), referenceKey: v.optional(v.string()),
    membershipId: v.optional(v.id("fundMemberships")), linkedId: v.optional(v.id("fundLedgerEntries")),
    payoutId: v.optional(v.id("fundPayouts")), reason: v.optional(v.string()),
  }).index("by_fund_and_day", ["fundId", "day"]).index("by_fund_and_reference", ["fundId", "referenceKey"])
    .index("by_linked_and_kind", ["linkedId", "kind"]).index("by_payout_and_kind", ["payoutId", "kind"]),
  fundCashPeriods: defineTable({
    fundId: v.id("funds"), level: v.union(v.literal("year"), v.literal("month"), v.literal("day")), key: v.string(),
    cashPence: v.number(), receivedPence: v.number(), payoutPence: v.number(), reservedPence: v.number(),
  }).index("by_fund_level_and_key", ["fundId", "level", "key"]),
  fundReceipts: defineTable({
    fundId: v.id("funds"), membershipId: v.id("fundMemberships"), entryId: v.id("fundLedgerEntries"),
    amountPence: v.number(), unappliedPence: v.number(), classifiedPence: v.number(), reversed: v.boolean(),
    replacedBy: v.optional(v.id("fundReceipts")),
  }).index("by_fund", ["fundId"]),
  fundReceiptAllocations: defineTable({
    receiptId: v.id("fundReceipts"), obligationId: v.id("fundContributionObligations"),
    amountPence: v.number(), actorId: v.id("users"),
  }).index("by_receipt", ["receiptId"]),
  fundBankChecks: defineTable({
    fundId: v.id("funds"), day: v.string(), bankPence: v.number(), ledgerPence: v.number(),
    differencePence: v.number(), reviewerId: v.id("users"), reason: v.string(),
  }).index("by_fund_and_day", ["fundId", "day"]),
  fundAuditEvents: defineTable({
    fundId: v.id("funds"), actorId: v.optional(v.id("users")), action: v.string(), resource: v.string(),
    note: v.optional(v.string()),
  }).index("by_fund", ["fundId"]),
  fundContributionMonths: defineTable({ fundId: v.id("funds"), month: v.string(), duePence: v.number() })
    .index("by_fund_and_month", ["fundId", "month"]),
  fundMonthlyReports: defineTable({
    fundId: v.id("funds"), month: v.string(), duePence: v.number(), receivedPence: v.number(), payoutPence: v.number(),
    closingPence: v.number(), reservedPence: v.number(), bankCheckDay: v.optional(v.string()),
    recipientQueue: v.optional(v.object({ cursor: v.union(v.string(), v.null()) })), recipientsQueued: v.optional(v.boolean()),
  }).index("by_fund_and_month", ["fundId", "month"]).index("by_recipient_queue", ["recipientQueue"]),
  fundReportEmails: defineTable({
    reportId: v.id("fundMonthlyReports"), membershipId: v.id("fundMemberships"), fundId: v.id("funds"),
    status: agreementDeliveryStatus, attempts: v.number(), nextAttemptAt: v.optional(v.number()),
    providerId: v.optional(v.string()), providerEventAt: v.optional(v.number()), firstAttemptAt: v.optional(v.number()), destination: v.optional(v.string()),
    sender: v.optional(v.string()), reportUrl: v.optional(v.string()),
  }).index("by_report_and_member", ["reportId", "membershipId"]).index("by_report", ["reportId"])
    .index("by_status_and_due", ["status", "nextAttemptAt"]).index("by_provider", ["providerId"]),
  fundInvites: defineTable({
    fundId: v.id("funds"),
    email: v.string(),
    tokenDigest: v.string(),
    createdBy: v.id("users"),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    revokedBy: v.optional(v.id("users")),
    replaces: v.optional(v.id("fundInvites")),
    consumedAt: v.optional(v.number()),
    consumedBy: v.optional(v.id("users")),
    declinedAt: v.optional(v.number()),
    delivery: inviteDelivery,
    challenge: v.optional(v.object({
      userId: v.id("users"), digest: v.string(), salt: v.optional(v.string()), expiresAt: v.number(), attempts: v.number(),
    })),
    verification: v.optional(v.object({
      userId: v.id("users"), expiresAt: v.number(),
    })),
  }).index("by_token_digest", ["tokenDigest"])
    .index("by_fund", ["fundId"])
    .index("by_recipient_and_response", ["email", "delivery", "revokedAt", "consumedAt", "declinedAt", "expiresAt"])
    .index("by_fund_and_email", ["fundId", "email"]),
  fundInviteCodeLimits: defineTable({
    email: v.string(),
    userId: v.optional(v.id("users")),
    windowStartedAt: v.number(),
    requests: v.number(),
    lastRequestAt: v.number(),
  }).index("by_email_and_user", ["email", "userId"]).index("by_user", ["userId"]),
  fundInviteDashboardChallenges: defineTable({
    inviteId: v.id("fundInvites"), userId: v.id("users"), digest: v.string(), salt: v.string(),
    expiresAt: v.number(), attempts: v.number(),
  }).index("by_invite_and_user", ["inviteId", "userId"]),
  constitutionVersions: defineTable({
    fundId: v.id("funds"),
    version: v.number(),
    fundName: v.string(),
    effectiveAt: v.number(),
    summary: v.string(),
    text: v.string(),
    documentHash: v.string(),
    publishedBy: v.id("users"),
    approvalReference: v.string(),
    changes: v.optional(v.string()),
    rules: v.optional(constitutionRules),
    requiresAgreement: v.optional(v.boolean()),
    publishedAt: v.optional(v.number()),
  }).index("by_fund_and_effective_at", ["fundId", "effectiveAt"])
    .index("by_fund_agreement_and_effective_at", ["fundId", "requiresAgreement", "effectiveAt"]),
  constitutionDrafts: defineTable({
    fundId: v.id("funds"),
    revision: v.number(),
    updatedBy: v.id("users"),
    updatedAt: v.number(),
    ...constitutionDraftFields.fields,
  }).index("by_fund", ["fundId"]),
  constitutionAcceptances: defineTable({
    fundId: v.id("funds"),
    userId: v.id("users"),
    invitationId: v.optional(v.id("fundInvites")),
    membershipId: v.id("fundMemberships"),
    versionId: v.id("constitutionVersions"),
    version: v.number(),
    documentHash: v.string(),
    fullName: v.string(),
    verifiedEmail: v.optional(v.string()),
    deliveryEmail: v.optional(v.string()),
    deliveryChallenge: v.optional(v.object({ email: v.string(), salt: v.string(), digest: v.string(), expiresAt: v.number(), attempts: v.number() })),
    acceptedAt: v.number(),
  }).index("by_invitation", ["invitationId"])
    .index("by_fund", ["fundId"])
    .index("by_fund_and_user", ["fundId", "userId"])
    .index("by_fund_user_and_version", ["fundId", "userId", "version"]),
  fundDocuments: defineTable({
    fundId: v.id("funds"),
    storageId: v.id("_storage"),
    title: v.string(),
    filename: v.string(),
    uploadedBy: v.id("users"),
  }).index("by_fund", ["fundId"]).index("by_storage", ["storageId"]),
  fundClaims: defineTable({
    fundId: v.id("funds"), claimantId: v.id("users"), status: claimStatus,
    sharedWithTreasurers: v.boolean(), revision: v.number(), details: claimDetails,
    submittedAt: v.optional(v.number()), versionId: v.optional(v.id("constitutionVersions")),
    shareRequesterName: v.optional(v.boolean()),
    openedOnBehalfBy: v.optional(v.id("users")), submittedOnBehalfBy: v.optional(v.id("users")),
    withdrawnAt: v.optional(v.number()),
    eventId: v.optional(v.id("fundClaims")), voteId: v.optional(v.id("fundVotes")), payoutId: v.optional(v.id("fundPayouts")),
    holdReason: v.optional(v.string()), publicSummary: v.optional(v.string()), publicAt: v.optional(v.number()),
  }).index("by_fund_and_claimant", ["fundId", "claimantId"])
    .index("by_fund_claimant_and_status", ["fundId", "claimantId", "status"])
    .index("by_fund_claimant_status_and_recorder", ["fundId", "claimantId", "status", "openedOnBehalfBy"])
    .index("by_fund_and_recorder", ["fundId", "openedOnBehalfBy"])
    .index("by_fund_and_shared", ["fundId", "sharedWithTreasurers"]).index("by_event", ["eventId"])
    .index("by_fund_and_submitted", ["fundId", "submittedAt"])
    .index("by_fund_and_public_at", ["fundId", "publicAt"]),
  fundClaimEvidence: defineTable({
    claimId: v.id("fundClaims"), storageId: v.id("_storage"), filename: v.string(), mimeType: claimEvidenceType, digest: v.string(),
    purpose: v.optional(v.union(v.literal("voter"), v.literal("transfer"))),
    payoutId: v.optional(v.id("fundPayouts")), transferAttempt: v.optional(v.number()),
  }).index("by_claim", ["claimId"]).index("by_storage", ["storageId"]).index("by_claim_and_digest", ["claimId", "digest"])
    .index("by_claim_and_purpose", ["claimId", "purpose"]).index("by_payout_and_attempt", ["payoutId", "transferAttempt"]),
  fundClaimMessages: defineTable({
    claimId: v.id("fundClaims"), authorId: v.id("users"), kind: claimMessageKind, text: v.string(),
  }).index("by_claim", ["claimId"]),
  fundVotes: defineTable({
    fundId: v.id("funds"), claimId: v.id("fundClaims"), versionId: v.id("constitutionVersions"), startedBy: v.id("users"),
    claimRevision: v.number(), voters: v.array(v.id("fundMemberships")), voterEvidence: v.array(v.id("fundClaimEvidence")),
    status: voteStatus, amountPence: v.number(), yesRequired: v.number(), yes: v.number(), no: v.number(), closesAt: v.number(),
    limits: decisionLimits, exceptionReason: v.optional(v.string()), amountException: v.optional(v.boolean()), holdReason: v.optional(v.string()),
    ballotVisibility: v.optional(ballotVisibility),
    loanPence: v.optional(v.number()), loanTerms: v.optional(v.string()), loanPlan: v.optional(loanPlan),
    showPendingVoterNames: v.optional(v.boolean()),
    meeting: v.optional(v.object({ day: v.string(), reference: v.string() })),
  }).index("by_claim", ["claimId"]).index("by_fund_and_status", ["fundId", "status"])
    .index("by_fund_status_and_close", ["fundId", "status", "closesAt"]),
  fundBallots: defineTable({
    fundId: v.id("funds"), voteId: v.id("fundVotes"), membershipId: v.id("fundMemberships"), userId: v.id("users"), yes: v.boolean(),
    voterName: v.optional(v.string()),
  }).index("by_vote_and_member", ["voteId", "membershipId"]),
  fundPayouts: defineTable({
    fundId: v.id("funds"), claimId: v.id("fundClaims"), eventId: v.id("fundClaims"), claimantId: v.id("users"), voteId: v.id("fundVotes"),
    amountPence: v.number(), state: payoutStatus, active: v.boolean(), settledDay: v.optional(v.string()),
    reviewMode: v.optional(payoutReviewMode),
    senderId: v.optional(v.id("users")), authorisedBy: v.optional(v.id("users")), confirmedBy: v.optional(v.id("users")), recordedBy: v.optional(v.id("users")),
    authorisedOnBehalfOf: v.optional(v.id("users")), recordedOnBehalfOf: v.optional(v.id("users")), confirmedOnBehalfOf: v.optional(v.id("users")),
    payee: v.optional(v.string()), transferDay: v.optional(v.string()), bankReference: v.optional(v.string()),
    bankReferenceKey: v.optional(v.string()), bankTransactionId: v.optional(v.string()), transferProofDigest: v.optional(v.string()),
    actualPence: v.optional(v.number()),
    proofId: v.optional(v.id("fundClaimEvidence")), entryId: v.optional(v.id("fundLedgerEntries")),
    preparationRevision: v.optional(v.number()), transferAttempt: v.optional(v.number()), transferRevision: v.optional(v.number()),
  }).index("by_vote", ["voteId"]).index("by_event", ["eventId"])
    .index("by_fund_and_bank_reference", ["fundId", "bankReferenceKey"])
    .index("by_fund_and_bank_transaction", ["fundId", "bankTransactionId"])
    .index("by_fund_and_transfer_proof", ["fundId", "transferProofDigest"])
    .index("by_claimant_and_active", ["fundId", "claimantId", "active"])
    .index("by_claimant_and_settled_day", ["fundId", "claimantId", "settledDay"]),
  fundPayoutMeetingHistory: defineTable({
    claimId: v.id("fundClaims"), attempt: v.number(), action: meetingPayoutAction, actor: v.id("users"), subject: v.id("users"),
  }).index("by_claim", ["claimId"]),
  fundLoans: defineTable({
    fundId: v.id("funds"), payoutId: v.id("fundPayouts"), borrowerId: v.id("users"), principalPence: v.number(),
    outstandingPence: v.number(), terms: v.string(), plan: v.optional(loanPlan),
  }).index("by_fund", ["fundId"]).index("by_payout", ["payoutId"]).index("by_fund_and_borrower", ["fundId", "borrowerId"]),
  fundLoanEvents: defineTable({
    fundId: v.id("funds"), loanId: v.id("fundLoans"), actorId: v.id("users"), day: v.string(), amountPence: v.number(),
    kind: v.union(v.literal("repayment"), v.literal("writeOff")), entryId: v.optional(v.id("fundLedgerEntries")), reason: v.string(),
  }).index("by_loan", ["loanId"]),
  fundAgreementFiles: defineTable({
    fundId: v.id("funds"),
    acceptanceId: v.id("constitutionAcceptances"),
    storageId: v.id("_storage"),
    renderer: v.optional(v.number()),
  }).index("by_acceptance", ["acceptanceId"]),
  fundAgreementGrants: defineTable({
    acceptanceId: v.id("constitutionAcceptances"),
    fundId: v.id("funds"),
    administratorId: v.id("users"),
    approvalReference: v.string(),
    updatedAt: v.number(),
    revoked: v.boolean(),
  }).index("by_acceptance_and_admin", ["acceptanceId", "administratorId"]),
  fundAgreementEmails: defineTable({
    fundId: v.id("funds"),
    acceptanceId: v.id("constitutionAcceptances"),
    createdAt: v.number(),
    status: agreementDeliveryStatus,
    nextAttemptAt: v.optional(v.number()),
    attempts: v.optional(v.number()),
    firstSubmissionAt: v.optional(v.number()),
    sender: v.optional(v.string()),
    destination: v.optional(v.string()),
    providerId: v.optional(v.string()),
    providerEventAt: v.optional(v.number()),
    requestedBy: v.optional(v.id("users")),
    replaces: v.optional(v.id("fundAgreementEmails")),
  }).index("by_acceptance", ["acceptanceId"])
    .index("by_status_and_due", ["status", "nextAttemptAt"])
    .index("by_provider", ["providerId"]),
  events: defineTable({ ...eventFields, userId: v.id("users"), revision: v.number(), updatedAt: v.number() }).index("by_user", ["userId"]),
  eventItems: defineTable({ ...eventItemFields, userId: v.id("users"), eventId: v.id("events"), position: v.number() }).index("by_user", ["userId"]).index("by_event", ["eventId"]),
  scenarios: defineTable(scenarioFields).index("by_user", ["userId"]).index("by_user_and_updatedAt", ["userId", "updatedAt"]),
  scenarioIncome: defineTable({ userId: v.id("users"), scenarioId: v.id("scenarios"), ...rowValidator.fields })
    .index("by_user", ["userId"]).index("by_scenario", ["scenarioId"]),
  scenarioBudgetItems: defineTable({ userId: v.id("users"), scenarioId: v.id("scenarios"), ...rowValidator.fields })
    .index("by_user", ["userId"]).index("by_scenario", ["scenarioId"]),
  scenarioOneOffCosts: defineTable({ userId: v.id("users"), scenarioId: v.id("scenarios"), ...oneOffValidator.fields })
    .index("by_user", ["userId"]).index("by_scenario", ["scenarioId"]),
  accounts: defineTable({
    userId: v.id("users"),
    name: v.string(),
    type: v.union(v.literal("current"), v.literal("savings")),
    balance: v.optional(v.number()),
  }).index("by_user", ["userId"]),

  assets: defineTable({
    userId: v.id("users"),
    name: v.string(),
    type: v.union(
      v.literal("property"),
      v.literal("investment"),
      v.literal("pension"),
      v.literal("vehicle"),
      v.literal("business"),
      v.literal("valuables"),
      v.literal("crypto"),
      v.literal("other"),
    ),
    customType: v.optional(v.string()),
    currentValue: v.number(),
  }).index("by_user", ["userId"]),

  liabilities: defineTable({
    userId: v.id("users"),
    name: v.string(),
    type: v.union(
      v.literal("credit_card"),
      v.literal("loan"),
      v.literal("mortgage"),
      v.literal("other"),
    ),
    outstandingBalance: v.number(),
  }).index("by_user", ["userId"]),

  budgetItems: defineTable({
    userId: v.id("users"),
    name: v.string(),
    category: v.union(v.literal("essentials"), v.literal("savings")),
    amount: v.number(),
    accountId: v.optional(v.id("accounts")),
    targetAmount: v.optional(v.number()),
    currentSaved: v.optional(v.number()),
    targetDate: v.optional(v.number()),
  }).index("by_user", ["userId"])
   .index("by_user_and_category", ["userId", "category"])
   .index("by_user_and_account", ["userId", "accountId"]),

  income: defineTable({
    userId: v.id("users"),
    amount: v.number(),
    description: v.string(),
  }).index("by_user", ["userId"]),

  userSettings: defineTable({
    userId: v.id("users"),
    currency: v.string(),
    openingWorkspace: v.optional(workspace),
    lastWorkspace: v.optional(workspace),
  }).index("by_user", ["userId"]),

  feedback: defineTable({
    userId: v.id("users"),
    type: v.union(v.literal("idea"), v.literal("problem"), v.literal("other")),
    message: v.string(),
    page: feedbackPage,
    status: v.optional(v.union(v.literal("new"), v.literal("reviewed"), v.literal("archived"))),
    createdAt: v.number(),
  }).index("by_user", ["userId"])
    .index("by_status", ["status"]),
};

export default defineSchema({
  ...authTables,
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    onboardingChoice: v.optional(v.union(v.literal("empty"), v.literal("template"))),
  })
    .index("email", ["email"])
    .index("phone", ["phone"])
    .index("by_anonymous", ["isAnonymous"]),
  ...applicationTables,
});
