import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getFundMembership, getRegularUser } from "./fundAccess";
import { inviteTokenDigest, normalizeEmail } from "./fundInviteSecrets";

export type InviteSource = { token: string } | { invitationId: string };

export function inviteLookup({ token, invitationId }: { token?: string; invitationId?: string }) {
  if (token !== undefined) {
    const tokenDigest = inviteTokenDigest(token);
    return invitationId === undefined && tokenDigest ? { tokenDigest } : null;
  }
  return invitationId ? { invitationId } : null;
}

export function isInviteOpen(invite: Doc<"fundInvites">, now: number) {
  return invite.expiresAt > now && invite.revokedAt === undefined && invite.consumedAt === undefined && invite.declinedAt === undefined;
}

export async function findInvite(ctx: QueryCtx, lookup: NonNullable<ReturnType<typeof inviteLookup>>) {
  const { tokenDigest, invitationId } = lookup;
  if (tokenDigest) {
    return ctx.db.query("fundInvites").withIndex("by_token_digest", (q) => q.eq("tokenDigest", tokenDigest)).unique();
  }
  const id = invitationId && ctx.db.normalizeId("fundInvites", invitationId);
  const invite = id ? await ctx.db.get("fundInvites", id) : null;
  return invite?.delivery === "sent" ? invite : null;
}

export async function checkInviteAccess(ctx: QueryCtx, invite: Doc<"fundInvites"> | null, user: Doc<"users">, now: number) {
  if (!invite || !isInviteOpen(invite, now)) return { kind: "unavailable" } as const;
  const fund = await ctx.db.get("funds", invite.fundId);
  if (!fund) return { kind: "unavailable" } as const;
  if (!user.email || normalizeEmail(user.email) !== invite.email) return { kind: "wrongAccount" } as const;
  const membership = await getFundMembership(ctx, user._id, invite.fundId);
  if (membership?.status === "active") return { kind: "member", fundId: invite.fundId } as const;
  if (membership) return { kind: "unavailable" } as const;
  return { kind: "eligible", invite, fund, userId: user._id } as const;
}

export async function inviteAccess(ctx: QueryCtx, lookup: NonNullable<ReturnType<typeof inviteLookup>>, now: number) {
  const user = await getRegularUser(ctx);
  if (!user) return { kind: "unavailable" } as const;
  const access = await checkInviteAccess(ctx, await findInvite(ctx, lookup), user, now);
  // Dashboard URLs reveal nothing to an account with another email address.
  if (lookup.invitationId && access.kind === "wrongAccount") return { kind: "unavailable" } as const;
  return access;
}

export function inviteVerification(invite: Doc<"fundInvites">, userId: Id<"users">, now: number) {
  const verification = invite.verification;
  return verification?.userId === userId && verification.expiresAt > now ? verification : null;
}
