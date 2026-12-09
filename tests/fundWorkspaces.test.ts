import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { dashboardGreeting } from "../src/components/DashboardIdentity";
import { budgetWorkspace, getOpeningWorkspace } from "../src/lib/workspaces";

const modules = import.meta.glob("../convex/**/*.ts");
const paginationOpts = { cursor: null, numItems: 16 };

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const fixture = await t.run(async (ctx) => {
    const member = await ctx.db.insert("users", { email: "member@example.test" });
    const personal = await ctx.db.insert("users", { email: "other-member@example.test" });
    const guest = await ctx.db.insert("users", { email: "guest@example.test", isAnonymous: true });
    const treasurer = await ctx.db.insert("users", {});
    const administrator = await ctx.db.insert("users", {});
    const fundId = await ctx.db.insert("funds", { name: "Family Mutual Support Fund", shortName: "Family Support Fund" });
    const otherFundId = await ctx.db.insert("funds", { name: "Other fund", shortName: "Other fund" });
    const membership = await ctx.db.insert("fundMemberships", {
      fundId, userId: member, status: "active", roles: [],
    });
    await ctx.db.insert("fundMemberships", { fundId, userId: guest, status: "active", roles: [] });
    await ctx.db.insert("fundMemberships", { fundId, userId: treasurer, status: "active", roles: ["treasurer"] });
    await ctx.db.insert("fundMemberships", { fundId, userId: administrator, status: "active", roles: ["administrator"] });
    await ctx.db.insert("fundMemberships", { fundId: otherFundId, userId: personal, status: "active", roles: [] });
    await ctx.db.insert("userSettings", { userId: member, currency: "USD" });
    return { member, personal, guest, treasurer, administrator, fundId, otherFundId, membership };
  });
  return {
    t,
    member: t.withIdentity({ subject: `${fixture.member}|session` }),
    personal: t.withIdentity({ subject: `${fixture.personal}|session` }),
    guest: t.withIdentity({ subject: `${fixture.guest}|session` }),
    treasurer: t.withIdentity({ subject: `${fixture.treasurer}|session` }),
    administrator: t.withIdentity({ subject: `${fixture.administrator}|session` }),
    fundId: fixture.fundId,
    otherFundId: fixture.otherFundId,
    membership: fixture.membership,
    fundWorkspace: { kind: "fund", fundId: fixture.fundId } as const,
  };
}

describe("fund workspace access", () => {
  it("uses a plain greeting for accounts without a display name", () => {
    const account = { email: "member@example.test", name: undefined };
    expect(dashboardGreeting(account)).toBe("Welcome");
    expect(dashboardGreeting({ name: "   " })).toBe("Welcome");
    expect(dashboardGreeting({ name: "  Maya Demo  " })).toBe("Welcome, Maya Demo");
  });

  it("lets account holders manage only their own display name", async () => {
    const { t, member, personal, guest, fundId } = await setup();
    expect(await member.query(api.auth.loggedInUser, {})).not.toHaveProperty("name");
    for (const account of [t, guest]) {
      await expect(account.mutation(api.settings.updateName, { name: "Other user" })).rejects.toThrow(/sign in/i);
    }
    await expect(member.mutation(api.settings.updateName, { name: "A\nB" })).rejects.toThrow(/one line/);
    await expect(member.mutation(api.settings.updateName, { name: "A".repeat(81) })).rejects.toThrow(/80 characters/);
    expect(await member.mutation(api.settings.updateName, { name: "  Maya Demo  " })).toBe("Maya Demo");
    expect(await member.query(api.auth.loggedInUser, {})).toMatchObject({ name: "Maya Demo" });
    expect(await personal.query(api.auth.loggedInUser, {})).not.toHaveProperty("name");
    expect((await member.query(api.fundMembership.directory, { fundId, paginationOpts })).page)
      .toContainEqual(expect.objectContaining({ name: "Maya Demo", isCurrentUser: true }));
    expect(await member.mutation(api.settings.updateName, { name: "" })).toBe("");
    expect(await member.query(api.auth.loggedInUser, {})).not.toHaveProperty("name");
  });

  it("lists and returns only the current regular account's active funds", async () => {
    const { t, member, personal, guest, treasurer, administrator, fundId, otherFundId } = await setup();
    for (const account of [t, guest, personal]) {
      const { page } = await account.query(api.workspaces.listFunds, { paginationOpts });
      expect(page.map((fund) => fund.fundId)).toEqual(account === personal ? [otherFundId] : []);
      expect(await account.query(api.workspaces.getFundHome, { fundId })).toBeNull();
    }
    for (const account of [member, treasurer, administrator]) {
      const { page } = await account.query(api.workspaces.listFunds, { paginationOpts });
      expect(page.map((fund) => fund.fundId)).toEqual([fundId]);
      expect(await account.query(api.workspaces.getFundHome, { fundId })).toEqual(page[0]);
      expect(await account.query(api.workspaces.getFundHome, { fundId: otherFundId })).toBeNull();
      expect(await account.query(api.workspaces.getFundHome, { fundId: "unknown" })).toBeNull();
    }
  });

  it("returns the viewer's current roles for the selected fund only", async () => {
    const { t, member, personal, guest, treasurer, administrator, fundId, otherFundId } = await setup();
    expect(await member.query(api.fundDashboard.home, { fundId })).toMatchObject({ viewer: { roles: [] } });
    expect(await treasurer.query(api.fundDashboard.home, { fundId })).toMatchObject({ viewer: { roles: ["treasurer"] } });
    expect(await administrator.query(api.fundDashboard.home, { fundId })).toMatchObject({ viewer: { roles: ["administrator"] } });
    expect(await personal.query(api.fundDashboard.home, { fundId: otherFundId })).toMatchObject({ viewer: { roles: [] } });
    for (const account of [t, guest, personal]) {
      expect(await account.query(api.fundDashboard.home, { fundId })).toBeNull();
    }

    const { page } = await administrator.query(api.fundMembership.list, { fundId, paginationOpts });
    const membershipId = page.find((entry) => entry.roles.includes("treasurer"))?.id;
    if (!membershipId) throw new Error("Expected an active treasurer.");
    await administrator.mutation(api.fundMembership.change, {
      fundId, membershipId, reason: "Add a second administrator", change: { kind: "roles", roles: ["administrator", "treasurer"] },
    });
    expect(await treasurer.query(api.fundDashboard.home, { fundId })).toMatchObject({
      viewer: { roles: ["administrator", "treasurer"] },
    });
    await administrator.mutation(api.fundMembership.change, { fundId, membershipId, reason: "Revoke access", change: { kind: "suspend" } });
    expect(await treasurer.query(api.fundDashboard.home, { fundId })).toBeNull();
  });

  it("shows active fund members and roles without disclosing contact details", async () => {
    const { t, member, personal, guest, administrator, fundId, otherFundId, membership } = await setup();
    const directory = { fundId, paginationOpts };
    const before = await member.query(api.fundMembership.directory, directory);
    expect(before.page).toHaveLength(3);
    expect(before.page).toContainEqual({ id: membership, name: "Fund member", roles: [], isCurrentUser: true });
    expect(before.page).toContainEqual(expect.objectContaining({ roles: ["administrator"] }));
    for (const entry of before.page) expect(entry).not.toHaveProperty("email");
    for (const account of [t, guest, personal]) {
      expect((await account.query(api.fundMembership.directory, directory)).page).toEqual([]);
    }
    expect((await personal.query(api.fundMembership.directory, { ...directory, fundId: otherFundId })).page).toHaveLength(1);

    await administrator.mutation(api.fundMembership.change, {
      fundId, membershipId: membership, reason: "Revoke directory access", change: { kind: "suspend" },
    });
    expect((await member.query(api.fundMembership.directory, directory)).page).toEqual([]);
    expect((await administrator.query(api.fundMembership.directory, directory)).page.some((entry) => entry.id === membership)).toBe(false);
  });

  it.each(["suspended", "former"] as const)("revokes reads and writes when membership becomes %s", async (status) => {
    const { t, member, fundId, fundWorkspace, membership } = await setup();
    await member.mutation(api.workspaces.setOpeningWorkspace, { workspace: fundWorkspace });
    await member.mutation(api.workspaces.recordOpenedWorkspace, { workspace: fundWorkspace });
    await t.run(async (ctx) => { await ctx.db.patch("fundMemberships", membership, { status }); });

    const { page } = await member.query(api.workspaces.listFunds, { paginationOpts });
    const settings = await member.query(api.workspaces.getOpeningSettings);
    expect(page).toEqual([]);
    expect(await member.query(api.workspaces.getFundHome, { fundId })).toBeNull();
    await expect(member.mutation(api.workspaces.recordOpenedWorkspace, { workspace: fundWorkspace })).rejects.toThrow();
    await expect(member.mutation(api.workspaces.setOpeningWorkspace, { workspace: fundWorkspace })).rejects.toThrow();
    expect(getOpeningWorkspace(page, settings)).toEqual(budgetWorkspace);
  });
});

describe("creating a family fund", () => {
  it("opens the new fund as its first administrator and keeps the creator's pinned preference", async () => {
    const { t, member, personal, guest, fundId } = await setup();
    const args = { name: "  Saturday Family Fund  " };
    for (const account of [t, guest]) {
      expect(await account.query(api.fundMembership.creationStatus)).toBeNull();
      await expect(account.mutation(api.fundMembership.create, args)).rejects.toThrow(/regular account/);
    }
    await expect(member.mutation(api.fundMembership.create, { name: "  " })).rejects.toThrow(/fund name/);
    expect(await member.query(api.fundMembership.creationStatus)).toEqual({ kind: "available" });
    await member.mutation(api.workspaces.setOpeningWorkspace, { workspace: budgetWorkspace });

    const createdId = await member.mutation(api.fundMembership.create, args);

    expect(await member.query(api.fundMembership.creationStatus)).toEqual({ kind: "created", fundId: createdId });
    expect(await member.query(api.workspaces.getFundHome, { fundId: createdId })).toMatchObject({ name: "Saturday Family Fund" });
    const { page } = await member.query(api.fundMembership.list, { fundId: createdId, paginationOpts });
    expect(page).toEqual([expect.objectContaining({ status: "active", roles: ["administrator"], isCurrentUser: true })]);
    expect(await member.query(api.fundMembership.canManage, { fundId })).toBe(false);
    expect(await personal.query(api.workspaces.getFundHome, { fundId: createdId })).toBeNull();
    expect(await personal.query(api.fundMembership.creationStatus)).toEqual({ kind: "available" });
    expect(await member.query(api.workspaces.getOpeningSettings)).toEqual({
      openingWorkspace: budgetWorkspace, lastWorkspace: { kind: "fund", fundId: createdId },
    });
    const { page: audit } = await member.query(api.fundDashboard.audit, { fundId: createdId, paginationOpts });
    expect(audit).toEqual([expect.objectContaining({ action: "fundCreated", resource: createdId })]);
  });

  it("enforces the limit across simultaneous requests and keeps other memberships available", async () => {
    const { member, fundId } = await setup();

    const results = await Promise.allSettled([
      member.mutation(api.fundMembership.create, { name: "First fund" }),
      member.mutation(api.fundMembership.create, { name: "Second fund" }),
    ]);
    const successful = results.filter((result) => result.status === "fulfilled");
    expect(successful).toHaveLength(1);
    const [created] = successful;
    if (!created) throw new Error("Expected one successfully created fund.");
    await expect(member.mutation(api.fundMembership.create, { name: "Third fund" })).rejects.toThrow(/already created/);
    const { page } = await member.query(api.workspaces.listFunds, { paginationOpts });
    expect(page.map((fund) => fund.fundId)).toEqual(expect.arrayContaining([fundId, created.value]));
    expect(page).toHaveLength(2);
  });
});

describe("opening workspace", () => {
  it("uses an eligible explicit preference, then last opened, and keeps both private", async () => {
    const { t, member, personal, guest, fundWorkspace, otherFundId } = await setup();
    const { page } = await member.query(api.workspaces.listFunds, { paginationOpts });
    const empty = { openingWorkspace: null, lastWorkspace: null };
    expect(getOpeningWorkspace(page, await member.query(api.workspaces.getOpeningSettings))).toBeNull();
    expect(getOpeningWorkspace([], empty)).toEqual(budgetWorkspace);

    await member.mutation(api.workspaces.setOpeningWorkspace, { workspace: fundWorkspace });
    await member.mutation(api.workspaces.recordOpenedWorkspace, { workspace: budgetWorkspace });
    const pinned = await member.query(api.workspaces.getOpeningSettings);
    expect(pinned).toEqual({ openingWorkspace: fundWorkspace, lastWorkspace: budgetWorkspace });
    expect(getOpeningWorkspace(page, pinned)).toEqual(fundWorkspace);
    expect(getOpeningWorkspace(page, { openingWorkspace: { kind: "fund", fundId: otherFundId }, lastWorkspace: fundWorkspace })).toEqual(fundWorkspace);
    expect(await personal.query(api.workspaces.getOpeningSettings)).toEqual(empty);

    await member.mutation(api.workspaces.setOpeningWorkspace, { workspace: null });
    expect(getOpeningWorkspace(page, await member.query(api.workspaces.getOpeningSettings))).toEqual(budgetWorkspace);
    expect(await member.query(api.settings.getUserSettings)).toEqual({ currency: "USD" });
    for (const account of [t, personal, guest]) {
      await expect(account.mutation(api.workspaces.setOpeningWorkspace, { workspace: fundWorkspace })).rejects.toThrow();
    }
  });
});
