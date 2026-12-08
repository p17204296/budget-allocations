import { cleanup, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";

const { account, recordOpenedWorkspace } = vi.hoisted(() => ({
  account: { id: "test-member" },
  recordOpenedWorkspace: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  usePaginatedQuery: () => ({
    results: [{ fundId: "test-fund", name: "Example Fund", shortName: "Example Fund" }],
    status: "Exhausted",
    loadMore: () => undefined,
  }),
  useQuery: (ref: FunctionReference<"query">) => {
    switch (getFunctionName(ref)) {
      case "auth:loggedInUser": return { _id: account.id, isAnonymous: false };
      case "workspaces:getOpeningSettings": return { openingWorkspace: null, lastWorkspace: null };
      default: return undefined;
    }
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    if (getFunctionName(ref) === "workspaces:recordOpenedWorkspace") return recordOpenedWorkspace;
    return { withOptimisticUpdate: () => vi.fn().mockResolvedValue(null) };
  },
}));

vi.mock("@convex-dev/auth/react", () => ({ useAuthActions: () => ({ signOut: vi.fn() }) }));
vi.mock("../src/components/BudgetPlanner", () => ({ BudgetPlanner: () => <h1>Personal budget</h1> }));
vi.mock("../src/components/FeedbackDialog", () => ({ FeedbackDialog: () => null }));

beforeEach(() => {
  account.id = "test-member";
  recordOpenedWorkspace.mockReset().mockResolvedValue(null);
  vi.stubGlobal("React", React);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("leaves opening history empty while showing the first-visit workspace chooser", () => {
  render(<App />);

  expect(screen.getByRole("heading", { name: "Choose a workspace" })).toBeDefined();
  expect(screen.getByRole("button", { name: /Budget Allocations Your personal budget/ })).toBeDefined();
  expect(screen.getByRole("button", { name: /Example Fund The shared family savings pot/ })).toBeDefined();
  expect(recordOpenedWorkspace).not.toHaveBeenCalled();
});

it("does not record the previous account's route when another tab changes the signed-in account", () => {
  window.history.replaceState(null, "", "/budget");
  const { rerender } = render(<App />);

  expect(screen.getByRole("heading", { name: "Personal budget" })).toBeDefined();
  expect(recordOpenedWorkspace).toHaveBeenCalledExactlyOnceWith({ workspace: { kind: "budget" } });

  recordOpenedWorkspace.mockClear();
  account.id = "new-member";
  rerender(<App />);

  expect(screen.getByRole("heading", { name: "Choose a workspace" })).toBeDefined();
  expect(window.location.pathname).toBe("/");
  expect(recordOpenedWorkspace).not.toHaveBeenCalled();
});
