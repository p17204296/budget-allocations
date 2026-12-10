import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { currentConstitution } from "./publishConstitution";

export function latestAcceptance(ctx: QueryCtx, fundId: Id<"funds">, userId: Id<"users">) {
  return ctx.db.query("constitutionAcceptances")
    .withIndex("by_fund_user_and_version", (q) => q.eq("fundId", fundId).eq("userId", userId))
    .order("desc").first();
}

export async function fundMemberDisplayName(ctx: QueryCtx, fundId: Id<"funds">, userId: Id<"users">) {
  const user = await ctx.db.get("users", userId);
  if (!user || user.isAnonymous) return null;
  return user.name?.trim() || (await latestAcceptance(ctx, fundId, userId))?.fullName.trim() || "Fund member";
}

export async function constitutionConsent(ctx: QueryCtx, fundId: Id<"funds">, userId: Id<"users">, now: number) {
  const [active, required, acceptance] = await Promise.all([
    currentConstitution(ctx, fundId, now),
    ctx.db.query("constitutionVersions").withIndex("by_fund_agreement_and_effective_at", (q) =>
      q.eq("fundId", fundId).eq("requiresAgreement", true).lte("effectiveAt", now)).order("desc").first(),
    latestAcceptance(ctx, fundId, userId),
  ]);
  // A member who has never agreed still needs to agree, including on legacy funds.
  const needsAgreement = Boolean(active && (!acceptance || (required && acceptance.version < required.version)));
  return { active, acceptance, needsAgreement };
}

export async function requireConstitutionConsent(ctx: QueryCtx, fundId: Id<"funds">, userId: Id<"users">, now: number) {
  const { active, needsAgreement } = await constitutionConsent(ctx, fundId, userId, now);
  if (!active) throw new ConvexError("The fund must publish a constitution before you can continue.");
  if (needsAgreement) throw new ConvexError("Review and agree to the current constitution before you continue.");
  return active;
}
