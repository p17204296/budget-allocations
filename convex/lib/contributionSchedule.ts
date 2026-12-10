import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { pence } from "./fundLedger";

export function contributionProgram(ctx: QueryCtx, fundId: Id<"funds">) {
  return ctx.db.query("fundContributionPrograms").withIndex("by_fund", (q) => q.eq("fundId", fundId)).unique();
}

export function contributionMonth(ctx: QueryCtx, fundId: Id<"funds">, month: string) {
  return ctx.db.query("fundContributionMonths").withIndex("by_fund_and_month", (q) => q.eq("fundId", fundId).eq("month", month)).unique();
}

export async function updateContributionMonth(ctx: MutationCtx, fundId: Id<"funds">, month: string, delta: number) {
  if (!delta) return;
  const current = await contributionMonth(ctx, fundId, month);
  if (!current) return;
  await ctx.db.patch("fundContributionMonths", current._id, { duePence: pence(current.duePence + delta) });
}

export function contributionObligation(ctx: QueryCtx, membershipId: Id<"fundMemberships">, month: string) {
  return ctx.db.query("fundContributionObligations").withIndex("by_membership_and_month", (q) =>
    q.eq("membershipId", membershipId).eq("month", month)).unique();
}

export async function activeAt(ctx: QueryCtx, member: Doc<"fundMemberships">, at: number) {
  if (member._creationTime > at) return false;
  const last = await ctx.db.query("fundMembershipEvents").withIndex("by_membership_and_at", (q) =>
    q.eq("membershipId", member._id).lte("at", at)).order("desc").first();
  if (last) return last.after.status === "active";
  const firstLater = await ctx.db.query("fundMembershipEvents").withIndex("by_membership_and_at", (q) =>
    q.eq("membershipId", member._id).gt("at", at)).first();
  // Memberships created before the audit history was recorded retain their original status.
  return (firstLater ? firstLater.before?.status : member.status) === "active";
}

export async function includedForMonth(ctx: QueryCtx, member: Doc<"fundMemberships">, month: string, dueAt: number) {
  if (!await activeAt(ctx, member, dueAt)) return false;
  const change = await ctx.db.query("fundContributionSchedules").withIndex("by_membership_and_month", (q) =>
    q.eq("membershipId", member._id).lte("month", month)).order("desc").first();
  return change?.included ?? true;
}
