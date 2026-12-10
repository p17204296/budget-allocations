import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getActiveFundMembership, getCurrentFundMember } from "./fundAccess";

export function canRecordMeeting(viewer: Doc<"fundMemberships">, claim: Doc<"fundClaims">) {
  return Boolean(claim.submittedAt && viewer.userId !== claim.claimantId && viewer.roles.includes("administrator"));
}

export function canSeeNamedVoters(viewer: Doc<"fundMemberships">, claim: Doc<"fundClaims">) {
  return claim.shareRequesterName === true || viewer.userId === claim.claimantId ||
    viewer.roles.includes("treasurer") || canRecordMeeting(viewer, claim);
}

export async function claimAccess(ctx: QueryCtx, { fundId, id }: { fundId: Id<"funds">; id: Id<"fundClaims"> }) {
  const [membership, claim] = await Promise.all([getCurrentFundMember(ctx, fundId), ctx.db.get("fundClaims", id)]);
  if (!membership || claim?.fundId !== fundId) return null;
  const owner = claim.claimantId === membership.userId;
  const canReadMeetingDraft = !owner && Boolean(claim.openedOnBehalfBy) && membership.roles.includes("administrator");
  const meetingAdmin = canRecordMeeting(membership, claim);
  if (!owner && !meetingAdmin && !canReadMeetingDraft && !(claim.sharedWithTreasurers && membership.roles.includes("treasurer"))) return null;
  const canEditOnBehalf = canReadMeetingDraft && Boolean(await getActiveFundMembership(ctx, claim.claimantId, fundId));
  return { claim, owner, meetingAdmin, canEditOnBehalf, userId: membership.userId, membership };
}

export async function requireClaimOwner(ctx: QueryCtx, args: { fundId: Id<"funds">; id: Id<"fundClaims"> }) {
  const access = await claimAccess(ctx, args);
  if (!access?.owner) throw new ConvexError("Claim unavailable.");
  return access.claim;
}
