import { paginationOptsValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fundRole, membershipStatus, paginated } from "./fundValidators";
import { getActiveFundMembership, getCurrentFundMember, getFundAdministrator, getFundMembership, getRegularUser, getRegularUserId, requireFundAdministrator } from "./lib/fundAccess";
import { fundMemberDisplayName } from "./lib/constitutionConsent";
import { audit } from "./lib/fundLedger";
import { writeWorkspaceSetting } from "./lib/workspaceSettings";
import { internal } from "./_generated/api";

function reasonText(value: string) {
  const reason = value.trim();
  if (reason.length < 3 || reason.length > 300) throw new ConvexError("Enter an approval reference or reason of 3 to 300 characters.");
  return reason;
}

async function createWithAdministrator(
  ctx: MutationCtx,
  fund: Pick<Doc<"funds">, "name" | "shortName" | "key" | "createdBy">,
  userId: Id<"users">,
  reason: string,
  actorId: Id<"users">,
) {
  const fundId = await ctx.db.insert("funds", fund);
  const at = Date.now();
  const after = { status: "active", roles: ["administrator"] } as const;
  const membershipId = await ctx.db.insert("fundMemberships", {
    fundId, userId, status: after.status, roles: [...after.roles], changedAt: at,
  });
  await ctx.db.insert("fundMembershipEvents", {
    fundId, membershipId, actorId, at, reason, after: { ...after, roles: [...after.roles] },
  });
  return fundId;
}

function fundCreatedBy(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db.query("funds").withIndex("by_creator", (q) => q.eq("createdBy", userId)).unique();
}

export const creationStatus = query({
  args: {},
  returns: v.union(v.null(),
    v.object({ kind: v.literal("available") }),
    v.object({ kind: v.literal("created"), fundId: v.union(v.id("funds"), v.null()) })),
  handler: async (ctx) => {
    const user = await getRegularUser(ctx);
    if (!user?.email) return null;
    const fund = await fundCreatedBy(ctx, user._id);
    if (!fund) return { kind: "available" } as const;
    const membership = await getActiveFundMembership(ctx, user._id, fund._id);
    return { kind: "created", fundId: membership ? fund._id : null } as const;
  },
});

export const create = mutation({
  args: { name: v.string() },
  returns: v.id("funds"),
  handler: async (ctx, args) => {
    const user = await getRegularUser(ctx);
    if (!user?.email) throw new ConvexError("Sign in with a regular account to create a fund.");
    const name = args.name.trim();
    if (!name || name.length > 48 || /[\u0000-\u001f\u007f]/u.test(name)) {
      throw new ConvexError("Enter a fund name between 1 and 48 characters on one line.");
    }
    if (await fundCreatedBy(ctx, user._id)) throw new ConvexError("You’ve already created a family support fund.");

    const fundId = await createWithAdministrator(ctx, { name, shortName: name, createdBy: user._id }, user._id, "Created in Budget Allocations", user._id);
    await audit(ctx, fundId, user._id, "fundCreated", fundId);
    await writeWorkspaceSetting(ctx, user._id, "lastWorkspace", { kind: "fund", fundId });
    return fundId;
  },
});

export const bootstrap = internalMutation({
  args: { key: v.string(), name: v.string(), shortName: v.string(), userId: v.id("users"), authorizedBy: v.id("users"), approvalReference: v.string() },
  returns: v.id("funds"),
  handler: async (ctx, { key, name, shortName, userId, authorizedBy, approvalReference }) => {
    const reason = reasonText(approvalReference);
    name = name.trim();
    shortName = shortName.trim();
    if (!/^[a-z0-9-]{3,48}$/.test(key) || !name || name.length > 100 || !shortName || shortName.length > 48) {
      throw new ConvexError("Enter a valid fund key and display names.");
    }
    const user = await ctx.db.get("users", userId);
    if (!user?.email || user.isAnonymous) throw new ConvexError("Select an existing regular account with an email address.");
    const authorizer = await ctx.db.get("users", authorizedBy);
    if (!authorizer || authorizer.isAnonymous) throw new ConvexError("Record the account that authorised the initial administrator.");
    const existing = await ctx.db.query("funds").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (existing) throw new ConvexError("This fund has already been set up.");
    return await createWithAdministrator(ctx, { key, name, shortName }, userId, reason, authorizedBy);
  },
});

export const canManage = query({
  args: { fundId: v.id("funds") },
  returns: v.boolean(),
  handler: async (ctx, { fundId }) => Boolean(await getFundAdministrator(ctx, fundId)),
});

export const directory = query({
  args: { fundId: v.id("funds"), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundMemberships"), name: v.string(), roles: v.array(fundRole), isCurrentUser: v.boolean() })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const viewer = await getCurrentFundMember(ctx, fundId);
    if (!viewer) return { page: [], isDone: true, continueCursor: "" };
    const result = await ctx.db.query("fundMemberships").withIndex("by_fund_status_roles", (q) =>
      q.eq("fundId", fundId).eq("status", "active")).paginate(paginationOpts);
    const members = await Promise.all(result.page.map(async (member) => {
      const name = await fundMemberDisplayName(ctx, fundId, member.userId);
      return name ? { id: member._id, name, roles: member.roles, isCurrentUser: viewer._id === member._id } : null;
    }));
    return { ...result, page: members.filter((member) => member !== null) };
  },
});

export const list = query({
  args: { fundId: v.id("funds"), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({
    id: v.id("fundMemberships"), name: v.string(), email: v.string(), status: membershipStatus,
    roles: v.array(fundRole), isCurrentUser: v.boolean(), reactivationPending: v.boolean(),
  })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const administrator = await getFundAdministrator(ctx, fundId);
    if (!administrator) return { page: [], isDone: true, continueCursor: "" };
    const result = await ctx.db.query("fundMemberships")
      .withIndex("by_fund_and_user", (q) => q.eq("fundId", fundId)).paginate(paginationOpts);
    const page = await Promise.all(result.page.map(async (membership) => {
      const user = await ctx.db.get("users", membership.userId);
      return {
        id: membership._id, name: user?.name ?? "", email: user?.email ?? "",
        status: membership.status, roles: membership.roles, isCurrentUser: membership.userId === administrator.userId,
        reactivationPending: (membership.reactivation?.expiresAt ?? 0) > Date.now(),
      };
    }));
    return { ...result, page };
  },
});

async function hasOtherAdministrator(ctx: QueryCtx, fundId: Id<"funds">, exclude: Id<"fundMemberships">) {
  const roleSets: Infer<typeof fundRole>[][] = [
    ["administrator"], ["administrator", "treasurer"], ["treasurer", "administrator"],
  ];
  const administrators = await Promise.all(roleSets.map((roles) =>
    ctx.db.query("fundMemberships")
      .withIndex("by_fund_status_roles", (q) => q.eq("fundId", fundId).eq("status", "active").eq("roles", roles))
      .take(2)
  ));
  return administrators.some((members) => members.some((member) => member._id !== exclude));
}

export const change = mutation({
  args: {
    fundId: v.id("funds"), membershipId: v.id("fundMemberships"), reason: v.string(),
    change: v.union(
      v.object({ kind: v.literal("roles"), roles: v.array(fundRole) }),
      v.object({ kind: v.literal("suspend") }),
      v.object({ kind: v.literal("remove") }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const administrator = await requireFundAdministrator(ctx, args.fundId);
    const membership = await ctx.db.get("fundMemberships", args.membershipId);
    if (!membership || membership.fundId !== args.fundId) throw new ConvexError("Member unavailable.");
    if (membership.status === "former" || (membership.status !== "active" && args.change.kind !== "remove")) {
      throw new ConvexError("This membership cannot be changed here.");
    }
    const reason = reasonText(args.reason);
    const before = { status: membership.status, roles: membership.roles };
    const after = args.change.kind === "roles"
      ? { status: membership.status, roles: [...new Set(args.change.roles)].sort() }
      : { status: args.change.kind === "suspend" ? "suspended" as const : "former" as const, roles: membership.roles };
    if (membership._id === administrator._id && after.status === "active" &&
      after.roles.some((role) => !before.roles.includes(role))) throw new ConvexError("Ask another fund administrator to change your roles.");
    if (before.status === after.status && before.roles.join(",") === after.roles.join(",")) return null;
    if (before.status === "active" && before.roles.includes("administrator") &&
      (after.status !== "active" || !after.roles.includes("administrator")) &&
      !await hasOtherAdministrator(ctx, args.fundId, membership._id)) {
      throw new ConvexError("The fund must keep an active administrator.");
    }
    const at = Date.now();
    await ctx.db.patch("fundMemberships", membership._id, { ...after, changedAt: at, reactivation: undefined });
    await ctx.db.insert("fundMembershipEvents", {
      fundId: args.fundId, membershipId: membership._id, actorId: administrator.userId, reason, at, before, after,
    });
    await audit(ctx, args.fundId, administrator.userId, "membershipChanged", membership._id, reason);
    if (before.status !== after.status && await ctx.db.query("fundVotes").withIndex("by_fund_and_status", (q) =>
      q.eq("fundId", args.fundId).eq("status", "open")).first()) {
      await ctx.scheduler.runAfter(0, internal.fundVotes.reviewOpen, { fundId: args.fundId });
    }
    return null;
  },
});

export const approveReactivation = mutation({
  args: { fundId: v.id("funds"), membershipId: v.id("fundMemberships"), reason: v.string(), revoke: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, { fundId, membershipId, reason, revoke }) => {
    const actor = await requireFundAdministrator(ctx, fundId);
    const member = await ctx.db.get("fundMemberships", membershipId);
    if (member?.fundId !== fundId || member.status === "active") throw new ConvexError("Reactivation unavailable.");
    const memo = reasonText(reason);
    const proposal = revoke ? undefined : { actorId: actor.userId, reason: memo, expiresAt: Date.now() + 7 * 86_400_000 };
    await ctx.db.patch("fundMemberships", membershipId, { reactivation: proposal });
    await audit(ctx, fundId, actor.userId, revoke ? "reactivationRevoked" : "reactivationApproved", membershipId, memo);
    return null;
  },
});

export const reactivationTarget = query({
  args: { id: v.string() }, returns: v.union(v.null(), v.id("funds")),
  handler: async (ctx, { id }) => {
    const userId = await getRegularUserId(ctx);
    const fundId = ctx.db.normalizeId("funds", id);
    if (!userId || !fundId) return null;
    const member = await getFundMembership(ctx, userId, fundId);
    return member && (member.status === "active" || (member.reactivation?.expiresAt ?? 0) > Date.now()) ? fundId : null;
  },
});
