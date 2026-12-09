import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getCurrentFundMember } from "./fundAccess";

export async function claimAccess(ctx: QueryCtx, { fundId, id }: { fundId: Id<"funds">; id: Id<"fundClaims"> }) {
  const [membership, claim] = await Promise.all([getCurrentFundMember(ctx, fundId), ctx.db.get("fundClaims", id)]);
  if (!membership || claim?.fundId !== fundId) return null;
  const owner = claim.claimantId === membership.userId;
  const meetingAdmin = !owner && Boolean(claim.openedOnBehalfBy) && membership.roles.includes("administrator");
  if (!owner && !meetingAdmin && !(claim.sharedWithTreasurers && membership.roles.includes("treasurer"))) return null;
  return { claim, owner, meetingAdmin, userId: membership.userId, membership };
}

export async function requireClaimOwner(ctx: QueryCtx, args: { fundId: Id<"funds">; id: Id<"fundClaims"> }) {
  const access = await claimAccess(ctx, args);
  if (!access?.owner) throw new ConvexError("Claim unavailable.");
  return access.claim;
}
