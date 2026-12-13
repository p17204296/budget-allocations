import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { inviteDelivery, inviteLookupValidator, inviteSourceArgs, paginated } from "./fundValidators";
import { getFundAdministrator, getRegularUser, requireFundAdministrator } from "./lib/fundAccess";
import { checkInviteAccess, inviteAccess, inviteLookup, inviteVerification, isInviteOpen } from "./lib/fundInviteAccess";
import { inviteCodeDigest, normalizeEmail } from "./lib/fundInviteSecrets";
import { mailRecipientAllowed } from "./lib/fundMailRouting";

const minute = 60_000;
const invitationLifetime = 7 * 24 * 60 * minute;
const codeLifetime = 10 * minute;
const verificationLifetime = 30 * minute;
const rateWindow = 60 * minute;
const maxCodeRequests = 5;
const maxCodeAttempts = 5;
const emptyPage = { page: [], isDone: true, continueCursor: "" };

export async function recordCodeRequest(ctx: MutationCtx, email: string, now: number, userId?: Id<"users">) {
  const limits = ctx.db.query("fundInviteCodeLimits");
  const limit = userId
    ? await limits.withIndex("by_user", (q) => q.eq("userId", userId)).unique()
    : await limits.withIndex("by_email_and_user", (q) => q.eq("email", email).eq("userId", undefined)).unique();
  const inWindow = limit && now - limit.windowStartedAt < rateWindow;
  if (limit && (now - limit.lastRequestAt < minute || (inWindow && limit.requests >= maxCodeRequests))) return false;
  const next = {
    lastRequestAt: now, windowStartedAt: inWindow ? limit.windowStartedAt : now, requests: inWindow ? limit.requests + 1 : 1,
  };
  if (limit) await ctx.db.patch("fundInviteCodeLimits", limit._id, next);
  else await ctx.db.insert("fundInviteCodeLimits", { email, userId, ...next });
  return true;
}

function dashboardChallenge(ctx: QueryCtx, inviteId: Id<"fundInvites">, userId: Id<"users">) {
  return ctx.db.query("fundInviteDashboardChallenges").withIndex("by_invite_and_user", (q) =>
    q.eq("inviteId", inviteId).eq("userId", userId)).unique();
}

function activeCode(challenge: Doc<"fundInvites">["challenge"], userId: Id<"users">, now: number) {
  return challenge?.userId === userId && challenge.expiresAt > now && challenge.attempts < maxCodeAttempts ? challenge : undefined;
}

export const status = query({
  args: inviteSourceArgs,
  returns: v.union(
    v.object({ kind: v.literal("unavailable") }),
    v.object({ kind: v.literal("wrongAccount") }),
    v.object({ kind: v.literal("member"), fundId: v.id("funds") }),
    v.object({ kind: v.literal("eligible"), hasCode: v.boolean() }),
    v.object({ kind: v.literal("verified"), fundName: v.string() }),
  ),
  handler: async (ctx, source) => {
    const lookup = inviteLookup(source);
    if (!lookup) return { kind: "unavailable" } as const;
    const now = Date.now();
    const access = await inviteAccess(ctx, lookup, now);
    if (access.kind !== "eligible") return access;
    const { invite, fund, userId } = access;
    if (inviteVerification(invite, userId, now)) return { kind: "verified", fundName: fund.name } as const;
    const dashboard = await dashboardChallenge(ctx, invite._id, userId);
    const saved = activeCode(invite.challenge, userId, now);
    return {
      kind: "eligible",
      hasCode: Boolean((saved && (saved.salt || source.token)) || (dashboard && activeCode(dashboard, userId, now))),
    } as const;
  },
});

export const pending = query({
  args: { paginationOpts: paginationOptsValidator, refreshKey: v.optional(v.number()) },
  returns: paginated(v.object({ id: v.id("fundInvites"), expiresAt: v.number() })),
  handler: async (ctx, { paginationOpts }) => {
    const user = await getRegularUser(ctx);
    if (!user?.email) return emptyPage;
    const email = normalizeEmail(user.email);
    const now = Date.now();
    const result = await ctx.db.query("fundInvites").withIndex("by_recipient_and_response", (q) =>
      q.eq("email", email).eq("delivery", "sent").eq("revokedAt", undefined).eq("consumedAt", undefined).eq("declinedAt", undefined))
      .order("desc").paginate({ ...paginationOpts, maximumRowsRead: 16 });
    const page = await Promise.all(result.page.map(async (invite) =>
      (await checkInviteAccess(ctx, invite, user, now)).kind === "eligible" ? { id: invite._id, expiresAt: invite.expiresAt } : null));
    return { ...result, isDone: result.isDone || result.page.some((invite) => invite.expiresAt <= now), page: page.filter((invite) => invite !== null) };
  },
});

export const decline = mutation({
  args: inviteSourceArgs,
  returns: v.union(v.literal("declined"), v.literal("verifyAgain"), v.literal("unavailable")),
  handler: async (ctx, source) => {
    const lookup = inviteLookup(source);
    if (!lookup) return "unavailable";
    const now = Date.now();
    const access = await inviteAccess(ctx, lookup, now);
    if (access.kind !== "eligible") return "unavailable";
    if (!inviteVerification(access.invite, access.userId, now)) return "verifyAgain";
    await ctx.db.patch("fundInvites", access.invite._id, { declinedAt: now, challenge: undefined, verification: undefined });
    return "declined";
  },
});

export const list = query({
  args: { fundId: v.id("funds"), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({
    id: v.id("fundInvites"), email: v.string(), expiresAt: v.number(), delivery: inviteDelivery,
    revoked: v.boolean(), used: v.boolean(), declined: v.boolean(),
  })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    if (!await getFundAdministrator(ctx, fundId)) return { page: [], isDone: true, continueCursor: "" };
    const result = await ctx.db.query("fundInvites").withIndex("by_fund", (q) => q.eq("fundId", fundId))
      .order("desc").paginate(paginationOpts);
    return {
      ...result,
      page: result.page.map((invite) => ({
        id: invite._id, email: invite.email, expiresAt: invite.expiresAt, delivery: invite.delivery,
        revoked: invite.revokedAt !== undefined, used: invite.consumedAt !== undefined,
        declined: invite.declinedAt !== undefined,
      })),
    };
  },
});

export const createForDelivery = internalMutation({
  args: {
    fundId: v.id("funds"), tokenDigest: v.string(),
    recipient: v.union(v.object({ email: v.string() }), v.object({ replace: v.id("fundInvites") })),
  },
  returns: v.id("fundInvites"),
  handler: async (ctx, { fundId, tokenDigest, recipient }) => {
    const admin = await requireFundAdministrator(ctx, fundId);
    const now = Date.now();
    const replaced = "replace" in recipient ? await ctx.db.get("fundInvites", recipient.replace) : null;
    if ("replace" in recipient && (!replaced || replaced.fundId !== fundId ||
      replaced.revokedAt !== undefined || replaced.consumedAt !== undefined || replaced.declinedAt !== undefined)) {
      throw new ConvexError("This invitation cannot be replaced.");
    }
    const email = "email" in recipient ? normalizeEmail(recipient.email) : replaced?.email;
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ConvexError("Enter a valid email address.");
    }
    if (!mailRecipientAllowed(email)) throw new ConvexError("This deployment can only send fund email to approved test addresses.");
    const latest = await ctx.db.query("fundInvites").withIndex("by_fund_and_email", (q) => q.eq("fundId", fundId).eq("email", email))
      .order("desc").first();
    if (latest && isInviteOpen(latest, now) && latest._id !== replaced?._id) {
      throw new ConvexError("An open invitation already exists. Replace it from the invitation list.");
    }
    if (replaced) await ctx.db.patch("fundInvites", replaced._id, {
      revokedAt: now, revokedBy: admin.userId, challenge: undefined, verification: undefined,
    });
    return await ctx.db.insert("fundInvites", {
      fundId, email, tokenDigest, createdBy: admin.userId, expiresAt: now + invitationLifetime,
      replaces: replaced?._id, delivery: "sending",
    });
  },
});

export const deliveryDetails = internalQuery({
  args: { id: v.id("fundInvites") },
  returns: v.union(v.null(), v.object({ email: v.string(), fundName: v.string() })),
  handler: async (ctx, { id }) => {
    const invite = await ctx.db.get("fundInvites", id);
    if (!invite || invite.delivery !== "sending" || !isInviteOpen(invite, Date.now())) return null;
    const admin = await getFundAdministrator(ctx, invite.fundId);
    const fund = await ctx.db.get("funds", invite.fundId);
    return admin?.userId === invite.createdBy && fund ? { email: invite.email, fundName: fund.name } : null;
  },
});

export const finishDelivery = internalMutation({
  args: { id: v.id("fundInvites"), sent: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { id, sent }) => {
    const invite = await ctx.db.get("fundInvites", id);
    if (invite?.delivery === "sending") await ctx.db.patch("fundInvites", id, { delivery: sent ? "sent" : "failed" });
    return null;
  },
});

export const revoke = mutation({
  args: { fundId: v.id("funds"), id: v.id("fundInvites") },
  returns: v.null(),
  handler: async (ctx, { fundId, id }) => {
    const admin = await requireFundAdministrator(ctx, fundId);
    const invite = await ctx.db.get("fundInvites", id);
    if (!invite || invite.fundId !== fundId || invite.consumedAt !== undefined || invite.declinedAt !== undefined) throw new ConvexError("Invitation unavailable.");
    if (invite.revokedAt === undefined) await ctx.db.patch("fundInvites", id, {
      revokedAt: Date.now(), revokedBy: admin.userId, challenge: undefined, verification: undefined,
    });
    return null;
  },
});

export const prepareCode = internalMutation({
  args: { lookup: inviteLookupValidator, codeDigest: v.string(), salt: v.string() },
  returns: v.union(v.literal("unavailable"), v.literal("limited"), v.literal("ready")),
  handler: async (ctx, { lookup, codeDigest, salt }) => {
    const now = Date.now();
    const access = await inviteAccess(ctx, lookup, now);
    if (access.kind !== "eligible" || (access.invite.verification && access.invite.verification.expiresAt > now)) return "unavailable";
    const { invite, userId } = access;
    // A dashboard email match doesn't prove mailbox ownership. Keep its challenge and quota account-scoped.
    if (!mailRecipientAllowed(invite.email)) return "unavailable";
    const fromDashboard = "invitationId" in lookup;
    if (!await recordCodeRequest(ctx, invite.email, now, fromDashboard ? userId : undefined)) return "limited";
    const challenge = { userId, digest: codeDigest, salt, expiresAt: Math.min(invite.expiresAt, now + codeLifetime), attempts: 0 };
    if (fromDashboard) {
      const current = await dashboardChallenge(ctx, invite._id, userId);
      if (current) await ctx.db.patch("fundInviteDashboardChallenges", current._id, challenge);
      else await ctx.db.insert("fundInviteDashboardChallenges", { inviteId: invite._id, ...challenge });
    } else await ctx.db.patch("fundInvites", invite._id, { challenge, verification: undefined });
    return "ready";
  },
});

export const codeRecipient = internalQuery({
  args: { lookup: inviteLookupValidator, codeDigest: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { lookup, codeDigest }) => {
    const now = Date.now();
    const access = await inviteAccess(ctx, lookup, now);
    if (access.kind !== "eligible") return null;
    const { invite, userId } = access;
    const challenge = "invitationId" in lookup ? await dashboardChallenge(ctx, invite._id, userId) : invite.challenge;
    return challenge?.userId === userId && challenge.digest === codeDigest && challenge.expiresAt > now ? invite.email : null;
  },
});

export const verifyCode = mutation({
  args: { ...inviteSourceArgs, code: v.string() },
  returns: v.union(v.literal("verified"), v.literal("invalidCode"), v.literal("unavailable")),
  handler: async (ctx, { code, ...source }) => {
    const lookup = inviteLookup(source);
    if (!lookup) return "unavailable";
    const now = Date.now();
    const access = await inviteAccess(ctx, lookup, now);
    if (access.kind !== "eligible") return "unavailable";
    const { invite, userId } = access;
    if (invite.verification && invite.verification.expiresAt > now) return "invalidCode";
    const dashboard = await dashboardChallenge(ctx, invite._id, userId);
    const dashboardCode = dashboard && activeCode(dashboard, userId, now) ? dashboard : undefined;
    const emailCode = activeCode(invite.challenge, userId, now);
    const usesDashboard = "invitationId" in lookup ? Boolean(dashboardCode) : !emailCode;
    const challenge = usesDashboard ? dashboardCode : emailCode;
    if (!challenge) return "invalidCode";
    const salt = challenge.salt ?? source.token;
    if (!salt) return "invalidCode";
    if (!/^\d{8}$/.test(code) || inviteCodeDigest(salt, code) !== challenge.digest) {
      const attempts = challenge.attempts + 1;
      if (usesDashboard && dashboardCode) await ctx.db.patch("fundInviteDashboardChallenges", dashboardCode._id, { attempts });
      else if (emailCode) await ctx.db.patch("fundInvites", invite._id, { challenge: { ...emailCode, attempts } });
      return "invalidCode";
    }
    await ctx.db.patch("fundInvites", invite._id, {
      challenge: undefined, verification: { userId, expiresAt: Math.min(invite.expiresAt, now + verificationLifetime) },
    });
    if (dashboard) await ctx.db.delete("fundInviteDashboardChallenges", dashboard._id);
    return "verified";
  },
});
