import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Workspace } from "../workspaceValidators";

export function getSettings(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db.query("userSettings").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
}

export async function writeWorkspaceSetting(
  ctx: MutationCtx,
  userId: Id<"users">,
  field: "openingWorkspace" | "lastWorkspace",
  value: Workspace | null,
) {
  const settings = await getSettings(ctx, userId);
  if (settings) {
    const previous = settings[field];
    if (previous?.kind === value?.kind &&
      (previous?.kind !== "fund" || (value?.kind === "fund" && previous.fundId === value.fundId))) return;
    await ctx.db.patch("userSettings", settings._id, { [field]: value ?? undefined });
  } else if (value) {
    await ctx.db.insert("userSettings", { userId, currency: "GBP", [field]: value });
  }
}
