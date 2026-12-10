import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import type { Workspace } from "../../convex/workspaceValidators";

export type Fund = NonNullable<FunctionReturnType<typeof api.workspaces.getFundHome>>;
export type OpeningSettings = FunctionReturnType<typeof api.workspaces.getOpeningSettings>;

export const budgetWorkspace = { kind: "budget" } as const satisfies Workspace;
export const budgetName = "Budget Allocations";

export function workspaceKey(workspace: Workspace | null) {
  if (!workspace) return "last";
  return workspace.kind === "budget" ? "budget" : workspace.fundId;
}

export function workspacePath(workspace: Workspace) {
  return workspace.kind === "budget" ? "/budget" : `/fund/${workspace.fundId}`;
}

export function getOpeningWorkspace(funds: Fund[], { openingWorkspace, lastWorkspace }: OpeningSettings) {
  const available = (workspace: Workspace | null): workspace is Workspace =>
    workspace?.kind === "budget" ||
    (workspace?.kind === "fund" && funds.some((fund) => fund.fundId === workspace.fundId));

  if (available(openingWorkspace)) return openingWorkspace;
  if (available(lastWorkspace)) return lastWorkspace;
  return funds.length === 0 || openingWorkspace || lastWorkspace ? budgetWorkspace : null;
}
