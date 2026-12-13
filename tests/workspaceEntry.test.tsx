import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/App";

const { account, acceptInvitation, recordOpenedWorkspace, saveDraft, sendMessage } = vi.hoisted(() => ({
  account: { id: "test-member", invitee: false, name: "", invitation: "eligible" as "eligible" | "verified" },
  acceptInvitation: vi.fn(),
  recordOpenedWorkspace: vi.fn(),
  saveDraft: vi.fn(),
  sendMessage: vi.fn(),
}));

const fund = { fundId: "test-fund", name: "Example Fund", shortName: "Example Fund" };

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
  useAction: () => vi.fn(),
  usePaginatedQuery: (ref: FunctionReference<"query">) => ({
    results: getFunctionName(ref) === "workspaces:listFunds" && !account.invitee ? [fund]
      : getFunctionName(ref) === "fundInvitations:pending" && account.invitee ? [{ id: "pending-invite", expiresAt: Date.now() + 60_000 }] : [],
    status: "Exhausted",
    loadMore: () => undefined,
  }),
  useQuery: (ref: FunctionReference<"query">, args?: unknown) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(ref)) {
      case "auth:loggedInUser": return { _id: account.id, isAnonymous: false, name: account.name || undefined };
      case "fundConstitution:current": return {
        document: {
          id: "version-1", version: 1, fundName: "Example Fund", summary: "Shared savings.",
          text: "Members agree to the rules.", effectiveAt: Date.UTC(2026, 0, 1),
        },
        refreshAfterMs: null,
      };
      case "workspaces:getOpeningSettings": return { openingWorkspace: null, lastWorkspace: null };
      case "workspaces:getFundHome": return fund;
      case "fundInvitations:status": return account.invitation === "verified"
        ? { kind: "verified", fundName: "Example Fund" }
        : { kind: "eligible", hasCode: false };
      case "fundClaims:read": return {
        id: "test-claim", owner: true, status: "needsInformation", revision: 1, evidence: [],
        details: { category: "repairs", description: "Original expense" }, evidenceMaxMb: 4,
        progress: { submittedAt: Date.UTC(2026, 11, 6, 12), voteOnHold: false, votePassed: false,
          nextStep: { kind: "reply", names: [], morePeople: false, canAct: true } },
      };
      default: return undefined;
    }
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    switch (getFunctionName(ref)) {
      case "workspaces:recordOpenedWorkspace": return recordOpenedWorkspace;
      case "fundConstitution:accept": return acceptInvitation;
      case "fundClaims:saveDraft": return saveDraft;
      case "fundClaims:sendMessage": return sendMessage;
      default: return { withOptimisticUpdate: () => vi.fn().mockResolvedValue(null) };
    }
  },
}));

vi.mock("@convex-dev/auth/react", () => ({ useAuthActions: () => ({ signOut: vi.fn() }) }));
vi.mock("../src/components/BudgetPlanner", () => ({ BudgetPlanner: () => <h1>Personal budget</h1> }));
vi.mock("../src/components/FeedbackDialog", () => ({ FeedbackDialog: () => null }));

beforeEach(() => {
  account.id = "test-member";
  account.invitee = false;
  account.name = "";
  account.invitation = "eligible";
  acceptInvitation.mockReset().mockResolvedValue({ kind: "joined", fundId: "test-fund" });
  recordOpenedWorkspace.mockReset().mockResolvedValue(null);
  saveDraft.mockReset().mockResolvedValue(null);
  sendMessage.mockReset().mockResolvedValue(null);
  vi.stubGlobal("React", React);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});

it("shows a pending invitation on the personal dashboard and opens the email verification route", async () => {
  account.invitee = true;
  window.history.replaceState(null, "", "/budget");
  render(<App />);

  expect(screen.getByRole("heading", { name: "Personal budget" })).toBeDefined();
  const invitation = screen.getByRole("link", { name: "Review invitation" });
  expect(invitation.getAttribute("href")).toBe("/fund/invite/pending-invite");
  fireEvent.click(invitation);

  await waitFor(() => expect(screen.getByRole("heading", { name: "Family fund invitation" })).toBeDefined());
  expect(window.location.pathname).toBe("/fund/invite/pending-invite");
  expect(screen.getByRole("button", { name: "Email me a code" })).toBeDefined();
  expect(screen.queryByRole("button", { name: "Decline invitation" })).toBeNull();
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("asks an invitee to enter and save their name before joining", async () => {
  account.invitation = "verified";
  account.name = "Ada";
  window.history.replaceState(null, "", "/fund/invite/pending-invite");
  render(<App />);

  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Your name" });
  expect(name.value).toBe("Ada");
  expect(name.maxLength).toBe(80);
  expect(screen.getByText("Saved on your account and shown to members of this fund.")).toBeDefined();
  fireEvent.change(name, { target: { value: "Ada Invitee" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "I have read the full fund rules and agree to version 1." }));
  fireEvent.click(screen.getByRole("button", { name: "Agree and join" }));
  await waitFor(() => expect(acceptInvitation).toHaveBeenCalledExactlyOnceWith({
    invitationId: "pending-invite", versionId: "version-1", fullName: "Ada Invitee", agreed: true,
  }));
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
  expect(screen.getByRole("button", { name: "Budget Allocations, switch workspace" }).querySelector("img")?.getAttribute("src"))
    .toBe("/budget-allocations-logo.png");
  expect(recordOpenedWorkspace).toHaveBeenCalledExactlyOnceWith({ workspace: { kind: "budget" } });

  recordOpenedWorkspace.mockClear();
  account.id = "new-member";
  rerender(<App />);

  expect(screen.getByRole("heading", { name: "Choose a workspace" })).toBeDefined();
  expect(window.location.pathname).toBe("/");
  expect(recordOpenedWorkspace).not.toHaveBeenCalled();
});

it("keeps the budget logo on the fund and requires saving expense edits before replying", async () => {
  window.history.replaceState(null, "", "/fund/test-fund/claims/test-claim");
  render(<App />);

  expect(screen.getByRole("button", { name: "Example Fund, switch workspace" }).querySelector("img")?.getAttribute("src"))
    .toBe("/budget-allocations-logo.png");
  expect(screen.getByRole("region", { name: "Claim timeline" }).querySelector('[aria-current="step"]')?.textContent)
    .toContain("update the claim and reply to the treasurer’s message.");
  expect(screen.getByRole("link", { name: "Go to claim messages" }).getAttribute("href")).toBe("#claim-messages");
  fireEvent.change(screen.getByRole("textbox", { name: "Brief explanation" }), { target: { value: "Updated expense" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Here are the details." } });
  const reply = screen.getByRole("button", { name: "Send reply" });
  expect(reply.hasAttribute("disabled")).toBe(true);
  const replyForm = reply.closest("form");
  if (!replyForm) throw new Error("Expected the reply form to be present.");
  fireEvent.submit(replyForm);
  expect(sendMessage).not.toHaveBeenCalled();

  const draftForm = screen.getByRole("textbox", { name: "Brief explanation" }).closest("form");
  if (!draftForm) throw new Error("Expected the expense form to be present.");
  fireEvent.submit(draftForm);
  await waitFor(() => expect(reply.hasAttribute("disabled")).toBe(false));
  expect(saveDraft).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ description: "Updated expense" }) }));

  fireEvent.click(reply);
  await waitFor(() => expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
    fundId: "test-fund", id: "test-claim", kind: "reply", text: "Here are the details.",
  }));
});
