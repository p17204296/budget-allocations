import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { paginated } from "./fundValidators";
import { getActiveFundMembership, getRegularUserId, requireFundAdministrator } from "./lib/fundAccess";

export const list = query({
  args: { fundId: v.id("funds"), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundDocuments"), title: v.string(), uploadedAt: v.number() })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const userId = await getRegularUserId(ctx);
    if (!userId || !await getActiveFundMembership(ctx, userId, fundId) || !await ctx.db.get("funds", fundId)) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    const page = await ctx.db.query("fundDocuments").withIndex("by_fund", (q) => q.eq("fundId", fundId))
      .order("desc").paginate(paginationOpts);
    return {
      ...page,
      page: page.page.map((document) => ({ id: document._id, title: document.title, uploadedAt: document._creationTime })),
    };
  },
});

export const linkFile = internalMutation({
  args: { fundId: v.id("funds"), storageId: v.id("_storage"), title: v.string(), filename: v.string() },
  returns: v.id("fundDocuments"),
  handler: async (ctx, args) => {
    const admin = await requireFundAdministrator(ctx, args.fundId);
    return ctx.db.insert("fundDocuments", { ...args, uploadedBy: admin.userId });
  },
});

export const releaseUnlinkedFile = internalMutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { storageId }) => {
    const document = await ctx.db.query("fundDocuments").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
    if (!document) await ctx.storage.delete(storageId);
    return null;
  },
});

export const privateFile = internalQuery({
  args: { fundId: v.id("funds"), id: v.id("fundDocuments") },
  returns: v.union(v.null(), v.object({ storageId: v.id("_storage"), filename: v.string() })),
  handler: async (ctx, { fundId, id }) => {
    const userId = await getRegularUserId(ctx);
    if (!userId || !await getActiveFundMembership(ctx, userId, fundId) || !await ctx.db.get("funds", fundId)) return null;
    const document = await ctx.db.get("fundDocuments", id);
    return document?.fundId === fundId ? { storageId: document.storageId, filename: document.filename } : null;
  },
});
