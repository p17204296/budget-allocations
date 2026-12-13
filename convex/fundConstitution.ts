import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { constitutionDocument, constitutionSource, type ConstitutionSource } from "./constitutionValidators";
import { inviteSourceArgs, paginated } from "./fundValidators";
import { getActiveFundMembership, getFundMembership, getRegularUser } from "./lib/fundAccess";
import { normalizeDisplayName } from "./lib/displayName";
import { checkInviteAccess, findInvite, inviteLookup, inviteVerification } from "./lib/fundInviteAccess";
import { normalizeEmail } from "./lib/fundInviteSecrets";
import { constitutionDocumentFrom, currentConstitution, nextConstitution, publishConstitution } from "./lib/publishConstitution";
import { writeWorkspaceSetting } from "./lib/workspaceSettings";
import { constitutionConsent, latestAcceptance } from "./lib/constitutionConsent";
import { audit } from "./lib/fundLedger";
import { getCurrentFundMember } from "./lib/fundAccess";

async function constitutionAccess(ctx: QueryCtx, source: ConstitutionSource, now: number) {
  const user = await getRegularUser(ctx);
  if (!user) return null;
  if (source.kind === "member") {
    const member = await getActiveFundMembership(ctx, user._id, source.fundId);
    if (!member || !await ctx.db.get("funds", source.fundId)) return null;
    return { fundId: source.fundId, verificationEndsAt: null };
  }
  if (source.kind === "reactivation") {
    const member = await getFundMembership(ctx, user._id, source.fundId);
    const proposal = member?.reactivation;
    return member && member.status !== "active" && proposal && proposal.expiresAt > now
      ? { fundId: source.fundId, verificationEndsAt: proposal.expiresAt } : null;
  }
  const lookup = inviteLookup(source);
  if (!lookup) return null;
  const access = await checkInviteAccess(ctx, await findInvite(ctx, lookup), user, now);
  if (access.kind !== "eligible") return null;
  const verification = inviteVerification(access.invite, user._id, now);
  return verification ? { fundId: access.invite.fundId, verificationEndsAt: verification.expiresAt } : null;
}

export const publish = internalMutation({
  args: {
    fundId: v.id("funds"), publishedBy: v.id("users"), summary: v.string(), text: v.string(),
    effectiveAt: v.number(), approvalReference: v.string(),
  },
  returns: v.id("constitutionVersions"),
  handler: publishConstitution,
});

export const current = query({
  // The refresh key renews the subscription when an effective date or verification deadline elapses.
  args: { source: constitutionSource, refreshKey: v.optional(v.number()) },
  returns: v.union(v.null(), v.object({
    document: v.union(v.null(), constitutionDocument),
    refreshAfterMs: v.union(v.null(), v.number()),
  })),
  handler: async (ctx, { source }) => {
    const now = Date.now();
    const access = await constitutionAccess(ctx, source, now);
    if (!access) return null;
    const { fundId, verificationEndsAt } = access;
    const [current, upcoming] = await Promise.all([
      currentConstitution(ctx, fundId, now),
      nextConstitution(ctx, fundId, now),
    ]);
    const refreshAt = Math.min(upcoming?.effectiveAt ?? Infinity, verificationEndsAt ?? Infinity);
    return {
      document: current ? constitutionDocumentFrom(current) : null,
      refreshAfterMs: Number.isFinite(refreshAt) ? refreshAt - now : null,
    };
  },
});

export const pdfSource = internalQuery({
  args: { source: constitutionSource, versionId: v.id("constitutionVersions") },
  returns: v.union(v.null(), constitutionDocument),
  handler: async (ctx, { source, versionId }) => {
    const now = Date.now();
    const access = await constitutionAccess(ctx, source, now);
    if (!access) return null;
    if (source.kind === "member") {
      const version = await ctx.db.get("constitutionVersions", versionId);
      return version?.fundId === access.fundId && version.effectiveAt <= now ? constitutionDocumentFrom(version) : null;
    }
    const version = await currentConstitution(ctx, access.fundId, now);
    return version?._id === versionId ? constitutionDocumentFrom(version) : null;
  },
});

const versionItem = v.object({
  id: v.id("constitutionVersions"), version: v.number(), effectiveAt: v.number(), changes: v.union(v.null(), v.string()),
});

export const history = query({
  args: { fundId: v.id("funds"), paginationOpts: paginationOptsValidator, activeId: v.optional(v.id("constitutionVersions")) },
  returns: paginated(versionItem),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const now = Date.now();
    if (!await constitutionAccess(ctx, { kind: "member", fundId }, now)) return { page: [], isDone: true, continueCursor: "" };
    const versions = await ctx.db.query("constitutionVersions").withIndex("by_fund_and_effective_at",
      (q) => q.eq("fundId", fundId).lte("effectiveAt", now)).order("desc").paginate(paginationOpts);
    return {
      ...versions,
      page: versions.page.map((version) => ({
        id: version._id, version: version.version, effectiveAt: version.effectiveAt, changes: version.changes ?? null,
      })),
    };
  },
});

export const readVersion = query({
  args: { fundId: v.id("funds"), versionId: v.string() },
  returns: v.union(v.null(), constitutionDocument),
  handler: async (ctx, { fundId, versionId }) => {
    const now = Date.now();
    if (!await constitutionAccess(ctx, { kind: "member", fundId }, now)) return null;
    const id = ctx.db.normalizeId("constitutionVersions", versionId);
    const version = id && await ctx.db.get("constitutionVersions", id);
    return version && version.fundId === fundId && version.effectiveAt <= now ? constitutionDocumentFrom(version) : null;
  },
});

export const memberStatus = query({
  args: { fundId: v.id("funds"), refreshKey: v.optional(v.number()) },
  returns: v.union(v.null(), v.object({
    activeId: v.union(v.id("constitutionVersions"), v.null()),
    version: v.union(v.number(), v.null()),
    needsAgreement: v.boolean(),
    suggestedName: v.string(),
    refreshAfterMs: v.union(v.number(), v.null()),
  })),
  handler: async (ctx, { fundId }) => {
    const now = Date.now();
    const user = await getRegularUser(ctx);
    if (!user || !await getActiveFundMembership(ctx, user._id, fundId) || !await ctx.db.get("funds", fundId)) return null;
    const [{ active, acceptance, needsAgreement }, next] = await Promise.all([
      constitutionConsent(ctx, fundId, user._id, now), nextConstitution(ctx, fundId, now),
    ]);
    return {
      activeId: active?._id ?? null, version: active?.version ?? null,
      needsAgreement,
      suggestedName: acceptance?.fullName ?? user.name ?? "",
      refreshAfterMs: next ? next.effectiveAt - now : null,
    };
  },
});

export const rulesForDecisions = query({
  args: { fundId: v.id("funds") }, returns: v.union(v.null(), v.object({ allowLoans: v.boolean() })),
  handler: async (ctx, { fundId }) => {
    if (!await getCurrentFundMember(ctx, fundId)) return null;
    const version = await currentConstitution(ctx, fundId, Date.now());
    return version ? { allowLoans: Boolean(version.rules?.allowLoans) } : null;
  },
});

function validatedAgreementName(fullName: string, agreed: boolean) {
  const name = fullName.trim();
  if (!agreed || name.length < 1 || name.length > 160 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new ConvexError("Enter your full name and tick the agreement box.");
  }
  return name;
}

export async function recordAcceptance(ctx: MutationCtx, version: Doc<"constitutionVersions">, membershipId: Id<"fundMemberships">,
  userId: Id<"users">, fullName: string, verifiedEmail: string | undefined, at: number, invitationId?: Id<"fundInvites">) {
  const { fundId } = version;
  const acceptanceId = await ctx.db.insert("constitutionAcceptances", {
    fundId, userId, invitationId, membershipId, versionId: version._id, version: version.version,
    documentHash: version.documentHash, fullName, verifiedEmail, acceptedAt: at,
  });
  await ctx.db.insert("fundAgreementEmails", {
    fundId, acceptanceId, createdAt: at, nextAttemptAt: verifiedEmail ? at : undefined, status: verifiedEmail ? "pending" : "suppressed",
  });
  await audit(ctx, fundId, userId, "constitutionAccepted", acceptanceId);
  return acceptanceId;
}

export const acceptVersion = mutation({
  args: { fundId: v.id("funds"), versionId: v.id("constitutionVersions"), fullName: v.string(), agreed: v.boolean() },
  returns: v.union(
    v.object({ kind: v.literal("accepted"), acceptanceId: v.id("constitutionAcceptances") }),
    v.object({ kind: v.literal("reviewCurrent") }),
    v.object({ kind: v.literal("unavailable") }),
  ),
  handler: async (ctx, { fundId, versionId, fullName, agreed }) => {
    const user = await getRegularUser(ctx);
    const membership = user && await getActiveFundMembership(ctx, user._id, fundId);
    if (!user || !membership || !await ctx.db.get("funds", fundId)) return { kind: "unavailable" } as const;
    const now = Date.now();
    const version = await currentConstitution(ctx, fundId, now);
    if (!version || version._id !== versionId) return { kind: "reviewCurrent" } as const;
    const existing = await ctx.db.query("constitutionAcceptances").withIndex("by_fund_user_and_version",
      (q) => q.eq("fundId", fundId).eq("userId", user._id).eq("version", version.version)).unique();
    if (existing) return { kind: "accepted", acceptanceId: existing._id } as const;
    const name = validatedAgreementName(fullName, agreed);
    const previous = await latestAcceptance(ctx, fundId, user._id);
    const knownAddress = previous?.deliveryEmail ?? previous?.verifiedEmail;
    const verifiedEmail = user.email && normalizeEmail(user.email) === knownAddress ? knownAddress : undefined;
    const acceptanceId = await recordAcceptance(ctx, version, membership._id, user._id, name, verifiedEmail, now);
    return { kind: "accepted", acceptanceId } as const;
  },
});

export const reactivate = mutation({
  args: { fundId: v.id("funds"), versionId: v.id("constitutionVersions"), fullName: v.string(), agreed: v.boolean() },
  returns: v.union(v.literal("active"), v.literal("reviewCurrent"), v.literal("unavailable")),
  handler: async (ctx, { fundId, versionId, fullName, agreed }) => {
    const now = Date.now();
    const user = await getRegularUser(ctx);
    const member = user ? await getFundMembership(ctx, user._id, fundId) : null;
    if (!user || !member || !(await ctx.db.get("funds", fundId))) return "unavailable";
    if (member.status === "active") return "active";
    const proposal = member.reactivation;
    if (!proposal || proposal.expiresAt <= now) return "unavailable";
    const version = await currentConstitution(ctx, fundId, now);
    if (!version || version._id !== versionId) return "reviewCurrent";
    const name = validatedAgreementName(fullName, agreed);
    const previous = await latestAcceptance(ctx, fundId, user._id);
    if (previous?.versionId !== versionId) {
      const knownAddress = previous?.deliveryEmail ?? previous?.verifiedEmail;
      const verifiedEmail = user.email && normalizeEmail(user.email) === knownAddress ? knownAddress : undefined;
      await recordAcceptance(ctx, version, member._id, user._id, name, verifiedEmail, now);
    }
    await ctx.db.patch("fundMemberships", member._id, { status: "active", roles: [], changedAt: now, reactivation: undefined });
    await ctx.db.insert("fundMembershipEvents", { fundId, membershipId: member._id, actorId: proposal.actorId, reason: proposal.reason, at: now,
      before: { status: member.status, roles: member.roles }, after: { status: "active", roles: [] } });
    await audit(ctx, fundId, proposal.actorId, "membershipReactivated", member._id, proposal.reason);
    await writeWorkspaceSetting(ctx, user._id, "lastWorkspace", { kind: "fund", fundId });
    return "active";
  },
});

export const accept = mutation({
  args: { ...inviteSourceArgs, versionId: v.id("constitutionVersions"), fullName: v.string(), agreed: v.boolean() },
  returns: v.union(
    v.object({ kind: v.literal("joined"), fundId: v.id("funds"), acceptanceId: v.id("constitutionAcceptances") }),
    v.object({ kind: v.literal("reviewCurrent") }),
    v.object({ kind: v.literal("verifyAgain") }),
    v.object({ kind: v.literal("unavailable") }),
  ),
  handler: async (ctx, { versionId, fullName, agreed, ...source }) => {
    const user = await getRegularUser(ctx);
    const lookup = inviteLookup(source);
    if (!user || !lookup) return { kind: "unavailable" } as const;
    const invite = await findInvite(ctx, lookup);
    if (invite?.consumedBy === user._id) {
      const existing = await ctx.db.query("constitutionAcceptances")
        .withIndex("by_invitation", (q) => q.eq("invitationId", invite._id)).unique();
      if (existing?.userId === user._id) {
        return { kind: "joined", fundId: existing.fundId, acceptanceId: existing._id } as const;
      }
    }
    const now = Date.now();
    const access = await checkInviteAccess(ctx, invite, user, now);
    if (access.kind !== "eligible") return { kind: "unavailable" } as const;
    if (!inviteVerification(access.invite, user._id, now)) return { kind: "verifyAgain" } as const;
    const { fundId } = access.invite;
    const version = await currentConstitution(ctx, fundId, now);
    if (!version || version._id !== versionId) return { kind: "reviewCurrent" } as const;
    const name = normalizeDisplayName(validatedAgreementName(fullName, agreed));
    if ((user.name ?? "") !== name) await ctx.db.patch("users", user._id, { name });
    const after = { status: "active" as const, roles: [] };
    const membershipId = await ctx.db.insert("fundMemberships", { ...after, fundId, userId: user._id, changedAt: now });
    const acceptanceId = await recordAcceptance(ctx, version, membershipId, user._id, name, access.invite.email, now, access.invite._id);
    await ctx.db.patch("fundInvites", access.invite._id, {
      consumedAt: now, consumedBy: user._id, challenge: undefined, verification: undefined,
    });
    await ctx.db.insert("fundMembershipEvents", {
      fundId, membershipId, at: now, actorId: access.invite.createdBy,
      reason: `Approved invitation accepted under constitution version ${version.version}.`, after,
    });
    await writeWorkspaceSetting(ctx, user._id, "lastWorkspace", { kind: "fund", fundId });
    return { kind: "joined", fundId, acceptanceId } as const;
  },
});
