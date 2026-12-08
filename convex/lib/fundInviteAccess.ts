import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getFundMembership, getRegularUser } from "./fundAccess";
import { normalizeEmail } from "./fundInviteSecrets";

export function isInviteOpen(invite: Doc<"fundInvites">, now: number) {
  return invite.expiresAt > now && invite.revokedAt === undefined && invite.consumedAt === undefined;
}

export function findInvite(ctx: QueryCtx, digest: string) {
  return ctx.db.query("fundInvites").withIndex("by_token_digest", (q) => q.eq("tokenDigest", digest)).unique();
}

export async function checkInviteAccess(ctx: QueryCtx, invite: Doc<"fundInvites"> | null, user: Doc<"users">, now: number) {
  if (!invite || !isInviteOpen(invite, now) || !await ctx.db.get("funds", invite.fundId)) return { kind: "unavailable" } as const;
  if (!user.email || normalizeEmail(user.email) !== invite.email) return { kind: "wrongAccount" } as const;
  const membership = await getFundMembership(ctx, user._id, invite.fundId);
  if (membership?.status === "active") return { kind: "member", fundId: invite.fundId } as const;
  if (membership) return { kind: "unavailable" } as const;
  return { kind: "eligible", invite, userId: user._id } as const;
}

export async function inviteAccess(ctx: QueryCtx, digest: string, now: number) {
  const user = await getRegularUser(ctx);
  if (!user) return { kind: "unavailable" } as const;
  return checkInviteAccess(ctx, await findInvite(ctx, digest), user, now);
}

export function inviteVerification(invite: Doc<"fundInvites">, userId: Id<"users">, now: number) {
  const verification = invite.verification;
  return verification?.userId === userId && verification.expiresAt > now ? verification : null;
}
