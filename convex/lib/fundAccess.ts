import { getAuthUserId } from "@convex-dev/auth/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ConvexError } from "convex/values";

export async function getRegularUser(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  const user = userId && await ctx.db.get("users", userId);
  return user && !user.isAnonymous ? user : null;
}

export async function getRegularUserId(ctx: QueryCtx) {
  return (await getRegularUser(ctx))?._id ?? null;
}

export function getFundMembership(
  ctx: QueryCtx,
  userId: Id<"users">,
  fundId: Id<"funds">,
) {
  return ctx.db
    .query("fundMemberships")
    .withIndex("by_fund_and_user", (q) => q.eq("fundId", fundId).eq("userId", userId))
    .unique();
}

export async function getActiveFundMembership(ctx: QueryCtx, userId: Id<"users">, fundId: Id<"funds">) {
  const membership = await getFundMembership(ctx, userId, fundId);
  return membership?.status === "active" ? membership : null;
}

export async function requireSelectedMember(ctx: QueryCtx, fundId: Id<"funds">, membershipId: Id<"fundMemberships">,
  excludedUser: Id<"users">, role?: "treasurer") {
  const member = await ctx.db.get("fundMemberships", membershipId);
  if (member?.fundId !== fundId || member.status !== "active" || member.userId === excludedUser || (role && !member.roles.includes(role))) {
    throw new ConvexError(role ? "Choose an active treasurer who is independent of the claim." : "Choose another active member of this fund.");
  }
  return member;
}

export async function activeFundMembersWithRole(ctx: QueryCtx, fundId: Id<"funds">, role: Doc<"fundMemberships">["roles"][number], limitPerRoleSet: number) {
  const roleSets: Doc<"fundMemberships">["roles"][] = [[role], ["administrator", "treasurer"], ["treasurer", "administrator"]];
  const groups = await Promise.all(roleSets.map((roles) => ctx.db.query("fundMemberships").withIndex("by_fund_status_roles", (q) =>
    q.eq("fundId", fundId).eq("status", "active").eq("roles", roles)).take(limitPerRoleSet)));
  return groups.flat();
}

export async function getCurrentFundMember(ctx: QueryCtx, fundId: Id<"funds">) {
  const userId = await getRegularUserId(ctx);
  return userId && await ctx.db.get("funds", fundId) ? getActiveFundMembership(ctx, userId, fundId) : null;
}

export async function getFundAdministrator(ctx: QueryCtx, fundId: Id<"funds">) {
  const membership = await getCurrentFundMember(ctx, fundId);
  return membership?.roles.includes("administrator") ? membership : null;
}

export async function requireFundTreasurer(ctx: QueryCtx, fundId: Id<"funds">) {
  const membership = await getCurrentFundMember(ctx, fundId);
  if (!membership?.roles.includes("treasurer")) throw new ConvexError("Fund treasurer access required.");
  return membership;
}

export async function requireFundAdministrator(ctx: QueryCtx, fundId: Id<"funds">) {
  const administrator = await getFundAdministrator(ctx, fundId);
  if (!administrator) throw new ConvexError("Fund administrator access required.");
  return administrator;
}
