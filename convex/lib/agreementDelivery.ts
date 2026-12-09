import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { Infer } from "convex/values";
import type { agreementDeliveryAction as deliveryActionValidator } from "../agreementValidators";
import { getActiveFundMembership } from "./fundAccess";
import { normalizeEmail } from "./fundInviteSecrets";
import { mailRecipientAllowed } from "./fundMailRouting";

export const agreementSubject = "Your family fund agreement";
export const agreementJobTag = "fund_agreement_job";
export const agreementRetryWindowMs = 23 * 60 * 60_000;
export const agreementAttemptLimit = 6;

export function agreementMailReady() {
  return Boolean(process.env.RESEND_API_KEY && process.env.AUTH_EMAIL_FROM && process.env.FUND_AGREEMENT_WEBHOOK_SECRET);
}

export function latestAgreementEmail(ctx: QueryCtx, acceptanceId: Id<"constitutionAcceptances">) {
  return ctx.db.query("fundAgreementEmails").withIndex("by_acceptance", (q) => q.eq("acceptanceId", acceptanceId)).order("desc").first();
}

export function agreementDeliveryAction(job: Doc<"fundAgreementEmails">, now: number): Infer<typeof deliveryActionValidator> | null {
  switch (job.status) {
    case "failed":
      if (!job.providerId && (job.attempts ?? 0) < agreementAttemptLimit &&
          (job.firstSubmissionAt === undefined || now - job.firstSubmissionAt < agreementRetryWindowMs)) return "retry";
      return "resend";
    case "bounced":
    case "sent":
    case "delivered":
    case "reviewNeeded":
      return "resend";
    default:
      return null;
  }
}

export async function agreementDeliveryAddress(ctx: QueryCtx, acceptance: Doc<"constitutionAcceptances">) {
  const user = await ctx.db.get("users", acceptance.userId);
  const membership = await getActiveFundMembership(ctx, acceptance.userId, acceptance.fundId);
  if (!await ctx.db.get("funds", acceptance.fundId) || !user?.email || user.isAnonymous ||
      !mailRecipientAllowed(user.email) || membership?._id !== acceptance.membershipId) return null;
  const email = normalizeEmail(user.email);
  return email === (acceptance.deliveryEmail ?? acceptance.verifiedEmail) ? email : null;
}
