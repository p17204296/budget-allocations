import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { getActiveFundMembership, getRegularUserId } from "./lib/fundAccess";
import { workspace, type Workspace } from "./workspaceValidators";
import { getSettings, writeWorkspaceSetting } from "./lib/workspaceSettings";

const fundSummary = v.object({
  fundId: v.id("funds"),
  name: v.string(),
  shortName: v.string(),
});

function summarizeFund(fund: Doc<"funds">) {
  return { fundId: fund._id, name: fund.name, shortName: fund.shortName };
}

export const listFunds = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(fundSummary),
    isDone: v.boolean(),
    continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
  }),
  handler: async (ctx, { paginationOpts }) => {
    const userId = await getRegularUserId(ctx);
    if (!userId) return { page: [], isDone: true, continueCursor: "" };

    const memberships = await ctx.db
      .query("fundMemberships")
      .withIndex("by_user_and_status", (q) => q.eq("userId", userId).eq("status", "active"))
      .paginate(paginationOpts);
    const funds = await Promise.all(memberships.page.map(({ fundId }) => ctx.db.get("funds", fundId)));
    return { ...memberships, page: funds.flatMap((fund) => fund ? [summarizeFund(fund)] : []) };
  },
});

export const getFundHome = query({
  args: { fundId: v.string() },
  returns: v.union(fundSummary, v.null()),
  handler: async (ctx, args) => {
    const userId = await getRegularUserId(ctx);
    const fundId = ctx.db.normalizeId("funds", args.fundId);
    if (!userId || !fundId || !await getActiveFundMembership(ctx, userId, fundId)) return null;
    const fund = await ctx.db.get("funds", fundId);
    return fund ? summarizeFund(fund) : null;
  },
});

export const getOpeningSettings = query({
  args: {},
  returns: v.object({
    openingWorkspace: v.union(workspace, v.null()),
    lastWorkspace: v.union(workspace, v.null()),
  }),
  handler: async (ctx) => {
    const userId = await getRegularUserId(ctx);
    const settings = userId && await getSettings(ctx, userId);
    return {
      openingWorkspace: settings ? settings.openingWorkspace ?? null : null,
      lastWorkspace: settings ? settings.lastWorkspace ?? null : null,
    };
  },
});

async function saveWorkspaceSetting(
  ctx: MutationCtx,
  field: "openingWorkspace" | "lastWorkspace",
  value: Workspace | null,
) {
  const userId = await getRegularUserId(ctx);
  if (!userId) throw new ConvexError("Sign in with a regular account to save workspace settings.");
  if (value?.kind === "fund" && (
    !await getActiveFundMembership(ctx, userId, value.fundId) ||
    !await ctx.db.get("funds", value.fundId)
  )) {
    throw new ConvexError("You don’t have access to this workspace.");
  }
  await writeWorkspaceSetting(ctx, userId, field, value);
}

export const setOpeningWorkspace = mutation({
  args: { workspace: v.union(workspace, v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await saveWorkspaceSetting(ctx, "openingWorkspace", args.workspace);
    return null;
  },
});

export const recordOpenedWorkspace = mutation({
  args: { workspace },
  returns: v.null(),
  handler: async (ctx, args) => {
    await saveWorkspaceSetting(ctx, "lastWorkspace", args.workspace);
    return null;
  },
});
