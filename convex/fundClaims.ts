import { paginationOptsValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { claimCategory, claimDetails, claimEvidenceLimit, claimEvidencePurpose, claimEvidenceType, claimMessageKind, claimProgress, claimRef, claimStage, claimStatus, matchesClaimStage, type ClaimDetails } from "./claimValidators";
import { decisionLimits } from "./fundDecisionValidators";
import { paginated } from "./fundValidators";
import { claimAccess, requireClaimOwner } from "./lib/claimAccess";
import { readClaimProgress } from "./lib/claimProgress";
import { getActiveFundMembership, getCurrentFundMember, requireFundAdministrator, requireSelectedMember } from "./lib/fundAccess";
import { claimEvidenceMaxMb } from "./lib/claimEvidenceLimit";
import { fundMemberDisplayName, requireConstitutionConsent } from "./lib/constitutionConsent";
import { audit, changeReserved, requireAccount } from "./lib/fundLedger";
import { evaluateClaim } from "./lib/fundEligibility";
import { auditOnBehalf } from "./lib/meetingAudit";

export const list = query({
  args: { fundId: v.id("funds"), view: v.union(v.literal("mine"), v.literal("review"), v.literal("meeting"), v.literal("meetingDrafts")), stage: v.optional(claimStage), paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({
    id: v.id("fundClaims"), category: v.optional(claimCategory), status: claimStatus, preview: v.string(),
    requestedPence: v.optional(v.number()), sharedWithTreasurers: v.boolean(),
    owner: v.boolean(), claimant: v.optional(v.string()),
  })),
  handler: async (ctx, { fundId, view, stage, paginationOpts }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member || (view === "review" && !member.roles.includes("treasurer")) ||
      ((view === "meeting" || view === "meetingDrafts") && !member.roles.includes("administrator"))) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    const rows = view === "mine"
      ? ctx.db.query("fundClaims").withIndex("by_fund_and_claimant", (q) => q.eq("fundId", fundId).eq("claimantId", member.userId))
      : view === "meeting" ? ctx.db.query("fundClaims").withIndex("by_fund_and_submitted", (q) => q.eq("fundId", fundId).gt("submittedAt", undefined))
      : view === "meetingDrafts" ? ctx.db.query("fundClaims").withIndex("by_fund_and_recorder", (q) => q.eq("fundId", fundId).gt("openedOnBehalfBy", undefined))
        .filter((q) => q.and(q.eq(q.field("submittedAt"), undefined), q.eq(q.field("status"), "draft")))
      : ctx.db.query("fundClaims").withIndex("by_fund_and_shared", (q) => q.eq("fundId", fundId).eq("sharedWithTreasurers", true));
    const page = await rows.order("desc").paginate({ ...paginationOpts, maximumRowsRead: 32 });
    return { ...page, page: await Promise.all(page.page.filter((claim) =>
      matchesClaimStage(claim.status, stage) && (view !== "review" || stage !== "active" || claim.claimantId !== member.userId)).map(async (claim) => {
      const owner = claim.claimantId === member.userId;
      return { id: claim._id, status: claim.status, preview: claim.details.description.slice(0, 120), owner,
        claimant: owner ? undefined : await fundMemberDisplayName(ctx, fundId, claim.claimantId) ?? undefined,
        category: claim.details.category, requestedPence: claim.details.requestedPence, sharedWithTreasurers: claim.sharedWithTreasurers };
    })) };
  },
});

export const preview = query({
  args: { ...claimRef, category: claimCategory, totalPence: v.number() },
  returns: v.union(v.null(), decisionLimits),
  handler: async (ctx, { fundId, id, category, totalPence }) => {
    if (!Number.isSafeInteger(totalPence) || totalPence < 1) return null;
    const access = await claimAccess(ctx, { fundId, id });
    if (!access || (!access.owner && !access.canEditOnBehalf) || (access.claim.status !== "draft" && access.claim.status !== "needsInformation")) return null;
    const { claim } = access;
    const preview = await evaluateClaim(ctx, {
      ...claim, details: { ...claim.details, category, totalPence, requestedPence: totalPence },
    }, Date.now());
    return preview ? { ...preview.limits, requested: claim.details.requestedPence ?? 0 } : null;
  },
});

export const canReview = query({
  args: { fundId: v.id("funds") }, returns: v.boolean(),
  handler: async (ctx, { fundId }) => Boolean((await getCurrentFundMember(ctx, fundId))?.roles.includes("treasurer")),
});

export const read = query({
  args: { fundId: v.id("funds"), id: v.string() },
  returns: v.union(v.null(), v.object({
    id: v.id("fundClaims"), owner: v.boolean(), status: claimStatus, revision: v.number(), details: claimDetails,
    sharedWithTreasurers: v.boolean(), submittedAt: v.optional(v.number()), claimant: v.optional(v.string()), evidenceMaxMb: v.number(),
    shareRequesterName: v.optional(v.boolean()),
    meetingAdmin: v.boolean(), canEditOnBehalf: v.boolean(), meeting: v.boolean(),
    progress: claimProgress,
    evidence: v.array(v.object({ id: v.id("fundClaimEvidence"), filename: v.string(), mimeType: claimEvidenceType, purpose: claimEvidencePurpose })),
  })),
  handler: async (ctx, { fundId, id }) => {
    const normalId = ctx.db.normalizeId("fundClaims", id);
    const access = normalId && await claimAccess(ctx, { fundId, id: normalId });
    if (!access) return null;
    const { claim, owner, membership, meetingAdmin, canEditOnBehalf } = access;
    const [expenseFiles, voterFiles, claimant, { progress }] = await Promise.all([
      ctx.db.query("fundClaimEvidence").withIndex("by_claim_and_purpose", (q) => q.eq("claimId", claim._id).eq("purpose", undefined)).take(claimEvidenceLimit),
      ctx.db.query("fundClaimEvidence").withIndex("by_claim_and_purpose", (q) => q.eq("claimId", claim._id).eq("purpose", "voter")).take(claimEvidenceLimit),
      owner ? undefined : fundMemberDisplayName(ctx, fundId, claim.claimantId),
      readClaimProgress(ctx, claim, membership, true),
    ]);
    return {
      id: claim._id, owner, status: claim.status, revision: claim.revision, details: claim.details,
      sharedWithTreasurers: claim.sharedWithTreasurers, submittedAt: claim.submittedAt, evidenceMaxMb: claimEvidenceMaxMb(),
      claimant: claimant ?? undefined, shareRequesterName: owner ? claim.shareRequesterName ?? false : undefined, progress,
      meetingAdmin, canEditOnBehalf, meeting: Boolean(claim.openedOnBehalfBy),
      evidence: [...expenseFiles, ...voterFiles].map((file) => ({ id: file._id, filename: file.filename, mimeType: file.mimeType, purpose: file.purpose })),
    };
  },
});

export const transferEvidence = query({
  args: { ...claimRef, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundClaimEvidence"), filename: v.string(), mimeType: claimEvidenceType })),
  handler: async (ctx, { paginationOpts, ...args }) => {
    if (!await claimAccess(ctx, args)) return { page: [], isDone: true, continueCursor: "" };
    const page = await ctx.db.query("fundClaimEvidence").withIndex("by_claim_and_purpose", (q) =>
      q.eq("claimId", args.id).eq("purpose", "transfer")).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map(({ _id: id, filename, mimeType }) => ({ id, filename, mimeType })) };
  },
});

export const messages = query({
  args: { ...claimRef, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundClaimMessages"), kind: claimMessageKind, text: v.string(), at: v.number() })),
  handler: async (ctx, { paginationOpts, ...args }) => {
    if (!await claimAccess(ctx, args)) return { page: [], isDone: true, continueCursor: "" };
    const page = await ctx.db.query("fundClaimMessages").withIndex("by_claim", (q) => q.eq("claimId", args.id))
      .order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map((message) => ({ id: message._id, kind: message.kind, text: message.text, at: message._creationTime })) };
  },
});

export const openDraft = mutation({
  args: { fundId: v.id("funds") }, returns: v.id("fundClaims"),
  handler: async (ctx, { fundId }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member) throw new ConvexError("Claim unavailable.");
    const existing = await ctx.db.query("fundClaims").withIndex("by_fund_claimant_status_and_recorder", (q) =>
      q.eq("fundId", fundId).eq("claimantId", member.userId).eq("status", "draft").eq("openedOnBehalfBy", undefined)).unique();
    return existing?._id ?? await ctx.db.insert("fundClaims", {
      fundId, claimantId: member.userId, status: "draft", details: { description: "" }, sharedWithTreasurers: false, revision: 0,
    });
  },
});

export const openOnBehalf = mutation({
  args: { fundId: v.id("funds"), membershipId: v.id("fundMemberships"), confirmedPermission: v.boolean() }, returns: v.id("fundClaims"),
  handler: async (ctx, { fundId, membershipId, confirmedPermission }) => {
    const admin = await requireFundAdministrator(ctx, fundId);
    if (!confirmedPermission) throw new ConvexError("Confirm that the member asked you to record the claim.");
    const member = await requireSelectedMember(ctx, fundId, membershipId, admin.userId);
    const existing = await ctx.db.query("fundClaims").withIndex("by_fund_claimant_status_and_recorder", (q) =>
      q.eq("fundId", fundId).eq("claimantId", member.userId).eq("status", "draft").eq("openedOnBehalfBy", admin.userId)).unique();
    if (existing) return existing._id;
    const id = await ctx.db.insert("fundClaims", { fundId, claimantId: member.userId, openedOnBehalfBy: admin.userId,
      status: "draft", details: { description: "" }, sharedWithTreasurers: false, revision: 0 });
    await auditOnBehalf(ctx, fundId, admin.userId, "claimOpenedOnBehalf", id, member.userId);
    return id;
  },
});

async function requireClaimEditor(ctx: QueryCtx, args: { fundId: Id<"funds">; id: Id<"fundClaims"> }) {
  const access = await claimAccess(ctx, args);
  if (!access || (!access.owner && (!access.canEditOnBehalf || !await getActiveFundMembership(ctx, access.claim.claimantId, args.fundId)))) {
    throw new ConvexError("Claim unavailable.");
  }
  return access;
}

function normalizeDetails(details: ClaimDetails) {
  const { description, expenseDate, totalPence, requestedPence } = details;
  if (description.length > 2000) throw new ConvexError("Keep the explanation within 2,000 characters.");
  if (expenseDate !== undefined) {
    const timestamp = Date.parse(expenseDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== expenseDate) {
      throw new ConvexError("Enter a valid expense date.");
    }
  }
  for (const amount of [totalPence, requestedPence]) {
    if (amount !== undefined && (!Number.isSafeInteger(amount) || amount < 1)) throw new ConvexError("Enter positive amounts in pounds and pence.");
  }
  return { ...details, description: description.trim() };
}

export const saveDraft = mutation({
  args: { ...claimRef, revision: v.number(), details: claimDetails }, returns: v.null(),
  handler: async (ctx, { revision, details, ...args }) => {
    const { claim } = await requireClaimEditor(ctx, args);
    if ((claim.status !== "draft" && claim.status !== "needsInformation") || claim.revision !== revision) {
      throw new ConvexError("This claim changed. Reopen it before saving.");
    }
    await ctx.db.patch("fundClaims", claim._id, { details: normalizeDetails(details), revision: revision + 1 });
    return null;
  },
});

export const submit = mutation({
  args: { ...claimRef, revision: v.number(), confirmedSharing: v.boolean(), shareRequesterName: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, { revision, confirmedSharing, shareRequesterName, ...args }) => {
    const { claim, owner, userId } = await requireClaimEditor(ctx, args);
    if (confirmedSharing && claim.status === "submitted" && claim.revision === revision + 1) return null;
    if (claim.status !== "draft" || claim.revision !== revision) throw new ConvexError("This draft changed. Reopen it before submitting.");
    const now = Date.now();
    const version = await requireConstitutionConsent(ctx, args.fundId, claim.claimantId, now);
    if (!confirmedSharing) throw new ConvexError("Confirm who can see your claim and evidence.");
    const { category, expenseDate, description, requestedPence, totalPence } = claim.details;
    if (!category || !expenseDate || !description || !totalPence || !requestedPence) throw new ConvexError("Complete all claim details before submitting.");
    if (requestedPence > totalPence) throw new ConvexError("The amount requested cannot exceed the total cost.");
    const evidence = await ctx.db.query("fundClaimEvidence").withIndex("by_claim_and_purpose", (q) =>
      q.eq("claimId", claim._id).eq("purpose", undefined)).first();
    if (!evidence) throw new ConvexError("Attach an estimate, invoice or receipt before submitting.");
    await ctx.db.patch("fundClaims", claim._id, {
      status: "submitted", sharedWithTreasurers: true, submittedAt: now, versionId: version._id, revision: revision + 1,
      shareRequesterName: owner ? shareRequesterName : undefined, submittedOnBehalfBy: owner ? undefined : userId,
    });
    if (!owner) await auditOnBehalf(ctx, args.fundId, userId, "claimSubmittedOnBehalf", claim._id, claim.claimantId);
    return null;
  },
});

export const setNameSharing = mutation({
  args: { ...claimRef, shareRequesterName: v.boolean() }, returns: v.null(),
  handler: async (ctx, { shareRequesterName, ...args }) => {
    const claim = await requireClaimOwner(ctx, args);
    if (!claim.submittedAt) throw new ConvexError("Submit the claim before changing how your name is shown.");
    await ctx.db.patch("fundClaims", claim._id, { shareRequesterName });
    return null;
  },
});

export const withdraw = mutation({
  args: claimRef, returns: v.null(),
  handler: async (ctx, args) => {
    const claim = await requireClaimOwner(ctx, args);
    if (claim.status === "withdrawn") return null;
    if (claim.status === "paid" || claim.status === "declined") throw new ConvexError("This claim is closed.");
    const now = Date.now();
    const payout = claim.payoutId ? await ctx.db.get("fundPayouts", claim.payoutId) : null;
    if (payout?.active) {
      if (payout.state !== "reserved" && payout.state !== "prepared") throw new ConvexError("A treasurer must resolve the transfer before this claim can be withdrawn.");
      const account = await requireAccount(ctx, claim.fundId);
      await changeReserved(ctx, account, -payout.amountPence, now);
      await ctx.db.patch("fundPayouts", payout._id, { state: "released", active: false });
    }
    const vote = claim.voteId ? await ctx.db.get("fundVotes", claim.voteId) : null;
    if (vote?.status === "open" || vote?.status === "held") await ctx.db.patch("fundVotes", vote._id, { status: "closed", holdReason: "Claim withdrawn." });
    await ctx.db.patch("fundClaims", claim._id, { status: "withdrawn", withdrawnAt: now });
    await audit(ctx, claim.fundId, claim.claimantId, "claimWithdrawn", claim._id);
    return null;
  },
});

export const sendMessage = mutation({
  args: { ...claimRef, kind: claimMessageKind, text: v.string() }, returns: v.null(),
  handler: async (ctx, { kind, text, ...args }) => {
    const access = await claimAccess(ctx, args);
    if (!access) throw new ConvexError("Claim unavailable.");
    const { claim, owner, userId, canEditOnBehalf } = access;
    text = text.trim();
    if (!text || text.length > 1500) throw new ConvexError("Enter a message of up to 1,500 characters.");
    if (kind === "help" && owner && claim.status === "draft" && !claim.sharedWithTreasurers) {
      await ctx.db.patch("fundClaims", claim._id, { sharedWithTreasurers: true });
    } else if (kind === "request" && !owner && claim.status === "submitted") {
      await ctx.db.patch("fundClaims", claim._id, { status: "needsInformation" });
    } else if (kind === "reply" && (owner || canEditOnBehalf) && claim.status === "needsInformation") {
      if (!owner) await requireClaimEditor(ctx, args);
      const { category, expenseDate, description, requestedPence, totalPence } = claim.details;
      if (!category || !expenseDate || !description || !requestedPence || !totalPence || requestedPence > totalPence) {
        throw new ConvexError("Complete the claim details before sending it back for review.");
      }
      await ctx.db.patch("fundClaims", claim._id, { status: "submitted" });
      if (!owner) await auditOnBehalf(ctx, args.fundId, userId, "claimReplyRecordedOnBehalf", claim._id, claim.claimantId);
    } else if (!(kind === "reply" && claim.status === "draft" && claim.sharedWithTreasurers)) {
      throw new ConvexError("This claim is no longer ready for that message.");
    }
    await ctx.db.insert("fundClaimMessages", { claimId: claim._id, kind, text, authorId: userId });
    return null;
  },
});

const uploadScope = v.object({ payoutId: v.optional(v.id("fundPayouts")), transferAttempt: v.optional(v.number()) });

async function attachmentScope(ctx: QueryCtx, args: { fundId: Id<"funds">; id: Id<"fundClaims">; purpose?: "voter" | "transfer" }):
  Promise<Infer<typeof uploadScope> | null> {
  const access = await claimAccess(ctx, args);
  if (!access) return null;
  const { claim, owner, userId, meetingAdmin, canEditOnBehalf } = access;
  if (!args.purpose) return (owner || (canEditOnBehalf && await getActiveFundMembership(ctx, claim.claimantId, args.fundId))) &&
    (claim.status === "draft" || claim.status === "needsInformation") ? {} : null;
  if (owner) return null;
  if (args.purpose === "voter") return claim.status === "submitted" || claim.status === "needsInformation" ? {} : null;
  const payout = claim.payoutId ? await ctx.db.get("fundPayouts", claim.payoutId) : null;
  if (payout?.fundId !== args.fundId || (payout.state !== "authorised" && payout.state !== "uncertain")) return null;
  const scope = { payoutId: payout._id, transferAttempt: payout.transferAttempt ?? 0 };
  if (meetingAdmin) return scope;
  if (payout.senderId === userId) return scope;
  if (payout.state !== "uncertain") return null;
  const sender = payout.senderId && await getActiveFundMembership(ctx, payout.senderId, args.fundId);
  return !sender || !sender.roles.includes("treasurer") ? scope : null;
}

export const canAttach = internalQuery({
  args: { ...claimRef, purpose: claimEvidencePurpose }, returns: v.union(v.null(), uploadScope), handler: attachmentScope,
});

export const linkEvidence = internalMutation({
  args: { ...claimRef, storageId: v.id("_storage"), filename: v.string(), mimeType: claimEvidenceType, digest: v.string(), purpose: claimEvidencePurpose, scope: uploadScope },
  returns: v.id("fundClaimEvidence"),
  handler: async (ctx, { fundId, id, scope, ...file }) => {
    const current = await attachmentScope(ctx, { fundId, id, purpose: file.purpose });
    if (!current || current.payoutId !== scope.payoutId || current.transferAttempt !== scope.transferAttempt) {
      throw new ConvexError("The upload is no longer available for this claim or transfer attempt.");
    }
    const digest = scope.payoutId ? `transfer:${scope.payoutId}:${scope.transferAttempt}:${file.digest}`
      : file.purpose ? `${file.purpose}:${file.digest}` : file.digest;
    const existing = await ctx.db.query("fundClaimEvidence").withIndex("by_claim_and_digest", (q) =>
      q.eq("claimId", id).eq("digest", digest)).unique();
    if (existing) {
      await ctx.storage.delete(file.storageId);
      return existing._id;
    }
    const files = scope.payoutId
      ? await ctx.db.query("fundClaimEvidence").withIndex("by_payout_and_attempt", (q) =>
        q.eq("payoutId", scope.payoutId).eq("transferAttempt", scope.transferAttempt)).take(claimEvidenceLimit)
      : await ctx.db.query("fundClaimEvidence").withIndex("by_claim_and_purpose", (q) =>
        q.eq("claimId", id).eq("purpose", file.purpose)).take(claimEvidenceLimit);
    if (files.length >= claimEvidenceLimit) throw new ConvexError(`Attach up to ${claimEvidenceLimit} files for this purpose or transfer attempt.`);
    return ctx.db.insert("fundClaimEvidence", { claimId: id, ...file, ...scope, digest });
  },
});

export const removeEvidence = mutation({
  args: { ...claimRef, evidenceId: v.id("fundClaimEvidence") }, returns: v.null(),
  handler: async (ctx, { evidenceId, ...args }) => {
    const { claim } = await requireClaimEditor(ctx, args);
    const file = await ctx.db.get("fundClaimEvidence", evidenceId);
    if (claim.status !== "draft" || file?.claimId !== claim._id) throw new ConvexError("File unavailable.");
    await ctx.storage.delete(file.storageId);
    await ctx.db.delete("fundClaimEvidence", evidenceId);
    return null;
  },
});

export const releaseUnlinkedEvidence = internalMutation({
  args: { storageId: v.id("_storage") }, returns: v.null(),
  handler: async (ctx, { storageId }) => {
    const file = await ctx.db.query("fundClaimEvidence").withIndex("by_storage", (q) => q.eq("storageId", storageId)).unique();
    if (!file) await ctx.storage.delete(storageId);
    return null;
  },
});

export const privateEvidence = internalQuery({
  args: { ...claimRef, evidenceId: v.id("fundClaimEvidence") },
  returns: v.union(v.null(), v.object({ storageId: v.id("_storage"), filename: v.string(), mimeType: claimEvidenceType })),
  handler: async (ctx, { evidenceId, ...args }) => {
    const file = await ctx.db.get("fundClaimEvidence", evidenceId);
    if (file?.claimId !== args.id) return null;
    const access = await claimAccess(ctx, args);
    if (!access) {
      const [member, claim] = await Promise.all([getCurrentFundMember(ctx, args.fundId), ctx.db.get("fundClaims", args.id)]);
      if (!member || claim?.fundId !== args.fundId || !claim.voteId || file.purpose !== "voter") return null;
      const vote = await ctx.db.get("fundVotes", claim.voteId);
      if (vote?.fundId !== args.fundId || !vote.voters.includes(member._id) || !vote.voterEvidence.includes(evidenceId)) return null;
    }
    return { storageId: file.storageId, filename: file.filename, mimeType: file.mimeType };
  },
});
