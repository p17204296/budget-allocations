"use node";

import { Resend } from "resend";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";

const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const pounds = (pence: number) => money.format(pence / 100);

export const send = internalAction({
  args: { id: v.id("fundReportEmails") }, returns: v.null(),
  handler: async (ctx, { id }): Promise<null> => {
    const key = process.env.RESEND_API_KEY;
    const from = process.env.AUTH_EMAIL_FROM;
    const origin = process.env.APP_URL ?? process.env.SITE_URL;
    if (!key || !from || !origin) return null;
    const job = await ctx.runMutation(internal.fundReports.lease, { id });
    if (!job) return null;
    let providerId: string | undefined;
    let retryable = true;
    try {
      const url = new URL(`/fund/${job.fundId}/reports/${job.month}`, origin).href;
      const result = await new Resend(key).emails.send({
        from, to: [job.email], subject: "Your Family Mutual Support Fund monthly update",
        text: [`Fund update for ${job.month}.`, `Scheduled: ${pounds(job.duePence)}. Received: ${pounds(job.receivedPence)}.`,
          `Payouts: ${pounds(job.payoutPence)}. Closing recorded cash: ${pounds(job.closingPence)}. Set aside: ${pounds(job.reservedPence)}.`,
          `Read the report after signing in: ${url}`].join("\n"),
        tags: [{ name: "fund_report_job", value: id }],
      }, { idempotencyKey: `fund-report/${id}` });
      providerId = result.data?.id;
      const status = result.error?.statusCode;
      retryable = status == null || status === 408 || status === 409 || status === 429 || status >= 500;
    } catch {
      retryable = true;
    }
    await ctx.runMutation(internal.fundReports.finish, { id, attempt: job.attempt, providerId, retryable });
    return null;
  },
});
