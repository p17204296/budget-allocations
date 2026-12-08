import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import { budgetWorkspace, getOpeningWorkspace } from "../src/lib/workspaces";

const modules = import.meta.glob("../convex/**/*.ts");
const paginationOpts = { cursor: null, numItems: 16 };

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const fixture = await t.run(async (ctx) => {
    const member = await ctx.db.insert("users", {});
    const personal = await ctx.db.insert("users", {});
    const guest = await ctx.db.insert("users", { isAnonymous: true });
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
