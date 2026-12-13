import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { constitutionChangesLimit, constitutionDraftFields, constitutionSummaryLimit, constitutionTextLimit } from "./constitutionValidators";
import { constitutionRules, validateConstitutionRules } from "./constitutionRules";
import { getFundAdministrator, requireFundAdministrator } from "./lib/fundAccess";
import { londonMidnight } from "./lib/londonCalendar";
import { latestPublication, publishConstitution } from "./lib/publishConstitution";

const draftRevision = v.object({ id: v.id("constitutionDrafts"), revision: v.number() });

function findDraft(ctx: QueryCtx, fundId: Id<"funds">) {
  return ctx.db.query("constitutionDrafts").withIndex("by_fund", (q) => q.eq("fundId", fundId)).unique();
}

export const editor = query({
  args: { fundId: v.id("funds") },
  returns: v.union(v.null(), v.object({
    draft: v.union(v.null(), v.object({ ...draftRevision.fields, data: constitutionDraftFields })),
    latest: v.union(v.null(), v.object({
      version: v.number(), effectiveAt: v.number(), approvalReference: v.string(), publishedBy: v.id("users"),
      rules: v.union(v.null(), constitutionRules),
    })),
  })),
  handler: async (ctx, { fundId }) => {
    if (!await getFundAdministrator(ctx, fundId)) return null;
    const [draft, latest] = await Promise.all([findDraft(ctx, fundId), latestPublication(ctx, fundId)]);
    return {
      draft: draft ? {
        id: draft._id, revision: draft.revision,
        data: {
          summary: draft.summary, text: draft.text, changes: draft.changes, effective: draft.effective,
          rules: draft.rules, requiresAgreement: draft.requiresAgreement,
        },
      } : null,
      latest: latest ? {
        version: latest.version, effectiveAt: latest.effectiveAt, approvalReference: latest.approvalReference,
        publishedBy: latest.publishedBy, rules: latest.rules ?? null,
      } : null,
    };
  },
});

export const save = mutation({
  args: { fundId: v.id("funds"), expected: v.union(v.null(), draftRevision), data: constitutionDraftFields },
  returns: draftRevision,
  handler: async (ctx, { fundId, expected, data }) => {
    const admin = await requireFundAdministrator(ctx, fundId);
    const draft = await findDraft(ctx, fundId);
    if (draft?._id !== expected?.id || draft?.revision !== expected?.revision) {
      throw new ConvexError("The saved draft changed. Reopen it before saving again.");
    }
    if (data.text.length > constitutionTextLimit || data.summary.length > constitutionSummaryLimit || data.changes.length > constitutionChangesLimit) {
      throw new ConvexError("Shorten the constitution, summary or change explanation.");
    }
    if (data.effective.kind === "date") londonMidnight(data.effective.day);
    validateConstitutionRules(data.rules);
    const update = { ...data, revision: (draft?.revision ?? 0) + 1, updatedBy: admin.userId, updatedAt: Date.now() };
    if (!draft) return { id: await ctx.db.insert("constitutionDrafts", { fundId, ...update }), revision: update.revision };
    await ctx.db.patch("constitutionDrafts", draft._id, update);
    return { id: draft._id, revision: update.revision };
  },
});

export const publish = mutation({
  args: { fundId: v.id("funds"), expected: draftRevision, approvalReference: v.string() },
  returns: v.object({ id: v.id("constitutionVersions"), effectiveAt: v.number() }),
  handler: async (ctx, { fundId, expected, approvalReference }) => {
    const admin = await requireFundAdministrator(ctx, fundId);
    const draft = await findDraft(ctx, fundId);
    if (draft?._id !== expected.id || draft.revision !== expected.revision) {
      throw new ConvexError("The saved draft changed. Reopen it before publishing.");
    }
    const now = Date.now();
    const effectiveAt = draft.effective.kind === "immediate" ? now : londonMidnight(draft.effective.day);
    if (effectiveAt < now) throw new ConvexError("Choose a future date or make the version effective immediately.");
    const id = await publishConstitution(ctx, {
      fundId, publishedBy: admin.userId, effectiveAt, approvalReference, summary: draft.summary, text: draft.text,
      changes: draft.changes, requiresAgreement: draft.requiresAgreement, rules: draft.rules,
    });
    await ctx.db.delete("constitutionDrafts", draft._id);
    return { id, effectiveAt };
  },
});
