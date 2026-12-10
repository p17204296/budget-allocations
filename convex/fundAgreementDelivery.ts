"use node";

import { v } from "convex/values";
import type { FunctionArgs } from "convex/server";
import { Resend } from "resend";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { agreementJobTag, agreementMailReady, agreementSubject } from "./lib/agreementDelivery";
import { storedAgreementPdf } from "./lib/storedAgreementPdf";

type Outcome = FunctionArgs<typeof internal.fundAgreementQueue.finish>["result"];

export const processJob = internalAction({
  args: { id: v.id("fundAgreementEmails") },
  returns: v.null(),
  handler: async (ctx, { id }): Promise<null> => {
    const apiKey = process.env.RESEND_API_KEY;
    const configuredSender = process.env.AUTH_EMAIL_FROM;
    if (!agreementMailReady() || !apiKey || !configuredSender) return null;
    const job = await ctx.runMutation(internal.fundAgreementQueue.claim, { id });
    if (!job) return null;
    const { attempt, acceptanceId } = job;
    let result: Outcome;
    try {
      const pdf = await storedAgreementPdf(ctx, acceptanceId);
      const recipient = await ctx.runMutation(internal.fundAgreementQueue.beginSubmission, { id, attempt, configuredSender });
      if (!recipient) return null;
      const response = await new Resend(apiKey).emails.send({
        from: recipient.sender,
        to: [recipient.email],
        subject: agreementSubject,
        text: "Your family fund agreement is attached. You can also find this copy under Documents → My agreements in Budget Allocations.",
        attachments: [{ filename: pdf.filename, content: pdf.content, contentType: "application/pdf" }],
        tags: [{ name: agreementJobTag, value: id }],
      }, { idempotencyKey: `fund-agreement/${id}` });
      if (response.data) {
        result = { kind: "sent", providerId: response.data.id };
      } else if (response.error.name === "invalid_idempotent_request") {
        result = { kind: "reviewNeeded" };
      } else {
        const status = response.error.statusCode;
        result = { kind: status === null || status === 408 || status === 409 || status === 429 || status >= 500 ? "retryable" : "failed" };
      }
    } catch {
      result = { kind: "retryable" };
    }
    await ctx.runMutation(internal.fundAgreementQueue.finish, { id, attempt, result });
    return null;
  },
});

function deliveryStatus(event: unknown) {
  switch (event) {
    case "email.sent": return "sent";
    case "email.delivery_delayed": return "delayed";
    case "email.delivered": return "delivered";
    case "email.bounced": return "bounced";
    case "email.failed": return "failed";
    case "email.suppressed":
    case "email.complained": return "suppressed";
    default: return null;
  }
}

export const receiveWebhook = internalAction({
  args: { payload: v.string(), id: v.string(), timestamp: v.string(), signature: v.string() },
  returns: v.union(v.literal("accepted"), v.literal("invalid"), v.literal("retry")),
  handler: async (ctx, { payload, id, timestamp, signature }): Promise<"accepted" | "invalid" | "retry"> => {
    const secret = process.env.FUND_AGREEMENT_WEBHOOK_SECRET;
    if (!secret) return "invalid";
    let event: unknown;
    try {
      event = new Resend("webhook-verification").webhooks.verify({
        payload, headers: { id, timestamp, signature }, webhookSecret: secret,
      });
    } catch {
      return "invalid";
    }
    if (typeof event !== "object" || event === null || !("type" in event) || !("created_at" in event) || !("data" in event)) return "invalid";
    const status = deliveryStatus(event.type);
    if (!status) return "accepted";
    const data = event.data;
    if (typeof data !== "object" || data === null || !("email_id" in data) ||
      typeof data.email_id !== "string" || !data.email_id || data.email_id.length > 128 || typeof event.created_at !== "string") return "invalid";
    const at = Date.parse(event.created_at);
    if (!Number.isFinite(at)) return "invalid";
    const tags = "tags" in data ? data.tags : undefined;
    const jobTag = tags && typeof tags === "object" && agreementJobTag in tags && typeof tags[agreementJobTag] === "string"
      ? tags[agreementJobTag] : undefined;
    const reportTag = tags && typeof tags === "object" && "fund_report_job" in tags && typeof tags.fund_report_job === "string"
      ? tags.fund_report_job : undefined;
    if (reportTag || ("subject" in data && data.subject === "Your Family Mutual Support Fund monthly update")) {
      const matched = await ctx.runMutation(internal.fundReports.recordProviderEvent, {
        providerId: data.email_id, jobTag: reportTag, at, status,
      });
      return matched || reportTag ? "accepted" : "retry";
    }
    const isAgreement = "subject" in data && data.subject === agreementSubject;
    if (!jobTag && !isAgreement) return "accepted";
    const matched = await ctx.runMutation(internal.fundAgreementQueue.recordProviderEvent, {
      providerId: data.email_id, jobTag, at, status,
    });
    return matched || jobTag ? "accepted" : "retry";
  },
});
