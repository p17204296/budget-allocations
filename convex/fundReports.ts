import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import { agreementDeliveryStatus, providerDelivery } from "./agreementValidators";
import { paginated } from "./fundValidators";
import { getCurrentFundMember, requireFundTreasurer } from "./lib/fundAccess";
import { contributionMonth, contributionProgram } from "./lib/contributionSchedule";
import { audit, cashAt, cashPeriod } from "./lib/fundLedger";
import { londonDay, londonMonth, monthAfter } from "./lib/londonCalendar";
import { agreementMailReady, agreementRetryWindowMs } from "./lib/agreementDelivery";
import { latestAcceptance } from "./lib/constitutionConsent";
import { normalizeEmail } from "./lib/fundInviteSecrets";
import { mailRecipientAllowed, reportMailOrigin } from "./lib/fundMailRouting";
import type { Doc } from "./_generated/dataModel";

const empty = { page: [], continueCursor: "", isDone: true };
const reportRef = { reportId: v.id("fundMonthlyReports") };
const emailRef = { id: v.id("fundReportEmails") };
const reportFields = {
  month: v.string(), duePence: v.number(), receivedPence: v.number(), payoutPence: v.number(),
  closingPence: v.number(), reservedPence: v.number(), bankCheckDay: v.optional(v.string()),
};
const mailEnabled = () => process.env.FUND_MONTHLY_EMAIL_ENABLED === "1";
const queueReady = () => mailEnabled() && agreementMailReady() && !!reportMailOrigin();
const minute = 60_000;
const attemptLimit = 6;

function canRetry(job: Doc<"fundReportEmails">, now: number) {
  return job.status === "failed" && !job.providerId && job.attempts < attemptLimit &&
    (job.firstAttemptAt === undefined || now - job.firstAttemptAt < agreementRetryWindowMs);
}

export const list = query({
  args: { fundId: v.id("funds"), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundMonthlyReports"), ...reportFields })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    if (!await getCurrentFundMember(ctx, fundId)) return empty;
    const page = await ctx.db.query("fundMonthlyReports").withIndex("by_fund_and_month", (q) => q.eq("fundId", fundId)).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map(({ _id: id, month, duePence, receivedPence, payoutPence, closingPence, reservedPence, bankCheckDay }) =>
      ({ id, month, duePence, receivedPence, payoutPence, closingPence, reservedPence, bankCheckDay })) };
  },
});

export const deliveries = query({
  args: { fundId: v.id("funds"), ...reportRef, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundReportEmails"), status: agreementDeliveryStatus, attempts: v.number(), name: v.string(), canRetry: v.boolean() })),
  handler: async (ctx, { fundId, reportId, paginationOpts }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    if (!actor?.roles.includes("treasurer") || (await ctx.db.get("fundMonthlyReports", reportId))?.fundId !== fundId) return empty;
    const page = await ctx.db.query("fundReportEmails").withIndex("by_report", (q) => q.eq("reportId", reportId)).paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async (job) => {
      const member = await ctx.db.get("fundMemberships", job.membershipId);
      const person = member && await ctx.db.get("users", member.userId);
      return { id: job._id, status: job.status, attempts: job.attempts, name: person?.name || person?.email || "Fund member", canRetry: canRetry(job, Date.now()) };
    })) };
  },
});

export const generate = internalMutation({
  args: { cursor: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("fundLedgerAccounts").withIndex("by_fund").paginate({ cursor: cursor ?? null, numItems: 16 });
    for (const account of page.page) await ctx.scheduler.runAfter(0, internal.fundReports.closeMonth, { accountId: account._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.fundReports.generate, { cursor: page.continueCursor });
    return null;
  },
});

export const closeMonth = internalMutation({
  args: { accountId: v.id("fundLedgerAccounts") }, returns: v.null(),
  handler: async (ctx, { accountId }) => {
    const account = await ctx.db.get("fundLedgerAccounts", accountId);
    if (!account) return null;
    const now = Date.now();
    const month = account.lastReportMonth ? monthAfter(account.lastReportMonth) : account.openingDay.slice(0, 7);
    if (month >= londonMonth(now)) return null;
    const fundId = account.fundId;
    const program = await contributionProgram(ctx, fundId);
    if (program && program.nextMonth <= month) return null;
    const cutoff = new Date(Date.parse(monthAfter(month) + "-01") - 86_400_000).toISOString().slice(0, 10);
    const [monthly, movement, closing, bankCheck] = await Promise.all([
      contributionMonth(ctx, fundId, month), cashPeriod(ctx, fundId, "month", month), cashAt(ctx, account, cutoff, now),
      ctx.db.query("fundBankChecks").withIndex("by_fund_and_day", (q) => q.eq("fundId", fundId).lte("day", cutoff)).order("desc").first(),
    ]);
    let duePence = monthly?.duePence ?? 0;
    if (!monthly && program && program.firstMonth <= month) {
      const legacy = await ctx.db.query("fundContributionObligations").withIndex("by_fund_and_month", (q) =>
        q.eq("fundId", fundId).eq("month", month)).take(1001);
      if (legacy.length > 1000) throw new Error("Backfill the historical contribution total before closing the report.");
      duePence = legacy.reduce((total, row) => total + row.amountPence, 0);
    }
    const queueMail = monthAfter(month) === londonMonth(now) && mailEnabled();
    const reportId = await ctx.db.insert("fundMonthlyReports", { fundId, month, duePence,
      receivedPence: movement?.receivedPence ?? 0, payoutPence: movement?.payoutPence ?? 0,
      closingPence: closing.balancePence, reservedPence: closing.reservedPence, bankCheckDay: bankCheck?.day,
      recipientQueue: queueMail ? { cursor: null } : undefined });
    await ctx.db.patch("fundLedgerAccounts", accountId, { lastReportMonth: month });
    // Backfilled reports are available in the app. Only the immediately previous month produces mail.
    if (queueMail && queueReady()) {
      await ctx.scheduler.runAfter(0, internal.fundReports.queueRecipients, { reportId });
    }
    if (monthAfter(month) < londonMonth(now)) await ctx.scheduler.runAfter(0, internal.fundReports.closeMonth, { accountId });
    return null;
  },
});

export const queueRecipients = internalMutation({
  args: { ...reportRef, cursor: v.optional(v.union(v.string(), v.null())) }, returns: v.null(),
  handler: async (ctx, { reportId, cursor: legacyCursor }) => {
    const report = await ctx.db.get("fundMonthlyReports", reportId);
    const queue = report?.recipientQueue ?? (legacyCursor === undefined ? undefined : { cursor: legacyCursor });
    if (!report || !queue || report.recipientsQueued) return null;
    if (!report.recipientQueue) await ctx.db.patch("fundMonthlyReports", reportId, { recipientQueue: queue });
    if (!queueReady()) return null;
    const page = await ctx.db.query("fundMemberships").withIndex("by_fund_status_roles", (q) =>
      q.eq("fundId", report.fundId).eq("status", "active")).paginate({ cursor: queue.cursor, numItems: 32 });
    for (const membership of page.page) {
      const prior = await ctx.db.query("fundReportEmails").withIndex("by_report_and_member", (q) =>
        q.eq("reportId", reportId).eq("membershipId", membership._id)).unique();
      if (!prior) await ctx.db.insert("fundReportEmails", { reportId, membershipId: membership._id, fundId: report.fundId,
        status: "pending", attempts: 0, nextAttemptAt: Date.now() });
    }
    await ctx.db.patch("fundMonthlyReports", reportId, {
      recipientQueue: page.isDone ? undefined : { cursor: page.continueCursor }, recipientsQueued: page.isDone,
    });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.fundReports.queueRecipients, { reportId });
    return null;
  },
});

export const dispatch = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    if (!queueReady()) {
      if (mailEnabled()) console.warn("Monthly fund email is paused. Configure the sender, provider key and a valid HTTPS APP_URL.");
      return null;
    }
    const reports = await ctx.db.query("fundMonthlyReports").withIndex("by_recipient_queue", (q) => q.gt("recipientQueue", undefined)).take(8);
    for (const report of reports) await ctx.scheduler.runAfter(0, internal.fundReports.queueRecipients, { reportId: report._id });
    for (const status of ["pending", "sending"] as const) {
      const due = await ctx.db.query("fundReportEmails").withIndex("by_status_and_due", (q) =>
        q.eq("status", status).lte("nextAttemptAt", Date.now())).take(8);
      for (const job of due) await ctx.scheduler.runAfter(0, internal.fundReportDelivery.send, { id: job._id });
    }
    return null;
  },
});

export const lease = internalMutation({
  args: emailRef,
  returns: v.union(v.null(), v.object({ email: v.string(), fundId: v.id("funds"), attempt: v.number(), sender: v.string(), reportUrl: v.string(), ...reportFields })),
  handler: async (ctx, { id }) => {
    const origin = reportMailOrigin();
    const configuredSender = process.env.AUTH_EMAIL_FROM;
    if (!queueReady() || !origin || !configuredSender) return null;
    const job = await ctx.db.get("fundReportEmails", id);
    const now = Date.now();
    if (!job || (job.status !== "pending" && job.status !== "sending") || (job.nextAttemptAt ?? Infinity) > now) return null;
    const [report, member] = await Promise.all([ctx.db.get("fundMonthlyReports", job.reportId), ctx.db.get("fundMemberships", job.membershipId)]);
    const user = member ? await ctx.db.get("users", member.userId) : null;
    const acceptance = member ? await latestAcceptance(ctx, job.fundId, member.userId) : null;
    const email = user?.email ? normalizeEmail(user.email) : "";
    if (!report || member?.fundId !== job.fundId || member.status !== "active" || user?.isAnonymous ||
        !email || (acceptance?.deliveryEmail ?? acceptance?.verifiedEmail) !== email || !mailRecipientAllowed(email) || (job.destination && job.destination !== email)) {
      await ctx.db.patch("fundReportEmails", id, { status: "suppressed", nextAttemptAt: undefined });
      return null;
    }
    if (job.attempts >= attemptLimit || (job.firstAttemptAt !== undefined &&
        (now - job.firstAttemptAt >= agreementRetryWindowMs || !job.sender || !job.reportUrl))) {
      await ctx.db.patch("fundReportEmails", id, { status: "reviewNeeded", nextAttemptAt: undefined });
      return null;
    }
    const attempt = job.attempts + 1;
    const sender = job.sender ?? configuredSender;
    const reportUrl = job.reportUrl ?? new URL(`/fund/${report.fundId}/reports/${report.month}`, origin).href;
    await ctx.db.patch("fundReportEmails", id, { status: "sending", attempts: attempt, destination: email, sender, reportUrl,
      firstAttemptAt: job.firstAttemptAt ?? now, nextAttemptAt: now + 15 * minute });
    const { fundId, month, duePence, receivedPence, payoutPence, closingPence, reservedPence, bankCheckDay } = report;
    return { email, fundId, attempt, sender, reportUrl, month, duePence, receivedPence, payoutPence, closingPence, reservedPence, bankCheckDay };
  },
});

export const finish = internalMutation({
  args: { ...emailRef, attempt: v.number(), providerId: v.optional(v.string()), retryable: v.boolean(), needsReview: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, { id, attempt, providerId, retryable, needsReview }) => {
    const job = await ctx.db.get("fundReportEmails", id);
    if (job?.status !== "sending" || job.attempts !== attempt) return null;
    if (providerId) await ctx.db.patch("fundReportEmails", id, { status: "sent", providerId, nextAttemptAt: undefined });
    else if (!needsReview && retryable && attempt < attemptLimit) await ctx.db.patch("fundReportEmails", id, { status: "pending", nextAttemptAt: Date.now() + 2 ** attempt * minute });
    else await ctx.db.patch("fundReportEmails", id, { status: needsReview || retryable ? "reviewNeeded" : "failed", nextAttemptAt: undefined });
    return null;
  },
});

export const recordProviderEvent = internalMutation({
  args: { providerId: v.string(), jobTag: v.optional(v.string()), status: providerDelivery, at: v.number() }, returns: v.boolean(),
  handler: async (ctx, { providerId, jobTag, status, at }) => {
    const id = jobTag ? ctx.db.normalizeId("fundReportEmails", jobTag) : null;
    const job = id ? await ctx.db.get("fundReportEmails", id) : await ctx.db.query("fundReportEmails").withIndex("by_provider", (q) => q.eq("providerId", providerId)).unique();
    if (!job || job.firstAttemptAt === undefined || (job.providerId && job.providerId !== providerId)) return false;
    if ((job.providerEventAt ?? 0) > at) return true;
    if (job.providerEventAt === at && job.status === "delayed" && status === "sent") return true;
    const terminal = ["delivered", "bounced", "failed", "suppressed"].includes(job.status);
    if (terminal && (status === "sent" || status === "delayed" || job.providerEventAt === at)) return true;
    await ctx.db.patch("fundReportEmails", job._id, { providerId, status, providerEventAt: at, nextAttemptAt: undefined });
    return true;
  },
});

export const retry = mutation({
  args: { fundId: v.id("funds"), ...emailRef }, returns: v.null(),
  handler: async (ctx, { fundId, id }) => {
    const actor = await requireFundTreasurer(ctx, fundId);
    const job = await ctx.db.get("fundReportEmails", id);
    const now = Date.now();
    if (job?.fundId !== fundId || !canRetry(job, now)) {
      throw new ConvexError("This delivery cannot be retried safely with its original send key.");
    }
    await ctx.db.patch("fundReportEmails", id, { status: "pending", nextAttemptAt: now });
    await audit(ctx, fundId, actor.userId, "monthlyEmailRetry", id);
    return null;
  },
});

export const read = query({
  args: { fundId: v.id("funds"), month: v.string() },
  returns: v.union(v.null(), v.object({ id: v.id("fundMonthlyReports"), ...reportFields })),
  handler: async (ctx, { fundId, month }) => {
    if (!await getCurrentFundMember(ctx, fundId)) return null;
    const report = await ctx.db.query("fundMonthlyReports").withIndex("by_fund_and_month", (q) =>
      q.eq("fundId", fundId).eq("month", month)).unique();
    return report && { id: report._id, month, duePence: report.duePence, receivedPence: report.receivedPence,
      payoutPence: report.payoutPence, closingPence: report.closingPence, reservedPence: report.reservedPence, bankCheckDay: report.bankCheckDay };
  },
});
