import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { agreementRecipient, agreementSummary } from "./agreementValidators";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { constitutionDocument } from "./constitutionValidators";
import { paginated } from "./fundValidators";
import { agreementDeliveryAction, agreementDeliveryAddress, latestAgreementEmail } from "./lib/agreementDelivery";
import { getActiveFundMembership, getRegularUserId } from "./lib/fundAccess";
import { inviteCodeDigest, normalizeEmail } from "./lib/fundInviteSecrets";
import { mailRecipientAllowed } from "./lib/fundMailRouting";
import { constitutionDocumentFrom } from "./lib/publishConstitution";
import { recordCodeRequest } from "./fundInvitations";

const emptyPage = { page: [], isDone: true, continueCursor: "" };
const agreementRef = { fundId: v.id("funds"), acceptanceId: v.id("constitutionAcceptances") };

async function canPreviewAgreement(ctx: QueryCtx, acceptance: Doc<"constitutionAcceptances">, membership: Doc<"fundMemberships">) {
  if (membership.fundId !== acceptance.fundId || membership.status !== "active") return false;
  if (membership.userId === acceptance.userId) return true;
  if (!membership.roles.includes("administrator")) return false;
  const grant = await ctx.db.query("fundAgreementGrants").withIndex("by_acceptance_and_admin",
    (q) => q.eq("acceptanceId", acceptance._id).eq("administratorId", membership.userId)).unique();
  return grant?.fundId === acceptance.fundId && !grant.revoked;
}

export const list = query({
  args: { fundId: v.id("funds"), view: v.union(v.literal("mine"), v.literal("admin")), paginationOpts: paginationOptsValidator },
  returns: paginated(agreementSummary),
  handler: async (ctx, { fundId, view, paginationOpts }) => {
    const userId = await getRegularUserId(ctx);
    const member = userId && await getActiveFundMembership(ctx, userId, fundId);
    if (!member || !await ctx.db.get("funds", fundId) || (view === "admin" && !member.roles.includes("administrator"))) return emptyPage;
    const acceptances = ctx.db.query("constitutionAcceptances");
    const results = await (view === "admin"
      ? acceptances.withIndex("by_fund", (q) => q.eq("fundId", fundId))
      : acceptances.withIndex("by_fund_and_user", (q) => q.eq("fundId", fundId).eq("userId", member.userId)))
      .order("desc").paginate(paginationOpts);
    const now = Date.now();
    const page = await Promise.all(results.page.map(async (item) => {
      const job = await latestAgreementEmail(ctx, item._id);
      return {
        id: item._id,
        fullName: item.fullName,
        version: item.version,
        acceptedAt: item.acceptedAt,
        canPreview: await canPreviewAgreement(ctx, item, member),
        canVerifyDelivery: member.userId === item.userId && job?.status === "suppressed" && !await agreementDeliveryAddress(ctx, item),
        delivery: job ? { id: job._id, status: job.status, action: agreementDeliveryAction(job, now) } : null,
      };
    }));
    return { ...results, page };
  },
});

export const requeue = mutation({
  args: { fundId: v.id("funds"), acceptanceId: v.id("constitutionAcceptances"), previousJobId: v.id("fundAgreementEmails"),
    action: v.union(v.literal("retry"), v.literal("resend")) },
  returns: v.id("fundAgreementEmails"),
  handler: async (ctx, { fundId, acceptanceId, previousJobId, action }) => {
    const userId = await getRegularUserId(ctx);
    const membership = userId && await getActiveFundMembership(ctx, userId, fundId);
    const acceptance = await ctx.db.get("constitutionAcceptances", acceptanceId);
    if (!membership || acceptance?.fundId !== fundId ||
      (acceptance.userId !== membership.userId && !membership.roles.includes("administrator"))) {
      throw new ConvexError("Agreement unavailable.");
    }
    if (!await agreementDeliveryAddress(ctx, acceptance)) {
      throw new ConvexError("The member’s verified address is unavailable for email delivery.");
    }
    const previous = await ctx.db.get("fundAgreementEmails", previousJobId);
    const latest = await latestAgreementEmail(ctx, acceptanceId);
    if (!latest || previous?.acceptanceId !== acceptanceId || previous.fundId !== fundId) throw new ConvexError("Email unavailable.");
    if (latest._id !== previousJobId || latest.status === "pending" || latest.status === "sending") return latest._id;
    const now = Date.now();
    if (agreementDeliveryAction(latest, now) !== action) throw new ConvexError("The email status has changed. Check it before trying again.");
    if (action === "retry") {
      await ctx.db.patch("fundAgreementEmails", latest._id, { status: "pending", nextAttemptAt: now });
      return latest._id;
    }
    return ctx.db.insert("fundAgreementEmails", {
      fundId, acceptanceId, status: "pending", createdAt: now, nextAttemptAt: now,
      requestedBy: membership.userId, replaces: latest._id,
    });
  },
});

async function deliveryVerification(ctx: QueryCtx, fundId: Id<"funds">, acceptanceId: Id<"constitutionAcceptances">) {
  const userId = await getRegularUserId(ctx);
  if (!userId) return null;
  const [user, acceptance, member, job] = await Promise.all([
    ctx.db.get("users", userId), ctx.db.get("constitutionAcceptances", acceptanceId), getActiveFundMembership(ctx, userId, fundId),
    latestAgreementEmail(ctx, acceptanceId),
  ]);
  if (!user?.email || acceptance?.fundId !== fundId || acceptance.userId !== userId ||
      member?._id !== acceptance.membershipId || job?.status !== "suppressed" || !mailRecipientAllowed(user.email)) return null;
  return { acceptance, userId, email: normalizeEmail(user.email), job };
}

export const prepareDeliveryCode = internalMutation({
  args: { ...agreementRef, salt: v.string(), digest: v.string() }, returns: v.string(),
  handler: async (ctx, { fundId, acceptanceId, salt, digest }) => {
    const target = await deliveryVerification(ctx, fundId, acceptanceId);
    if (!target) throw new ConvexError("Agreement email verification is unavailable.");
    const now = Date.now();
    if (!await recordCodeRequest(ctx, target.email, now)) throw new ConvexError("Wait before requesting another code.");
    await ctx.db.patch("constitutionAcceptances", acceptanceId, {
      deliveryChallenge: { email: target.email, salt, digest, expiresAt: now + 600_000, attempts: 0 },
    });
    return target.email;
  },
});

export const verifyDeliveryCode = mutation({
  args: { ...agreementRef, code: v.string() }, returns: v.boolean(),
  handler: async (ctx, { fundId, acceptanceId, code }) => {
    const target = await deliveryVerification(ctx, fundId, acceptanceId);
    const challenge = target?.acceptance.deliveryChallenge;
    const now = Date.now();
    if (!target || !challenge || challenge.email !== target.email || challenge.expiresAt <= now || challenge.attempts >= 5) return false;
    if (!/^\d{8}$/.test(code) || inviteCodeDigest(challenge.salt, code) !== challenge.digest) {
      await ctx.db.patch("constitutionAcceptances", acceptanceId, { deliveryChallenge: { ...challenge, attempts: challenge.attempts + 1 } });
      return false;
    }
    // The signed PDF keeps the email, if any, recorded at acceptance time.
    await ctx.db.patch("constitutionAcceptances", acceptanceId, { deliveryEmail: target.email, deliveryChallenge: undefined });
    await ctx.db.insert("fundAgreementEmails", {
      fundId, acceptanceId, createdAt: now, nextAttemptAt: now, status: "pending", requestedBy: target.userId, replaces: target.job._id,
    });
    return true;
  },
});

export const checkPreviewAccess = internalQuery({
  args: { fundId: v.id("funds"), acceptanceId: v.id("constitutionAcceptances") },
  returns: v.boolean(),
  handler: async (ctx, { fundId, acceptanceId }) => {
    const userId = await getRegularUserId(ctx);
    const membership = userId && await getActiveFundMembership(ctx, userId, fundId);
    const acceptance = await ctx.db.get("constitutionAcceptances", acceptanceId);
    return Boolean(membership && acceptance?.fundId === fundId && await ctx.db.get("funds", fundId) &&
      await canPreviewAgreement(ctx, acceptance, membership));
  },
});

export const pdfSource = internalQuery({
  args: { acceptanceId: v.id("constitutionAcceptances") },
  returns: v.union(v.null(), v.object({
    storageId: v.union(v.null(), v.id("_storage")),
    renderer: v.union(v.null(), v.number()),
    document: constitutionDocument,
    recipient: agreementRecipient,
  })),
  handler: async (ctx, { acceptanceId }) => {
    const acceptance = await ctx.db.get("constitutionAcceptances", acceptanceId);
    if (!acceptance) return null;
    const version = await ctx.db.get("constitutionVersions", acceptance.versionId);
    if (version?.fundId !== acceptance.fundId || version.version !== acceptance.version || version.documentHash !== acceptance.documentHash) return null;
    const file = await ctx.db.query("fundAgreementFiles")
      .withIndex("by_acceptance", (q) => q.eq("acceptanceId", acceptanceId)).unique();
    if (file && file.fundId !== acceptance.fundId) return null;
    return {
      storageId: file?.storageId ?? null,
      renderer: file?.renderer ?? null,
      document: constitutionDocumentFrom(version),
      recipient: { acceptedAt: acceptance.acceptedAt, fullName: acceptance.fullName, verifiedEmail: acceptance.verifiedEmail },
    };
  },
});

export const attachPdf = internalMutation({
  args: { acceptanceId: v.id("constitutionAcceptances"), storageId: v.id("_storage"), renderer: v.number() },
  returns: v.id("_storage"),
  handler: async (ctx, { acceptanceId, storageId, renderer }) => {
    const acceptance = await ctx.db.get("constitutionAcceptances", acceptanceId);
    if (!acceptance) throw new ConvexError("Agreement unavailable.");
    const existing = await ctx.db.query("fundAgreementFiles")
      .withIndex("by_acceptance", (q) => q.eq("acceptanceId", acceptanceId)).unique();
    if (existing && (existing.renderer ?? 0) >= renderer) return existing.storageId;
    if (existing) {
      await ctx.db.patch("fundAgreementFiles", existing._id, { storageId, renderer });
      await ctx.storage.delete(existing.storageId);
      return storageId;
    }
    await ctx.db.insert("fundAgreementFiles", { acceptanceId, fundId: acceptance.fundId, storageId, renderer });
    return storageId;
  },
});

export const setPreviewGrant = internalMutation({
  args: { fundId: v.id("funds"), acceptanceId: v.id("constitutionAcceptances"), administratorId: v.id("users"),
    allowed: v.boolean(), approvalReference: v.string() },
  returns: v.null(),
  handler: async (ctx, { fundId, acceptanceId, administratorId, allowed, approvalReference }) => {
    const item = await ctx.db.get("constitutionAcceptances", acceptanceId);
    const administrator = await getActiveFundMembership(ctx, administratorId, fundId);
    const reference = approvalReference.trim();
    if (item?.fundId !== fundId || !await ctx.db.get("funds", fundId) ||
      (allowed && !administrator?.roles.includes("administrator")) || reference.length < 3 || reference.length > 300) {
      throw new ConvexError("Enter a valid scoped administrator and approval reference.");
    }
    const existing = await ctx.db.query("fundAgreementGrants").withIndex("by_acceptance_and_admin",
      (q) => q.eq("acceptanceId", acceptanceId).eq("administratorId", administratorId)).unique();
    const change = { revoked: !allowed, approvalReference: reference, updatedAt: Date.now() };
    if (existing) await ctx.db.patch("fundAgreementGrants", existing._id, change);
    else if (allowed) await ctx.db.insert("fundAgreementGrants", { acceptanceId, administratorId, fundId, ...change });
    return null;
  },
});
