import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { proposedFundRules } from "../convex/constitutionRules";
import { londonMidnight } from "../convex/lib/londonCalendar";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const now = Date.UTC(2026, 4, 15, 12);
const paginationOpts = { cursor: null, numItems: 16 };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { adminId, memberId, inviteeId, outsiderId } = await t.run(async (ctx) => ({
    adminId: await ctx.db.insert("users", { email: "contributions-admin@example.test", name: "Test treasurer" }),
    memberId: await ctx.db.insert("users", { email: "contributions-member@example.test" }),
    inviteeId: await ctx.db.insert("users", { email: "contributions-invitee@example.test" }),
    outsiderId: await ctx.db.insert("users", { email: "contributions-outsider@example.test" }),
  }));
  const signIn = (id: Id<"users">) => t.withIdentity({ subject: `${id}|session` });
  const admin = signIn(adminId);
  const member = signIn(memberId);
  const invitee = signIn(inviteeId);
  const outsider = signIn(outsiderId);
  const fund = { key: "test-contributions", name: "Test Fund", shortName: "Fund", approvalReference: "Test bootstrap" };
  const fundId = await t.mutation(internal.fundMembership.bootstrap, { ...fund, userId: adminId, authorizedBy: adminId });
  const otherFundId = await t.mutation(internal.fundMembership.bootstrap, { ...fund, key: "other-contributions", userId: outsiderId, authorizedBy: outsiderId });
  const initialVersion = await t.mutation(internal.fundConstitution.publish, {
    fundId, publishedBy: adminId, summary: "Test constitution", text: "Synthetic initial rules", approvalReference: "Test approval", effectiveAt: now,
  });
  const addMember = (userId: Id<"users">) => t.run((ctx) => ctx.db.insert("fundMemberships", { fundId, userId, status: "active", roles: [] }));
  const membershipId = await addMember(memberId);
  const adminMembershipId = await t.run(async (ctx) => {
    const membership = await ctx.db.query("fundMemberships").withIndex("by_fund_and_user", (q) =>
      q.eq("fundId", fundId).eq("userId", adminId)).unique();
    if (!membership) throw new Error("Missing test administrator");
    await ctx.db.patch("fundMemberships", membership._id, { roles: ["administrator", "treasurer"] });
    await ctx.db.insert("fundInvites", { fundId, email: "contributions-invitee@example.test", tokenDigest: "synthetic-pending-invitation",
      createdBy: adminId, expiresAt: Date.UTC(2026, 10, 1), delivery: "sent" });
    return membership._id;
  });
  const start = () => admin.mutation(api.fundContributions.start, { fundId, firstMonth: "2026-06", approvalReference: "Test launch" });
  const rows = (id = membershipId) => t.run((ctx) => ctx.db.query("fundContributionObligations")
    .withIndex("by_membership_and_month", (q) => q.eq("membershipId", id)).take(20));
  const flush = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const dispatch = async () => { await t.mutation(internal.fundContributionScheduler.dispatch, {}); await flush(); };
  return { t, admin, member, invitee, outsider, fundId, otherFundId, membershipId, adminMembershipId, initialVersion, start, rows, dispatch, flush, addMember };
}

describe("monthly contribution scheduling", () => {
  it("runs at the start of the London month in summer and stays idempotent under parallel retries", async () => {
    const { t, admin, member, invitee, fundId, start, rows, dispatch, flush, initialVersion } = await setup();
    const id = await start();
    expect(await start()).toEqual(id);
    vi.setSystemTime(Date.UTC(2026, 4, 31, 22, 59, 59));
    await dispatch();
    expect(await rows()).toEqual([]);
    vi.setSystemTime(Date.UTC(2026, 4, 31, 23));
    await Promise.all(Array.from({ length: 4 }, () => t.mutation(internal.fundContributionScheduler.process, { programId: id })));
    await flush();
    await dispatch();
    expect(await rows()).toMatchObject([{
      month: "2026-06", dueAt: Date.UTC(2026, 4, 31, 23), originalPence: 4000, amountPence: 4000, versionId: initialVersion,
    }]);
    expect(londonMidnight("2027-01-01")).toBe(Date.UTC(2027, 0, 1));
    expect(await admin.query(api.fundContributions.summary, { fundId })).toMatchObject({ scheduledPence: 8000, nextMonth: "2026-07" });
    expect((await member.query(api.fundContributions.list, { fundId, paginationOpts })).page).toHaveLength(1);
    expect(await invitee.query(api.fundContributions.summary, { fundId })).toBeNull();
  });

  it("catches up missed months using the membership and contribution rate effective at each start of month", async () => {
    const { t, admin, fundId, membershipId, adminMembershipId, start, rows, dispatch, addMember } = await setup();
    await start();
    const draft = await admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: null, data: {
      summary: "Synthetic rate change", text: "Synthetic constitution", changes: "Contribution rate changes to £43.25.",
      effective: { kind: "date", day: "2026-07-01" }, rules: { ...proposedFundRules, monthlyContributionPence: 4325 }, requiresAgreement: false,
    } });
    const newVersion = await admin.mutation(api.fundConstitutionAdmin.publish, { fundId, expected: draft, approvalReference: "Test rate approval" });
    vi.setSystemTime(Date.UTC(2026, 5, 14));
    const lateUser = await t.run((ctx) => ctx.db.insert("users", { email: "joins-later@example.test" }));
    const lateMember = await addMember(lateUser);
    await admin.mutation(api.fundMembership.change, { fundId, membershipId, reason: "Synthetic review", change: { kind: "suspend" } });
    vi.setSystemTime(Date.UTC(2026, 6, 8));
    await dispatch();
    expect(await rows()).toMatchObject([{ month: "2026-06", amountPence: 4000 }]);
    expect(await rows(lateMember)).toMatchObject([{ month: "2026-07", amountPence: 4325, versionId: newVersion.id }]);
    expect(await rows(adminMembershipId)).toMatchObject([{ month: "2026-06", amountPence: 4000 }, { month: "2026-07", amountPence: 4325 }]);
    expect(await admin.query(api.fundContributions.summary, { fundId })).toMatchObject({ scheduledPence: 16650 });
  });

  it("paginates memberships and applies approved pauses and restarts by effective month", async () => {
    const { t, admin, fundId, membershipId, start, dispatch, rows } = await setup();
    await start();
    await t.run(async (ctx) => {
      for (let n = 0; n < 34; n += 1) {
        const userId = await ctx.db.insert("users", {});
        await ctx.db.insert("fundMemberships", { fundId, userId, roles: [], status: "active" });
      }
    });
    const schedule = { fundId, membershipId, approvalReference: "Synthetic approval" };
    await admin.mutation(api.fundContributions.changeSchedule, { ...schedule, month: "2026-06", included: false });
    await admin.mutation(api.fundContributions.changeSchedule, { ...schedule, month: "2026-07", included: true });
    vi.setSystemTime(Date.UTC(2026, 6, 4));
    await dispatch();
    await dispatch();
    expect(await rows()).toMatchObject([{ month: "2026-07", amountPence: 4000 }]);
    expect(await admin.query(api.fundContributions.summary, { fundId })).toMatchObject({ scheduledPence: (35 + 36) * 4000, nextMonth: "2026-08" });
    expect((await admin.query(api.fundContributions.scheduleChanges, { fundId, membershipId, paginationOpts })).page)
      .toMatchObject([{ month: "2026-07", included: true }, { month: "2026-06", included: false }]);
  });

  it("keeps the first page's contribution rate after a constitution is published mid-run", async () => {
    const { t, admin, fundId, adminMembershipId, start, flush } = await setup();
    const version = await admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: null, data: {
      summary: "Test rate change", text: "Synthetic rules", changes: "Raise monthly contributions",
      effective: { kind: "date", day: "2026-05-28" }, rules: { ...proposedFundRules, monthlyContributionPence: 4325 }, requiresAgreement: false,
    } });
    const firstRules = await admin.mutation(api.fundConstitutionAdmin.publish, { fundId, expected: version, approvalReference: "Synthetic approval" });
    const programId = await start();
    const publisher = await t.run(async (ctx) => {
      for (let index = 0; index < 34; index++) {
        const userId = await ctx.db.insert("users", {});
        await ctx.db.insert("fundMemberships", { fundId, userId, roles: [], status: "active" });
      }
      return (await ctx.db.get("fundMemberships", adminMembershipId))?.userId;
    });
    if (!publisher) throw new Error("Missing test publisher.");
    vi.setSystemTime(Date.UTC(2026, 5, 5));
    await t.mutation(internal.fundContributionScheduler.process, { programId });
    await t.mutation(internal.fundConstitution.publish, {
      fundId, publishedBy: publisher, summary: "Backdated test version", text: "Different rules",
      approvalReference: "Synthetic approval", effectiveAt: Date.UTC(2026, 4, 31, 23),
    });
    await flush();
    const rows = await t.run((ctx) => ctx.db.query("fundContributionObligations").withIndex("by_fund_and_month", (q) =>
      q.eq("fundId", fundId).eq("month", "2026-06")).take(40));
    expect(rows).toHaveLength(36);
    expect(rows.every((row) => row.amountPence === 4325 && row.versionId === firstRules.id)).toBe(true);
  });

  it("applies a scoped correction with a revision check and leaves the original amount and audit intact", async () => {
    const { t, admin, member, outsider, fundId, otherFundId, membershipId, adminMembershipId, start, dispatch, rows } = await setup();
    await start();
    vi.setSystemTime(Date.UTC(2026, 5, 2));
    await dispatch();
    const correction = { fundId, membershipId, month: "2026-06", expectedRevision: 0, amountPence: 2000, reason: "Test approval for reduced amount" };
    await expect(member.mutation(api.fundContributions.correct, correction)).rejects.toThrow(/treasurer/);
    await expect(admin.mutation(api.fundContributions.changeSchedule, { fundId, membershipId, month: "2026-06", included: false, approvalReference: "Test" })).rejects.toThrow(/future/);
    await expect(outsider.mutation(api.fundContributions.correct, { ...correction, fundId: otherFundId })).rejects.toThrow(/treasurer/);
    expect((await member.query(api.fundContributions.list, { fundId, membershipId: adminMembershipId, paginationOpts })).page).toEqual([]);
    await admin.mutation(api.fundContributions.correct, correction);
    await expect(admin.mutation(api.fundContributions.correct, correction)).rejects.toThrow(/amount changed/);
    await admin.mutation(api.fundContributions.correct, { ...correction, expectedRevision: 1, amountPence: 0 });
    await dispatch();
    expect(await rows()).toMatchObject([{ originalPence: 4000, amountPence: 0, revision: 2 }]);
    expect(await admin.query(api.fundContributions.summary, { fundId })).toMatchObject({ scheduledPence: 4000 });
    expect((await admin.query(api.fundContributions.corrections, { fundId, membershipId, paginationOpts })).page).toMatchObject([
      { beforePence: 2000, afterPence: 0, reviewer: "Test treasurer" }, { beforePence: 4000, afterPence: 2000, reason: correction.reason },
    ]);
    expect((await member.query(api.fundContributions.corrections, { fundId, membershipId, paginationOpts })).page).toEqual([]);
    await t.run((ctx) => ctx.db.patch("fundMemberships", membershipId, { status: "former" }));
    expect((await member.query(api.fundContributions.list, { fundId, paginationOpts })).page).toEqual([]);
  });
});
