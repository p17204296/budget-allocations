import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { rulesText, validateConstitutionRules, type ConstitutionRules } from "../constitutionRules";
import { MAX_CONSTITUTION_CHANGES, MAX_CONSTITUTION_SUMMARY, MAX_CONSTITUTION_TEXT } from "../constitutionValidators";
import { getActiveFundMembership } from "./fundAccess";
import { digestSecret } from "./fundInviteSecrets";
import { audit } from "./fundLedger";
import { internal } from "../_generated/api";

export function currentConstitution(ctx: QueryCtx, fundId: Id<"funds">, now: number) {
  return ctx.db.query("constitutionVersions")
    .withIndex("by_fund_and_effective_at", (q) => q.eq("fundId", fundId).lte("effectiveAt", now))
    .order("desc").first();
}

export function nextConstitution(ctx: QueryCtx, fundId: Id<"funds">, now: number) {
  return ctx.db.query("constitutionVersions")
    .withIndex("by_fund_and_effective_at", (q) => q.eq("fundId", fundId).gt("effectiveAt", now)).first();
}

export function latestPublication(ctx: QueryCtx, fundId: Id<"funds">) {
  return ctx.db.query("constitutionVersions").withIndex("by_fund_and_effective_at", (q) => q.eq("fundId", fundId)).order("desc").first();
}

export function constitutionDocumentFrom(row: Doc<"constitutionVersions">) {
  return {
    id: row._id, version: row.version, fundName: row.fundName, summary: row.summary, text: row.text, effectiveAt: row.effectiveAt,
    rules: row.rules ? { ...row.rules, allowLoans: row.rules.allowLoans ?? false } : undefined,
  };
}

function publishedText(input: string, maxLength: number) {
  const result = input.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").trim();
  if (!result || result.length > maxLength || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(result)) {
    throw new ConvexError("Enter valid constitution text within the length limit.");
  }
  return result;
}

export async function publishConstitution(ctx: MutationCtx, args: {
  fundId: Id<"funds">; publishedBy: Id<"users">; effectiveAt: number; approvalReference: string; summary: string; text: string;
  changes?: string; rules?: ConstitutionRules; requiresAgreement?: boolean;
}) {
  const publisher = await ctx.db.get("users", args.publishedBy);
  const membership = await getActiveFundMembership(ctx, args.publishedBy, args.fundId);
  const fund = await ctx.db.get("funds", args.fundId);
  if (!fund || !publisher || publisher.isAnonymous || !membership?.roles.includes("administrator")) {
    throw new ConvexError("An active fund administrator must authorise publication.");
  }
  const approvalReference = args.approvalReference.trim();
  if (approvalReference.length < 3 || approvalReference.length > 300) throw new ConvexError("Enter the family’s approval reference.");
  if (!Number.isSafeInteger(args.effectiveAt) || args.effectiveAt < 0 || args.effectiveAt > 253402300799999) {
    throw new ConvexError("Enter a valid effective date.");
  }
  const latest = await latestPublication(ctx, fund._id);
  if (latest && args.effectiveAt <= latest.effectiveAt) throw new ConvexError("Choose an effective date after the latest published version.");
  const summary = publishedText(args.summary, MAX_CONSTITUTION_SUMMARY);
  let text = publishedText(args.text, MAX_CONSTITUTION_TEXT);
  if (args.rules) {
    validateConstitutionRules(args.rules);
    text += `\n\n${rulesText(args.rules)}`;
  }
  const versionId = await ctx.db.insert("constitutionVersions", {
    fundId: fund._id,
    fundName: fund.name,
    version: (latest?.version ?? 0) + 1,
    effectiveAt: args.effectiveAt,
    summary,
    text,
    documentHash: digestSecret(JSON.stringify({ summary, text })),
    publishedBy: args.publishedBy,
    publishedAt: Date.now(),
    approvalReference,
    changes: args.changes === undefined ? undefined : publishedText(args.changes, MAX_CONSTITUTION_CHANGES),
    rules: args.rules,
    requiresAgreement: args.requiresAgreement,
  });
  await audit(ctx, fund._id, args.publishedBy, "constitutionPublished", versionId, approvalReference);
  if (await ctx.db.query("fundVotes").withIndex("by_fund_and_status", (q) => q.eq("fundId", fund._id).eq("status", "open")).first()) {
    await ctx.scheduler.runAt(Math.max(Date.now(), args.effectiveAt), internal.fundVotes.reviewOpen, { fundId: fund._id });
  }
  return versionId;
}
