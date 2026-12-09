import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { providerDelivery } from "./agreementValidators";
import { agreementAttemptLimit, agreementDeliveryAddress, agreementMailReady, agreementRetryWindowMs } from "./lib/agreementDelivery";

const minute = 60_000;
const leaseMs = 15 * minute;

export const dispatch = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (!agreementMailReady()) return null;
    const now = Date.now();
    const due = await Promise.all((["pending", "sending"] as const).map((status) =>
      ctx.db.query("fundAgreementEmails").withIndex("by_status_and_due",
        (q) => q.eq("status", status).lte("nextAttemptAt", now)).take(8),
    ));
    for (const job of due.flat()) {
      await ctx.scheduler.runAfter(0, internal.fundAgreementDelivery.processJob, { id: job._id });
    }
    return null;
  },
});

export const claim = internalMutation({
  args: { id: v.id("fundAgreementEmails") },
  returns: v.union(v.null(), v.object({ attempt: v.number(), acceptanceId: v.id("constitutionAcceptances") })),
  handler: async (ctx, { id }) => {
    const job = await ctx.db.get("fundAgreementEmails", id);
    const now = Date.now();
    if (!job || (job.status !== "pending" && job.status !== "sending") || (job.nextAttemptAt ?? 0) > now) return null;
    if ((job.attempts ?? 0) >= agreementAttemptLimit || (job.firstSubmissionAt !== undefined && now - job.firstSubmissionAt >= agreementRetryWindowMs)) {
      const status = job.firstSubmissionAt === undefined ? "failed" : "reviewNeeded";
      await ctx.db.patch("fundAgreementEmails", id, { status, nextAttemptAt: undefined });
      return null;
    }
    const acceptance = await ctx.db.get("constitutionAcceptances", job.acceptanceId);
    if (acceptance?.fundId !== job.fundId || !await agreementDeliveryAddress(ctx, acceptance)) {
      await ctx.db.patch("fundAgreementEmails", id, { status: "suppressed", nextAttemptAt: undefined });
      return null;
    }
    const attempt = (job.attempts ?? 0) + 1;
    await ctx.db.patch("fundAgreementEmails", id, { status: "sending", attempts: attempt, nextAttemptAt: now + leaseMs });
    return { attempt, acceptanceId: job.acceptanceId };
  },
});

export const beginSubmission = internalMutation({
  args: { id: v.id("fundAgreementEmails"), attempt: v.number(), configuredSender: v.string() },
  returns: v.union(v.null(), v.object({ email: v.string(), sender: v.string() })),
  handler: async (ctx, { id, attempt, configuredSender }) => {
    const job = await ctx.db.get("fundAgreementEmails", id);
    const now = Date.now();
    if (job?.status !== "sending" || job.attempts !== attempt || (job.nextAttemptAt ?? 0) <= now) return null;
    if (job.firstSubmissionAt !== undefined && now - job.firstSubmissionAt >= agreementRetryWindowMs) {
      await ctx.db.patch("fundAgreementEmails", id, { status: "reviewNeeded", nextAttemptAt: undefined });
      return null;
    }
    const acceptance = await ctx.db.get("constitutionAcceptances", job.acceptanceId);
    const email = acceptance?.fundId === job.fundId ? await agreementDeliveryAddress(ctx, acceptance) : null;
    const previousDestination = job.destination ?? (job.firstSubmissionAt !== undefined ? acceptance?.verifiedEmail : undefined);
    if (!email || (previousDestination && previousDestination !== email)) {
      await ctx.db.patch("fundAgreementEmails", id, { status: "suppressed", nextAttemptAt: undefined });
      return null;
    }
    const sender = job.sender ?? configuredSender;
    await ctx.db.patch("fundAgreementEmails", id, { firstSubmissionAt: job.firstSubmissionAt ?? now, sender, destination: email });
    return { email, sender };
  },
});

export const finish = internalMutation({
  args: { id: v.id("fundAgreementEmails"), attempt: v.number(), result: v.union(
    v.object({ kind: v.literal("sent"), providerId: v.string() }),
    v.object({ kind: v.literal("retryable") }),
    v.object({ kind: v.literal("failed") }),
    v.object({ kind: v.literal("reviewNeeded") }),
  ) },
  returns: v.null(),
  handler: async (ctx, { id, attempt, result }) => {
    const job = await ctx.db.get("fundAgreementEmails", id);
    if (job?.status !== "sending" || job.attempts !== attempt) return null;
    if (result.kind === "sent") {
      await ctx.db.patch("fundAgreementEmails", id, { status: "sent", providerId: result.providerId, nextAttemptAt: undefined });
      return null;
    }
    const now = Date.now();
    const next = now + Math.min(60, 2 ** Math.min(attempt, 6)) * minute;
    const safeToRetry = job.firstSubmissionAt === undefined || next - job.firstSubmissionAt < agreementRetryWindowMs;
    if (result.kind === "retryable" && attempt < agreementAttemptLimit && safeToRetry) {
      await ctx.db.patch("fundAgreementEmails", id, { status: "pending", nextAttemptAt: next });
    } else {
      await ctx.db.patch("fundAgreementEmails", id, {
        status: result.kind === "reviewNeeded" || !safeToRetry ? "reviewNeeded" : "failed", nextAttemptAt: undefined,
      });
    }
    return null;
  },
});

export const recordProviderEvent = internalMutation({
  args: { providerId: v.string(), jobTag: v.optional(v.string()), at: v.number(), status: providerDelivery },
  returns: v.boolean(),
  handler: async (ctx, { providerId, jobTag, at, status }) => {
    const taggedId = jobTag && ctx.db.normalizeId("fundAgreementEmails", jobTag);
    const tagged = taggedId && await ctx.db.get("fundAgreementEmails", taggedId);
    const job = tagged || await ctx.db.query("fundAgreementEmails")
      .withIndex("by_provider", (q) => q.eq("providerId", providerId)).unique();
    if (!job || job.firstSubmissionAt === undefined || (job.providerId && job.providerId !== providerId)) return false;
    if (job.providerId === providerId && job.providerEventAt === at && job.status === status) return true;
    if ((job.providerEventAt ?? -1) > at) return true;
    const currentFinal = job.providerId && (job.status === "delivered" || job.status === "failed" || job.status === "bounced" || job.status === "suppressed");
    if (currentFinal && (status === "sent" || status === "delayed" || (job.providerEventAt === at && status !== job.status))) return true;
    if (job.providerEventAt === at && job.status === "delayed" && status === "sent") return true;
    await ctx.db.patch("fundAgreementEmails", job._id, { providerId, providerEventAt: at, status, nextAttemptAt: undefined });
    return true;
  },
});
