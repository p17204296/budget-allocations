import { convexTest } from "convex-test";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { proposedFundRules, type ConstitutionRules } from "../convex/constitutionRules";
import { yesThreshold } from "../convex/lib/fundEligibility";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const base = Date.UTC(2026, 11, 20, 12);
const now = Date.UTC(2027, 3, 10, 12);
const page = { cursor: null, numItems: 10 };
const bytes = new TextEncoder().encode("%PDF-1.7\nSynthetic fixture").buffer;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(base);
  vi.stubEnv("FUND_MONTHLY_EMAIL_ENABLED", "0");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup(unanimousOverrides?: ConstitutionRules["unanimousOverrides"]) {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const identities = await t.run(async (ctx) => ({
    adminId: await ctx.db.insert("users", { email: "operations-admin@example.test", name: "Synthetic administrator" }),
    secondId: await ctx.db.insert("users", { email: "operations-second@example.test" }),
    ownerId: await ctx.db.insert("users", { email: "operations-owner@example.test" }),
    voterId: await ctx.db.insert("users", { email: "operations-voter@example.test" }),
    outsiderId: await ctx.db.insert("users", { email: "operations-outsider@example.test" }),
  }));
  const { adminId, secondId, ownerId, voterId, outsiderId } = identities;
  const signIn = (id: Id<"users">) => t.withIdentity({ subject: `${id}|synthetic-session` });
  const admin = signIn(adminId);
  const second = signIn(secondId);
  const owner = signIn(ownerId);
  const voter = signIn(voterId);
  const outsider = signIn(outsiderId);
  const fundId = await t.mutation(internal.fundMembership.bootstrap, {
    key: "operations-fund", name: "Synthetic test fund", shortName: "Test fund", userId: adminId, authorizedBy: adminId, approvalReference: "Synthetic approval",
  });
  const members = await t.run(async (ctx) => {
    const administrator = await ctx.db.query("fundMemberships").withIndex("by_fund_and_user", (q) =>
      q.eq("fundId", fundId).eq("userId", adminId)).unique();
    if (!administrator) throw new Error("Expected a bootstrap administrator");
    await ctx.db.patch("fundMemberships", administrator._id, { roles: ["administrator", "treasurer"] });
    return {
      admin: administrator._id,
      owner: await ctx.db.insert("fundMemberships", { fundId, userId: ownerId, status: "active", roles: [] }),
      second: await ctx.db.insert("fundMemberships", { fundId, userId: secondId, status: "active", roles: ["treasurer"] }),
      voter: await ctx.db.insert("fundMemberships", { fundId, userId: voterId, status: "active", roles: [] }),
    };
  });
  const versionId = await t.mutation(internal.fundConstitution.publish, {
    fundId, publishedBy: adminId, effectiveAt: base, summary: "Synthetic rules", text: "Synthetic fund rules.", approvalReference: "Test approval",
  });
  if (unanimousOverrides) {
    await t.run((ctx) => ctx.db.patch("constitutionVersions", versionId, { rules: { ...proposedFundRules, unanimousOverrides } }));
  }
  const accept = (who: typeof owner, version = versionId) => who.mutation(api.fundConstitution.acceptVersion, {
    fundId, versionId: version, fullName: "Synthetic member", agreed: true,
  });
  await Promise.all([accept(admin), accept(second), accept(owner)]);
  await admin.mutation(api.fundContributions.start, { fundId, firstMonth: "2027-01", approvalReference: "Synthetic launch" });
  vi.setSystemTime(now);
  await t.mutation(internal.fundContributionScheduler.dispatch, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const check = (bankPence = 60000, day = "2027-04-09", reason = "Synthetic statement") =>
    admin.mutation(api.fundLedger.checkBank, { fundId, bankPence, day, reason });
  const newClaim = async () => {
    const id = await owner.mutation(api.fundClaims.openDraft, { fundId });
    const ref = { fundId, id };
    await owner.mutation(api.fundClaims.saveDraft, { ...ref, revision: 0,
      details: { category: "repairs", expenseDate: "2027-04-08", description: "Private synthetic expense", totalPence: 60000, requestedPence: 20000 } });
    const evidence = await owner.action(api.fundClaimFiles.upload, { ...ref, filename: "private-expense.pdf", bytes });
    await owner.mutation(api.fundClaims.submit, { ...ref, revision: 1, confirmedSharing: true });
    return { ref, evidence };
  };
  const openVote = async (ref: { fundId: Id<"funds">; id: Id<"fundClaims"> }, amountPence = 8000) => ({
    fundId, voteId: await admin.mutation(api.fundVotes.start, { ...ref, amountPence, publicSummary: "Urgent repair" }),
  });
  return { t, fundId, admin, second, owner, voter, outsider, members, accept, check, newClaim, openVote };
}

describe("fund ledger", () => {
  it("shares monthly payment status only with eligible members when the administrator enables it", async () => {
    const { admin, owner, voter, outsider, second, fundId, members, check } = await setup();
    await check();
    const month = "2027-04";
    const ownerApril = (await owner.query(api.fundContributions.list, { fundId, paginationOpts: page })).page.find((obligation) => obligation.month === month);
    const voterApril = (await voter.query(api.fundContributions.list, { fundId, paginationOpts: page })).page.find((obligation) => obligation.month === month);
    if (!ownerApril || !voterApril) throw new Error("Expected April obligations.");
    await admin.mutation(api.fundLedger.recordReceipt, { fundId, membershipId: members.owner, day: "2027-04-10",
      reference: "April part payment", amountPence: 2000, allocations: [{ obligationId: ownerApril.id, amountPence: 2000 }] });
    await admin.mutation(api.fundLedger.recordReceipt, { fundId, membershipId: members.voter, day: "2027-04-10",
      reference: "April full payment", amountPence: 4000, allocations: [{ obligationId: voterApril.id, amountPence: 4000 }] });
    const args = { fundId, month, paginationOpts: page };
    expect((await admin.query(api.fundContributions.monthRoster, { ...args, payment: "paid" })).page)
      .toMatchObject([{ membershipId: members.voter, duePence: 4000, paidPence: 4000 }]);
    expect((await admin.query(api.fundContributions.monthRoster, { ...args, payment: "outstanding" })).page)
      .toContainEqual(expect.objectContaining({ membershipId: members.owner, duePence: 4000, paidPence: 2000 }));
    for (const viewer of [owner, outsider]) {
      expect((await viewer.query(api.fundContributions.monthRoster, { ...args, payment: "all" })).page).toEqual([]);
    }
    expect(await owner.query(api.fundContributions.summary, { fundId })).toMatchObject({ canViewRoster: false, paymentVisibility: "treasurers" });
    for (const viewer of [owner, second, outsider]) {
      await expect(viewer.mutation(api.fundContributions.setPaymentVisibility, { fundId, visibility: "members" })).rejects.toThrow(/administrator/i);
    }
    await admin.mutation(api.fundContributions.setPaymentVisibility, { fundId, visibility: "members" });
    expect(await owner.query(api.fundContributions.summary, { fundId })).toMatchObject({ canViewRoster: true, canManage: false });
    expect((await owner.query(api.fundContributions.monthRoster, { ...args, payment: "paid" })).page).toEqual([
      { id: voterApril.id, membershipId: members.voter, name: "Fund member", duePence: 4000, paidPence: 4000 },
    ]);
    expect((await outsider.query(api.fundContributions.monthRoster, { ...args, payment: "all" })).page).toEqual([]);
    expect((await owner.query(api.fundLedger.receipts, { fundId, paginationOpts: page })).page).toEqual([]);
    expect((await owner.query(api.fundContributions.list, { fundId, membershipId: members.voter, paginationOpts: page })).page).toEqual([]);
    await admin.mutation(api.fundMembership.change, { fundId, membershipId: members.voter, reason: "Synthetic suspension", change: { kind: "suspend" } });
    expect((await voter.query(api.fundContributions.monthRoster, { ...args, payment: "all" })).page).toEqual([]);
    expect((await owner.query(api.fundContributions.monthRoster, { ...args, payment: "paid" })).page).toEqual([]);
    expect((await second.query(api.fundContributions.monthRoster, { ...args, payment: "paid" })).page).toHaveLength(1);
    await admin.mutation(api.fundContributions.setPaymentVisibility, { fundId, visibility: "treasurers" });
    expect((await owner.query(api.fundContributions.monthRoster, { ...args, payment: "all" })).page).toEqual([]);
  });

  it("uses the ledger closing date, allocates partial and late receipts, and preserves originals through a reversal", async () => {
    const { admin, owner, fundId, members, check } = await setup();
    expect(await check()).toBe(await check());
    const before = await owner.query(api.fundDashboard.home, { fundId });
    const obligations = await owner.query(api.fundContributions.list, { fundId, paginationOpts: page });
    const march = obligations.page.find((item) => item.month === "2027-03");
    const april = obligations.page.find((item) => item.month === "2027-04");
    if (!march || !april) throw new Error("Missing contribution test fixture.");
    const input = { fundId, membershipId: members.owner, day: "2027-04-10", reference: "synthetic-123", amountPence: 5000,
      allocations: [{ obligationId: march.id, amountPence: 2000 }, { obligationId: april.id, amountPence: 2500 }] };
    const receiptId = await admin.mutation(api.fundLedger.recordReceipt, input);
    await expect(admin.mutation(api.fundLedger.recordReceipt, { ...input, reference: " SYNTHETIC-123 " })).rejects.toThrow(/already recorded/);
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ cashPence: 65000, forecastPence: before?.forecastPence });
    expect((await admin.query(api.fundLedger.receipts, { fundId, paginationOpts: page })).page[0]).toMatchObject({ unappliedPence: 500 });
    await check(60000, "2027-04-09", "Checked earlier closing date");
    expect((await admin.query(api.fundLedger.checks, { fundId, paginationOpts: page })).page[0]).toMatchObject({ ledgerPence: 60000 });
    await check(64000, "2027-04-10", "Synthetic discrepancy");
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ bankCheckNeeded: true });
    await admin.mutation(api.fundLedger.reverseReceipt, { fundId, receiptId, day: "2027-04-10", reason: "Synthetic reversal" });
    await check(60000, "2027-04-10", "Checked after reversal");
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ cashPence: 60000, bankCheckNeeded: false });
    expect((await owner.query(api.fundContributions.list, { fundId, paginationOpts: page })).page.every((item) => item.paidPence === 0)).toBe(true);
    expect((await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page })).page.map((item) => item.kind))
      .toEqual(["receiptReversal", "receipt", "opening"]);
    expect((await owner.query(api.fundLedger.receipts, { fundId, paginationOpts: page })).page).toEqual([]);
    const correction = { fundId, receiptId, membershipId: members.voter, allocations: [] };
    await expect(owner.mutation(api.fundLedger.replaceReceipt, correction)).rejects.toThrow(/treasurer/i);
    const replacement = await admin.mutation(api.fundLedger.replaceReceipt, correction);
    await expect(admin.mutation(api.fundLedger.replaceReceipt, correction)).rejects.toThrow(/without a replacement/);
    await expect(admin.mutation(api.fundLedger.recordReceipt, input)).rejects.toThrow(/already recorded/);
    expect((await admin.query(api.fundLedger.receipts, { fundId, paginationOpts: page })).page).toMatchObject([
      { id: replacement, membershipId: members.voter, reference: input.reference, amountPence: 5000, reversed: false },
      { id: receiptId, replaced: true, reversed: true },
    ]);
  });

  it("compares historical cash across year end and preserves the original monthly report after later corrections", async () => {
    const { t, admin, owner, outsider, fundId, members, check } = await setup();
    await check(12000, "2026-12-31");
    await admin.mutation(api.fundLedger.recordReceipt, { fundId, membershipId: members.owner, day: "2027-01-05",
      reference: "January synthetic payment", amountPence: 4000, allocations: [] });
    const account = await t.run((ctx) => ctx.db.query("fundLedgerAccounts").withIndex("by_fund", (q) => q.eq("fundId", fundId)).unique());
    if (!account) throw new Error("Missing account.");
    await t.mutation(internal.fundReports.closeMonth, { accountId: account._id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const january = { fundId, month: "2027-01" };
    expect(await owner.query(api.fundReports.read, january)).toMatchObject({ duePence: 16000, closingPence: 16000, receivedPence: 4000 });
    expect(await outsider.query(api.fundReports.read, january)).toBeNull();
    await admin.mutation(api.fundLedger.recordReceipt, { fundId, membershipId: members.owner, day: "2027-01-12",
      reference: "Late January entry", amountPence: 2000, allocations: [] });
    expect(await owner.query(api.fundReports.read, january)).toMatchObject({ closingPence: 16000, receivedPence: 4000 });
  });

  it("queues one normal report delivery per member, enforces preview routing and records only signed provider callbacks", async () => {
    const { t, owner, fundId, members, check } = await setup();
    vi.stubEnv("FUND_MONTHLY_EMAIL_ENABLED", "1");
    vi.stubEnv("RESEND_API_KEY", "test-provider-key");
    vi.stubEnv("AUTH_EMAIL_FROM", "Preview <sender@example.test>");
    vi.stubEnv("APP_URL", "https://preview.example.test");
    vi.stubEnv("FUND_EMAIL_TEST_RECIPIENTS", "operations-owner@example.test");
    const secret = Buffer.from("synthetic monthly report signing secret");
    vi.stubEnv("FUND_AGREEMENT_WEBHOOK_SECRET", `whsec_${secret.toString("base64")}`);
    await check(60000, "2027-03-25");
    const account = await t.run(async (ctx) => {
      const ownerMembership = await ctx.db.get("fundMemberships", members.owner);
      if (!ownerMembership) throw new Error("Missing test member.");
      const memberConsent = await ctx.db.query("constitutionAcceptances").withIndex("by_fund_and_user", (q) =>
        q.eq("fundId", fundId).eq("userId", ownerMembership.userId)).first();
      if (!memberConsent) throw new Error("Missing test agreement.");
      await ctx.db.patch("constitutionAcceptances", memberConsent._id, { verifiedEmail: "operations-owner@example.test" });
      return ctx.db.query("fundLedgerAccounts").withIndex("by_fund", (q) => q.eq("fundId", fundId)).unique();
    });
    if (!account) throw new Error("Missing test ledger.");
    await t.mutation(internal.fundReports.closeMonth, { accountId: account._id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const report = await owner.query(api.fundReports.read, { fundId, month: "2027-03" });
    if (!report) throw new Error("Missing test report.");
    await t.mutation(internal.fundReports.queueRecipients, { reportId: report.id, cursor: null });
    const jobs = await t.run((ctx) => ctx.db.query("fundReportEmails").withIndex("by_report", (q) => q.eq("reportId", report.id)).take(10));
    expect(jobs).toHaveLength(4);
    const job = jobs.find((row) => row.membershipId === members.owner);
    const suppressed = jobs.find((row) => row.membershipId === members.admin);
    if (!job || !suppressed) throw new Error("Missing test delivery jobs.");
    expect(await t.mutation(internal.fundReports.lease, { id: suppressed._id })).toBeNull();
    expect(await t.mutation(internal.fundReports.lease, { id: job._id })).toMatchObject({ email: "operations-owner@example.test", attempt: 1 });
    expect(await t.mutation(internal.fundReports.lease, { id: job._id })).toBeNull();
    await t.mutation(internal.fundReports.finish, { id: job._id, attempt: 1, retryable: true });
    vi.stubEnv("APP_URL", "https://different.example.test");
    vi.stubEnv("AUTH_EMAIL_FROM", "Other Preview <other@example.test>");
    vi.setSystemTime(Date.now() + 2 * 60_000);
    expect(await t.mutation(internal.fundReports.lease, { id: job._id })).toMatchObject({
      attempt: 2, sender: "Preview <sender@example.test>", reportUrl: `https://preview.example.test/fund/${fundId}/reports/2027-03`,
    });
    await t.mutation(internal.fundReports.finish, { id: job._id, attempt: 2, retryable: true, needsReview: true });
    expect(await t.run((ctx) => ctx.db.get("fundReportEmails", job._id))).toMatchObject({ status: "reviewNeeded" });
    const messageId = "msg_synthetic_monthly";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = JSON.stringify({ type: "email.delivered", created_at: new Date().toISOString(), data: {
      email_id: "synthetic-monthly-delivery", tags: { fund_report_job: job._id },
    } });
    const signature = `v1,${createHmac("sha256", secret).update(`${messageId}.${timestamp}.${payload}`).digest("base64")}`;
    const callback = (value: string) => t.fetch("/resend/fund-agreements", { method: "POST", body: payload,
      headers: { "svix-id": messageId, "svix-timestamp": timestamp, "svix-signature": value } });
    expect((await callback("wrong-signature")).status).toBe(400);
    expect((await callback(signature)).status).toBe(200);
    expect(await t.run((ctx) => ctx.db.get("fundReportEmails", job._id))).toMatchObject({ status: "delivered" });
  });

  it("resumes a report recipient batch after mail configuration returns", async () => {
    const { t, fundId } = await setup();
    vi.stubEnv("FUND_MONTHLY_EMAIL_ENABLED", "1");
    vi.stubEnv("RESEND_API_KEY", "synthetic");
    vi.stubEnv("AUTH_EMAIL_FROM", "sender@example.test");
    vi.stubEnv("FUND_AGREEMENT_WEBHOOK_SECRET", "synthetic");
    vi.stubEnv("FUND_EMAIL_TEST_RECIPIENTS", "");
    vi.stubEnv("APP_URL", "https://preview.example.test");
    const reportId = await t.run(async (ctx) => {
      for (let index = 0; index < 30; index++) {
        const userId = await ctx.db.insert("users", { name: `Test member ${index}` });
        await ctx.db.insert("fundMemberships", { fundId, userId, status: "active", roles: [] });
      }
      return ctx.db.insert("fundMonthlyReports", { fundId, month: "2027-03", duePence: 0, receivedPence: 0, payoutPence: 0,
        closingPence: 60000, reservedPence: 0, recipientQueue: { cursor: null } });
    });
    const jobs = () => t.run((ctx) => ctx.db.query("fundReportEmails").withIndex("by_report", (q) => q.eq("reportId", reportId)).take(40));
    await t.mutation(internal.fundReports.queueRecipients, { reportId });
    expect(await jobs()).toHaveLength(32);
    vi.stubEnv("APP_URL", "invalid-url");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await jobs()).toHaveLength(32);
    vi.stubEnv("APP_URL", "https://preview.example.test");
    await t.mutation(internal.fundReports.dispatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await jobs()).toHaveLength(34);
    expect(await t.run((ctx) => ctx.db.get("fundMonthlyReports", reportId))).toMatchObject({ recipientsQueued: true });
  });
});

describe("fund voting and payouts", () => {
  it("lets a meeting administrator record a member’s claim, family approval and both treasurers’ checks from one account", async () => {
    const { t, admin, second, owner, voter, outsider, fundId, members, accept, check } = await setup();
    const organiserId = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { name: "Meeting organiser" });
      await ctx.db.insert("fundMemberships", { fundId, userId, status: "active", roles: ["administrator"] });
      return userId;
    });
    const organiser = t.withIdentity({ subject: `${organiserId}|synthetic-session` });
    await accept(voter);
    await check();
    const personalDraft = await owner.mutation(api.fundClaims.openDraft, { fundId });
    const open = { fundId, membershipId: members.owner, confirmedPermission: true };
    await expect(second.mutation(api.fundClaims.openOnBehalf, open)).rejects.toThrow(/administrator/i);
    await expect(organiser.mutation(api.fundClaims.openOnBehalf, { ...open, confirmedPermission: false })).rejects.toThrow(/asked you/);
    const id = await organiser.mutation(api.fundClaims.openOnBehalf, open);
    const claim = { id, fundId };
    expect(id).not.toBe(personalDraft);
    expect(await organiser.mutation(api.fundClaims.openOnBehalf, open)).toBe(id);
    expect(await owner.mutation(api.fundClaims.openDraft, { fundId })).toBe(personalDraft);
    expect(await organiser.query(api.fundClaims.read, { fundId, id: personalDraft })).toBeNull();
    expect(await outsider.query(api.fundClaims.read, claim)).toBeNull();
    expect((await organiser.query(api.fundClaims.list, { fundId, view: "meetingDrafts", paginationOpts: page })).page).toMatchObject([{ id }]);
    await organiser.mutation(api.fundClaims.saveDraft, { ...claim, revision: 0,
      details: { category: "repairs", expenseDate: "2027-04-08", description: "Synthetic repair details", totalPence: 60000, requestedPence: 9000 } });
    await organiser.action(api.fundClaimFiles.upload, { ...claim, filename: "estimate.pdf", bytes });
    await organiser.mutation(api.fundClaims.submit, { ...claim, revision: 1, confirmedSharing: true, shareRequesterName: true });
    expect(await owner.query(api.fundClaims.read, claim)).toMatchObject({ owner: true, shareRequesterName: false, status: "submitted" });

    const decision = { ...claim, amountPence: 8000, publicSummary: "Repair approved at family meeting", day: "2027-04-10",
      reference: "Synthetic meeting minutes", yes: 3, no: 0, attested: true };
    await expect(organiser.mutation(api.fundVotes.recordMeetingApproval, { ...decision, yes: 2 })).rejects.toThrow(/3 yes votes/);
    await expect(organiser.mutation(api.fundVotes.recordMeetingApproval, { ...decision, yes: 4 })).rejects.toThrow(/eligible members/);
    const voteId = await organiser.mutation(api.fundVotes.recordMeetingApproval, decision);
    expect(await organiser.mutation(api.fundVotes.recordMeetingApproval, decision)).toBe(voteId);
    expect(await voter.query(api.fundVotes.detail, claim)).toMatchObject({ meetingDay: decision.day, status: "passed", yes: 3, canVote: false, ballot: null });
    const shared = await voter.query(api.fundDashboard.claim, claim);
    expect(shared?.claimant).toBeUndefined();
    expect(shared?.progress.meetingActivity).toBeUndefined();
    expect(await voter.query(api.fundVotes.namedBallots, { fundId, voteId })).toBeNull();

    const payout = await organiser.query(api.fundPayouts.detail, claim);
    if (!payout) throw new Error("Expected a meeting payout.");
    await organiser.mutation(api.fundPayouts.releaseForReview, { fundId, payoutId: payout.id, onBehalf: members.admin, reason: "Review the meeting decision again" });
    const newVoteId = await organiser.mutation(api.fundVotes.recordMeetingApproval, { ...decision, replacingVoteId: voteId });
    expect(newVoteId).not.toBe(voteId);
    expect(await organiser.mutation(api.fundVotes.recordMeetingApproval, { ...decision, replacingVoteId: voteId })).toBe(newVoteId);
    const replacement = await organiser.query(api.fundPayouts.detail, claim);
    if (!replacement) throw new Error("Expected a new payout.");
    expect(replacement.id).not.toBe(payout.id);
    const ref = { payoutId: replacement.id, fundId };
    const preparation = { ...ref, payee: "Synthetic recipient", expectedReviewMode: "twoTreasurers" as const,
      meeting: { sender: members.admin, checker: members.second, attested: true } };
    await expect(organiser.mutation(api.fundPayouts.prepare, { ...preparation, meeting: { ...preparation.meeting, checker: members.admin } }))
      .rejects.toThrow(/different treasurer/);
    await expect(organiser.mutation(api.fundPayouts.prepare, { ...preparation, meeting: { ...preparation.meeting, sender: members.owner } }))
      .rejects.toThrow(/independent of the claim/);
    await expect(second.mutation(api.fundPayouts.prepare, preparation)).rejects.toThrow(/administrator/i);
    await organiser.mutation(api.fundPayouts.prepare, preparation);
    expect(await organiser.query(api.fundPayouts.detail, claim)).toMatchObject({ state: "authorised", meetingRecorder: true });
    const uploadProof = () => organiser.action(api.fundClaimFiles.upload, { ...claim, filename: "proof.pdf", bytes, purpose: "transfer" });
    const transfer = { ...ref, day: decision.day, reference: "MEETING-TEST-TRANSFER", amountPence: 8000, onBehalf: members.admin };
    await organiser.mutation(api.fundPayouts.recordTransfer, { ...transfer, proofId: await uploadProof() });
    await organiser.mutation(api.fundPayouts.uncertain, { ...ref, onBehalf: members.admin, reason: "Check whether the money left" });
    await organiser.mutation(api.fundPayouts.resolveNoTransfer, { ...ref, reviewedAttempt: 0, reviewedRevision: 1,
      onBehalf: members.second, confirmedOnBehalf: true, reason: "No settled debit on the bank statement" });
    expect((await owner.query(api.fundClaims.read, claim))?.progress.meetingActivity).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "approval", earlierAttempt: 1, recorder: "Meeting organiser" }),
      expect.objectContaining({ action: "transfer", earlierAttempt: 1, recorder: "Meeting organiser" }),
    ]));
    expect((await voter.query(api.fundDashboard.claim, claim))?.progress.meetingActivity).toBeUndefined();
    await organiser.mutation(api.fundPayouts.prepare, preparation);
    await organiser.mutation(api.fundPayouts.recordTransfer, { ...transfer, proofId: await uploadProof() });
    const confirmation = { ...ref, reviewedRevision: 2, onBehalf: members.second, confirmedOnBehalf: true };
    await expect(organiser.mutation(api.fundPayouts.confirm, { ...confirmation, onBehalf: members.admin })).rejects.toThrow(/did not send/);
    await expect(organiser.mutation(api.fundPayouts.confirm, { ...confirmation, confirmedOnBehalf: false })).rejects.toThrow(/checked the bank/);
    const entry = await organiser.mutation(api.fundPayouts.confirm, confirmation);
    expect(await organiser.mutation(api.fundPayouts.confirm, confirmation)).toBe(entry);
    const completed = await owner.query(api.fundClaims.read, claim);
    expect(completed?.status).toBe("paid");
    expect(completed?.progress.meetingActivity?.filter((item) => item.earlierAttempt === undefined)).toMatchObject([
      { action: "opened", recorder: "Meeting organiser", subject: "Synthetic member" },
      { action: "submitted", recorder: "Meeting organiser", subject: "Synthetic member" },
      { action: "decision", recorder: "Meeting organiser", subject: "Synthetic member" },
      { action: "preparation", recorder: "Meeting organiser", subject: "Synthetic administrator" },
      { action: "approval", recorder: "Meeting organiser", subject: "Synthetic member" },
      { action: "transfer", recorder: "Meeting organiser", subject: "Synthetic administrator" },
      { action: "paid", recorder: "Meeting organiser", subject: "Synthetic member" },
    ]);
    expect((await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page })).page.filter((item) => item.kind === "payout")).toHaveLength(1);
  });

  it("lets an administrator record a unanimous exception and finish a member-submitted claim at a meeting", async () => {
    const { t, admin, owner, voter, fundId, members, accept, check, newClaim, openVote } = await setup({ costShare: false, eventCap: true, memberCap: false });
    const organiserId = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { name: "Meeting organiser" });
      await ctx.db.insert("fundMemberships", { fundId, userId, status: "active", roles: ["administrator"] });
      return userId;
    });
    const organiser = t.withIdentity({ subject: `${organiserId}|synthetic-session` });
    await Promise.all([accept(voter), accept(organiser)]);
    await check(80000);
    const { ref } = await newClaim();
    expect((await organiser.query(api.fundClaims.list, { fundId, view: "meeting", paginationOpts: page })).page).toMatchObject([{ id: ref.id }]);
    expect(await organiser.query(api.fundClaims.read, ref)).toMatchObject({ meetingAdmin: true, meeting: false, canEditOnBehalf: false });
    expect(await organiser.query(api.fundVotes.review, ref)).toMatchObject({ maximum: 15000, exceptionMaximum: 20000 });
    const original = await openVote(ref);
    await voter.mutation(api.fundVotes.cast, { ...original, yes: true });
    const proposal = { ...ref, replacingVoteId: original.voteId, amountPence: 20000, publicSummary: "One-off urgent repair",
      day: "2027-04-10", reference: "Synthetic meeting minutes", yes: 4, no: 0, attested: true, amountException: true,
      exceptionReason: "Essential repair needed this week." };
    await expect(organiser.mutation(api.fundVotes.recordMeetingApproval, { ...proposal, replacingVoteId: undefined })).rejects.toThrow(/current proposal changed/);
    await expect(organiser.mutation(api.fundVotes.recordMeetingApproval, { ...proposal, yes: 3, no: 1 })).rejects.toThrow(/4 yes votes/);
    await expect(organiser.mutation(api.fundVotes.recordMeetingApproval, { ...proposal, amountPence: 20001 })).rejects.toThrow(/even with an exception/);
    expect(await voter.query(api.fundVotes.detail, ref)).toMatchObject({ status: "open", ballot: true });

    await organiser.mutation(api.fundVotes.recordMeetingApproval, proposal);
    expect(await voter.query(api.fundVotes.detail, ref)).toMatchObject({
      amountPence: 20000, status: "passed", yesRequired: 4, amountException: { normalMaximum: 15000, reason: proposal.exceptionReason },
    });
    expect((await owner.query(api.fundVotes.history, { ...ref, paginationOpts: page })).page)
      .toContainEqual(expect.objectContaining({ id: original.voteId, status: "closed", yes: 1 }));
    const payout = await organiser.query(api.fundPayouts.detail, ref);
    if (!payout) throw new Error("Expected an exception payout.");
    const payment = { fundId, payoutId: payout.id };
    await organiser.mutation(api.fundPayouts.prepare, { ...payment, payee: "Synthetic recipient",
      meeting: { sender: members.admin, checker: members.second, attested: true } });
    const proofId = await organiser.action(api.fundClaimFiles.upload, { ...ref, filename: "receipt.pdf", bytes, purpose: "transfer" });
    await organiser.mutation(api.fundPayouts.recordTransfer, { ...payment, reference: "Repairs", day: proposal.day,
      amountPence: 20000, proofId, onBehalf: members.admin });
    await organiser.mutation(api.fundPayouts.confirm, { ...payment, reviewedRevision: 1, onBehalf: members.second, confirmedOnBehalf: true });
    const paid = await owner.query(api.fundClaims.read, ref);
    expect(paid?.status).toBe("paid");
    expect(paid?.progress.meetingActivity?.map(({ action }) => action)).toEqual(["decision", "preparation", "approval", "transfer", "paid"]);
    expect((await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page })).page)
      .toContainEqual(expect.objectContaining({ kind: "payout", cashPence: -20000 }));
  });

  it("requires unanimous online approval above the normal cap and allows a fresh vote within the cap", async () => {
    const { admin, second, voter, fundId, accept, check, newClaim } = await setup({ costShare: false, eventCap: true, memberCap: false });
    await accept(voter);
    await check(68000);
    const { ref } = await newClaim();
    const proposal = { ...ref, amountPence: 17500, publicSummary: "One-off urgent repair" };
    await expect(admin.mutation(api.fundVotes.start, proposal)).rejects.toThrow(/requires unanimous approval/);
    await expect(admin.mutation(api.fundVotes.start, { ...proposal, amountException: true, amountPence: 18001,
      exceptionReason: "Essential repair needed this week." })).rejects.toThrow(/even with an exception/);
    const voteId = await admin.mutation(api.fundVotes.start, { ...proposal, amountException: true, exceptionReason: "Essential repair needed this week." });
    for (const who of [admin, second]) await who.mutation(api.fundVotes.cast, { fundId, voteId, yes: true });
    expect(await voter.query(api.fundVotes.detail, ref)).toMatchObject({ status: "open", yes: 2, yesRequired: 3 });
    await voter.mutation(api.fundVotes.cast, { fundId, voteId, yes: false });
    expect(await voter.query(api.fundVotes.detail, ref)).toMatchObject({ status: "declined" });
    expect(await admin.query(api.fundPayouts.detail, ref)).toBeNull();
    const next = await admin.mutation(api.fundVotes.start, { ...proposal, amountPence: 15000, reissueReason: "Use the normal fund limit." });
    for (const who of [admin, second]) await who.mutation(api.fundVotes.cast, { fundId, voteId: next, yes: true });
    expect(await admin.query(api.fundPayouts.detail, ref)).toMatchObject({ state: "reserved", amountPence: 15000 });
  });

  it("keeps unwaived caps in force even if every member would approve a higher amount", async () => {
    const { admin, accept, voter, newClaim, check } = await setup();
    await accept(voter);
    await check(80000);
    const { ref } = await newClaim();
    expect(await admin.query(api.fundVotes.review, ref)).toMatchObject({ maximum: 15000, exceptionMaximum: 15000 });
    await expect(admin.mutation(api.fundVotes.recordMeetingApproval, {
      ...ref, amountPence: 20000, amountException: true, exceptionReason: "One-off repair",
      publicSummary: "Urgent repair", day: "2027-04-10", reference: "Meeting note", yes: 3, no: 0, attested: true,
    })).rejects.toThrow(/even with an exception/);
  });

  it("allows a reused bank reference for separate payments and rejects duplicated transaction IDs or proof", async () => {
    const { admin, second, fundId, check, newClaim, openVote } = await setup();
    await check(90000);
    await admin.mutation(api.fundPayouts.setReviewMode, { fundId, mode: "oneTreasurer" });
    async function preparePayment() {
      const { ref } = await newClaim();
      const vote = await openVote(ref);
      for (const who of [admin, second]) await who.mutation(api.fundVotes.cast, { ...vote, yes: true });
      const payout = await admin.query(api.fundPayouts.detail, ref);
      if (!payout) throw new Error("Expected a payout.");
      const payment = { fundId, payoutId: payout.id };
      await admin.mutation(api.fundPayouts.prepare, { ...payment, payee: "Synthetic recipient", expectedReviewMode: "oneTreasurer" });
      return { ref, payment };
    }
    const transfer = { day: "2027-04-10", reference: "Family support", amountPence: 8000 };
    const first = await preparePayment();
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...first.ref, filename: "first.pdf", bytes, purpose: "transfer" });
    await admin.mutation(api.fundPayouts.recordTransfer, { ...first.payment, ...transfer, proofId, bankTransactionId: "Bank-ABC" });
    const confirmFirst = { ...first.payment, reviewedRevision: 1 };
    const firstEntry = await admin.mutation(api.fundPayouts.confirm, confirmFirst);
    expect(await admin.mutation(api.fundPayouts.confirm, confirmFirst)).toBe(firstEntry);
    const next = await preparePayment();
    const copiedProof = await admin.action(api.fundClaimFiles.upload, { ...next.ref, filename: "copied.pdf", bytes, purpose: "transfer" });
    await expect(admin.mutation(api.fundPayouts.recordTransfer, { ...next.payment, ...transfer, proofId: copiedProof }))
      .rejects.toThrow(/file is already used/);
    await expect(admin.mutation(api.fundPayouts.recordTransfer, { ...next.payment, ...transfer, proofId: copiedProof, bankTransactionId: "Bank-DEF" }))
      .rejects.toThrow(/file is already used/);
    const secondBytes = new TextEncoder().encode("%PDF-1.7\nAnother bank transfer proof").buffer;
    const secondProof = await admin.action(api.fundClaimFiles.upload, { ...next.ref, filename: "second.pdf", bytes: secondBytes, purpose: "transfer" });
    await expect(admin.mutation(api.fundPayouts.recordTransfer, { ...next.payment, ...transfer, proofId: secondProof, bankTransactionId: " bank-ABC " }))
      .rejects.toThrow(/transaction ID is already recorded/);
    await admin.mutation(api.fundPayouts.recordTransfer, { ...next.payment, ...transfer, proofId: secondProof });
    await admin.mutation(api.fundPayouts.confirm, { ...next.payment, reviewedRevision: 1 });
    const ledger = await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page });
    expect(ledger.page.filter(({ kind, reference }) => kind === "payout" && reference === transfer.reference)).toHaveLength(2);
  });

  it("gives the draft owner a live ceiling from the current rules without changing the saved draft", async () => {
    const { owner, admin, outsider, fundId, check } = await setup();
    const ref = { fundId, id: await owner.mutation(api.fundClaims.openDraft, { fundId }) };
    const args = { ...ref, category: "repairs" as const, totalPence: 60000 };
    expect(await owner.query(api.fundClaims.preview, args)).toMatchObject({ maximum: 0, reasons: ["Bank check needed."] });
    await check();
    expect(await owner.query(api.fundClaims.preview, args)).toMatchObject({
      maximum: 10000, costShare: 45000, expenseSharePercent: 75, cashAboveReserve: 10000, minimumReserve: 50000,
      cashBeforeCommitments: 60000, otherCommitments: 0, version: 1, exception: false,
    });
    expect(await owner.query(api.fundClaims.preview, { ...args, totalPence: 10001 })).toMatchObject({ maximum: 7500 });
    expect(await owner.query(api.fundClaims.preview, { ...args, category: "urgentTravel" })).toMatchObject({ exception: true });
    expect(await owner.query(api.fundClaims.preview, { ...args, category: "excluded" })).toMatchObject({ maximum: 0 });
    expect(await owner.query(api.fundClaims.preview, { ...args, totalPence: 1.5 })).toBeNull();
    expect(await admin.query(api.fundClaims.preview, args)).toBeNull();
    expect(await outsider.query(api.fundClaims.preview, args)).toBeNull();
    expect(await owner.query(api.fundClaims.read, ref)).toMatchObject({ status: "draft", revision: 0, details: { description: "" } });
  });

  it("filters active and past claims without exposing private draft data or private limits to voters", async () => {
    const { owner, voter, admin, second, outsider, check, newClaim, openVote, fundId } = await setup();
    await check();
    const { ref: active } = await newClaim();
    expect((await owner.query(api.fundDashboard.home, { fundId }))?.latest).toMatchObject([{ id: active.id, owner: true }]);
    expect((await voter.query(api.fundDashboard.home, { fundId }))?.latest).toEqual([]);
    expect((await admin.query(api.fundClaims.list, { fundId, paginationOpts: page, view: "review" })).page)
      .toMatchObject([{ id: active.id, owner: false, claimant: "Synthetic member" }]);
    await openVote(active);
    expect(await voter.query(api.fundDashboard.claim, active)).toMatchObject({ owner: false });
    expect((await voter.query(api.fundDashboard.claim, active))?.claimant).toBeUndefined();
    await expect(voter.mutation(api.fundClaims.setNameSharing, { ...active, shareRequesterName: true })).rejects.toThrow();
    await owner.mutation(api.fundClaims.setNameSharing, { ...active, shareRequesterName: true });
    expect(await voter.query(api.fundDashboard.claim, active)).toMatchObject({ claimant: "Synthetic member", owner: false });
    expect(await outsider.query(api.fundDashboard.claim, active)).toBeNull();
    expect((await voter.query(api.fundDashboard.home, { fundId }))?.latest).toMatchObject([{ id: active.id, claimant: "Synthetic member" }]);
    expect((await voter.query(api.fundDashboard.claims, { fundId, paginationOpts: page })).page)
      .toMatchObject([{ id: active.id, claimant: "Synthetic member" }]);
    await owner.mutation(api.fundClaims.setNameSharing, { ...active, shareRequesterName: false });
    expect((await voter.query(api.fundDashboard.claim, active))?.claimant).toBeUndefined();
    const ballot = await voter.query(api.fundVotes.detail, active);
    expect(ballot).toMatchObject({ amountPence: 8000, spending: { uncommittedPence: 60000, minimumReservePence: 50000, exception: false } });
    expect(ballot?.spending).not.toHaveProperty("memberRemaining");
    expect(ballot).not.toHaveProperty("limits");
    const { ref: closed } = await newClaim();
    const vote = await openVote(closed);
    await admin.mutation(api.fundVotes.cast, { ...vote, yes: false });
    await second.mutation(api.fundVotes.cast, { ...vote, yes: false });
    expect(await voter.query(api.fundDashboard.claim, closed)).toMatchObject({ status: "declined", progress: { sharedAt: now, votePassed: false } });
    const draft = await owner.mutation(api.fundClaims.openDraft, { fundId });
    expect(await voter.query(api.fundDashboard.claim, { fundId, id: draft })).toBeNull();
    const args = { fundId, paginationOpts: page };
    expect((await voter.query(api.fundDashboard.claims, { ...args, stage: "active" })).page.map(({ id }) => id)).toEqual([active.id]);
    expect((await voter.query(api.fundDashboard.claims, { ...args, stage: "closed" })).page.map(({ id }) => id)).toEqual([closed.id]);
    expect((await owner.query(api.fundClaims.list, { ...args, stage: "active", view: "mine" })).page.map(({ id }) => id))
      .toEqual(expect.arrayContaining([active.id, draft]));
    expect((await voter.query(api.fundClaims.list, { ...args, stage: "active", view: "review" })).page).toEqual([]);
  });

  it("finds uncast votes beyond the first page and shows arrears behind more recent paid obligations", async () => {
    const { t, admin, outsider, owner, members, fundId, check, newClaim, openVote } = await setup();
    await check();
    let nextClaim;
    for (let index = 0; index < 9; index++) {
      const { ref } = await newClaim();
      const vote = await openVote(ref);
      if (index < 8) await admin.mutation(api.fundVotes.cast, { ...vote, yes: true });
      else nextClaim = ref.id;
    }
    const fastBrowserClock = Math.floor(Date.UTC(2028, 0, 1) / 60_000);
    const args = { fundId, refreshKey: fastBrowserClock, paginationOpts: { cursor: null, numItems: 8 } };
    const first = await admin.query(api.fundDashboard.pendingVotes, args);
    expect(first.page).toEqual([]);
    expect(first.isDone).toBe(false);
    const nextPage = {
      ...args, paginationOpts: { ...args.paginationOpts, cursor: first.continueCursor },
    };
    expect((await admin.query(api.fundDashboard.pendingVotes, nextPage)).page).toEqual([nextClaim]);
    vi.setSystemTime(Date.UTC(2027, 3, 18));
    expect((await admin.query(api.fundDashboard.pendingVotes, nextPage)).page).toEqual([]);
    await t.run(async (ctx) => {
      const obligations = await ctx.db.query("fundContributionObligations").withIndex("by_membership_and_month", (q) =>
        q.eq("membershipId", members.owner)).take(5);
      const original = obligations[0];
      if (!original) throw new Error("Missing opening obligation.");
      for (const row of obligations.slice(1)) await ctx.db.patch("fundContributionObligations", row._id,
        { paidPence: row.month === "2027-03" ? 1500 : row.amountPence });
      for (let index = 0; index < 24; index++) {
        const month = new Date(Date.UTC(2027, 4 + index, 1)).toISOString().slice(0, 7);
        await ctx.db.insert("fundContributionObligations", { fundId, membershipId: members.owner, month,
          dueAt: Date.parse(month + "-01"), originalPence: 4000, amountPence: 4000, versionId: original.versionId, revision: 0 });
      }
    });
    const arrearsArgs = { fundId, paginationOpts: { cursor: null, numItems: 24 } };
    const recent = await owner.query(api.fundDashboard.outstanding, arrearsArgs);
    expect(recent.page).toEqual([{ month: "2027-03", pence: 2500 }, { month: "2027-01", pence: 4000 }]);
    expect((await outsider.query(api.fundDashboard.outstanding, arrearsArgs)).page).toEqual([]);
  });

  it("uses integer-penny limits and all assigned voters in approval thresholds", async () => {
    const { admin, owner, voter, second, outsider, check, newClaim, openVote } = await setup();
    await check();
    const { ref, evidence } = await newClaim();
    expect(await admin.query(api.fundVotes.review, ref)).toMatchObject({ maximum: 10000, minimumReserve: 50000 });
    expect([25000, 25001, 75000, 75001].map((value) => yesThreshold(5, value, false, proposedFundRules))).toEqual([3, 4, 4, 5]);
    const redacted = await admin.action(api.fundClaimFiles.upload, { ...ref, filename: "redacted.pdf", bytes, purpose: "voter" });
    const vote = await openVote(ref);
    expect(await voter.query(api.fundVotes.detail, ref)).toMatchObject({ voters: 3, yesRequired: 2, canVote: false, agreementRequired: true });
    await expect(voter.mutation(api.fundVotes.cast, { ...vote, yes: true })).rejects.toThrow(/current constitution/);
    await expect(owner.mutation(api.fundVotes.cast, { ...vote, yes: true })).rejects.toThrow(/eligible/);
    await expect(voter.action(api.fundClaimFiles.download, { ...ref, evidenceId: evidence })).rejects.toThrow(/unavailable/);
    expect((await voter.action(api.fundClaimFiles.download, { ...ref, evidenceId: redacted })).filename).toBe("redacted.pdf");
    await expect(outsider.action(api.fundClaimFiles.download, { ...ref, evidenceId: redacted })).rejects.toThrow(/unavailable/);
    expect(await admin.mutation(api.fundVotes.cast, { ...vote, yes: true })).toBe("recorded");
    expect(await admin.mutation(api.fundVotes.cast, { ...vote, yes: true })).toBe("recorded");
    expect(await second.mutation(api.fundVotes.cast, { ...vote, yes: true })).toBe("recorded");
    expect(await owner.query(api.fundClaims.read, ref)).toMatchObject({ status: "approved" });
  });

  it("holds an affected vote, preserves ballots, and issues a fresh snapshot after membership changes", async () => {
    const { admin, voter, owner, members, fundId, check, newClaim, openVote } = await setup();
    await check();
    const { ref } = await newClaim();
    const first = await openVote(ref);
    await admin.mutation(api.fundVotes.cast, { ...first, yes: true });
    await admin.mutation(api.fundMembership.change, { fundId, membershipId: members.voter, reason: "Synthetic suspension", change: { kind: "suspend" } });
    expect((await owner.query(api.fundVotes.detail, ref))?.status).toBe("held");
    expect(await voter.query(api.fundVotes.detail, ref)).toBeNull();
    await admin.mutation(api.fundVotes.start, { ...ref, amountPence: 8000, publicSummary: "Urgent repair", reissueReason: "Synthetic membership change" });
    expect(await owner.query(api.fundVotes.detail, ref)).toMatchObject({ status: "open", voters: 2, yes: 0, yesRequired: 2 });
    expect((await owner.query(api.fundVotes.history, { ...ref, paginationOpts: page })).page).toMatchObject([
      { status: "open", yes: 0 }, { id: first.voteId, status: "closed", yes: 1 },
    ]);
  });

  it("holds an open vote on a newly effective constitution and requires fresh consent for the reissue", async () => {
    const { admin, owner, check, newClaim, openVote, fundId, accept } = await setup();
    await check();
    const { ref } = await newClaim();
    const vote = await openVote(ref);
    const save = await admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: null, data: {
      summary: "Synthetic rule change", text: "Synthetic changed rules", changes: "Changed voting duration", requiresAgreement: true,
      effective: { kind: "date", day: "2027-04-11" }, rules: { ...proposedFundRules, ballotDays: 5 },
    } });
    const published = await admin.mutation(api.fundConstitutionAdmin.publish, { fundId, expected: save, approvalReference: "Synthetic change approval" });
    vi.setSystemTime(Date.UTC(2027, 3, 10, 23));
    expect(await admin.mutation(api.fundVotes.cast, { ...vote, yes: true })).toBe("held");
    const reissue = { ...ref, amountPence: 8000, publicSummary: "Synthetic repair", reissueReason: "New constitution effective" };
    await expect(admin.mutation(api.fundVotes.start, reissue)).rejects.toThrow(/current constitution/);
    await accept(admin, published.id);
    await accept(owner, published.id);
    await admin.mutation(api.fundVotes.start, reissue);
    expect(await owner.query(api.fundVotes.detail, ref)).toMatchObject({ yes: 0, status: "open", version: 2 });
  });

  it("serializes reservations, verifies a manual payout with two treasurers and posts one debit on retry", async () => {
    const { admin, second, owner, fundId, check, newClaim, openVote } = await setup();
    await check();
    const first = await newClaim();
    const firstVote = await openVote(first.ref);
    const other = await newClaim();
    const otherVote = await openVote(other.ref);
    await Promise.all([firstVote, otherVote].map((vote) => admin.mutation(api.fundVotes.cast, { ...vote, yes: true })));
    await Promise.all([firstVote, otherVote].map((vote) => second.mutation(api.fundVotes.cast, { ...vote, yes: true })));
    const statuses = await Promise.all([first, other].map((claim) => owner.query(api.fundClaims.read, claim.ref)));
    expect(statuses.map((claim) => claim?.status).sort()).toEqual(["approved", "paymentHold"]);
    const approved = statuses[0]?.status === "approved" ? first.ref : other.ref;
    const payout = await admin.query(api.fundPayouts.detail, approved);
    if (!payout) throw new Error("Expected a held reservation.");
    const ref = { fundId, payoutId: payout.id };
    await admin.mutation(api.fundPayouts.prepare, { ...ref, payee: "Synthetic payee" });
    await admin.mutation(api.fundPayouts.setReviewMode, { fundId, mode: "oneTreasurer" });
    expect(await admin.query(api.fundPayouts.detail, approved)).toMatchObject({ state: "prepared", reviewMode: "twoTreasurers" });
    await expect(admin.mutation(api.fundPayouts.authorise, { ...ref, reviewedRevision: 1 })).rejects.toThrow(/did not prepare/);
    await second.mutation(api.fundPayouts.authorise, { ...ref, reviewedRevision: 1 });
    await expect(owner.mutation(api.fundClaims.withdraw, approved)).rejects.toThrow(/resolve the transfer/);
    await admin.mutation(api.fundPayouts.uncertain, { ...ref, reason: "Synthetic transfer awaiting bank lookup" });
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ reservedPence: 8000 });
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...approved, filename: "transfer.pdf", bytes, purpose: "transfer" });
    await admin.mutation(api.fundPayouts.recordTransfer, { ...ref, day: "2027-04-10", reference: "TEST-PAYOUT", amountPence: 8000, proofId });
    await expect(admin.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1 })).rejects.toThrow(/did not send/);
    const firstConfirmation = await second.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1 });
    expect(await second.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1 })).toBe(firstConfirmation);
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ cashPence: 52000, reservedPence: 0 });
    expect((await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page })).page.filter((item) => item.kind === "payout")).toHaveLength(1);
  });

  it("lets a single treasurer record and confirm a payout under the administrator’s selected payment checks", async () => {
    const { t, admin, second, owner, outsider, fundId, members, check, newClaim, openVote } = await setup();
    expect(await owner.query(api.fundPayouts.settings, { fundId })).toBe("twoTreasurers");
    expect(await outsider.query(api.fundPayouts.settings, { fundId })).toBeNull();
    for (const account of [second, owner, outsider]) {
      await expect(account.mutation(api.fundPayouts.setReviewMode, { fundId, mode: "oneTreasurer" })).rejects.toThrow(/administrator/i);
    }
    await check();
    const { ref: claim, evidence } = await newClaim();
    const vote = await openVote(claim);
    await admin.mutation(api.fundVotes.cast, { ...vote, yes: true });
    await second.mutation(api.fundVotes.cast, { ...vote, yes: true });
    const payout = await admin.query(api.fundPayouts.detail, claim);
    if (!payout) throw new Error("Expected a payout reservation.");
    await admin.mutation(api.fundMembership.change, { fundId, membershipId: members.second, reason: "Second treasurer unavailable", change: { kind: "suspend" } });
    await t.run((ctx) => ctx.db.patch("fundMemberships", members.owner, { roles: ["treasurer"] }));
    const ref = { fundId, payoutId: payout.id };
    const prep = { ...ref, payee: "Synthetic payee" };
    const soloPrep = { ...prep, expectedReviewMode: "oneTreasurer" as const };
    expect((await admin.query(api.fundClaims.read, claim))?.progress.nextStep?.kind).toBe("assignTreasurer");
    await expect(admin.mutation(api.fundPayouts.prepare, prep)).rejects.toThrow(/second independent treasurer/);

    await admin.mutation(api.fundPayouts.setReviewMode, { fundId, mode: "oneTreasurer" });
    expect((await admin.query(api.fundClaims.read, claim))?.progress).toMatchObject({ paymentReviewMode: "oneTreasurer",
      nextStep: { kind: "preparePayment", canAct: true } });
    await expect(admin.mutation(api.fundPayouts.prepare, prep)).rejects.toThrow(/payment checks changed/i);
    await expect(owner.mutation(api.fundPayouts.prepare, soloPrep)).rejects.toThrow(/independent treasurer/);
    await check(59000, "2027-04-10", "Synthetic unmatched bank balance");
    await expect(admin.mutation(api.fundPayouts.prepare, soloPrep)).rejects.toThrow(/bank check/i);
    await check(60000, "2027-04-10", "Synthetic matched bank balance");
    await admin.mutation(api.fundPayouts.prepare, soloPrep);
    await admin.mutation(api.fundPayouts.prepare, soloPrep);
    expect(await admin.query(api.fundPayouts.detail, claim)).toMatchObject({ state: "authorised", reviewMode: "oneTreasurer", preparationRevision: 1 });
    await expect(admin.mutation(api.fundPayouts.prepare, { ...soloPrep, payee: "Changed name" })).rejects.toThrow(/unavailable/);

    await admin.mutation(api.fundPayouts.setReviewMode, { fundId, mode: "twoTreasurers" });
    await admin.mutation(api.fundPayouts.uncertain, { ...ref, reason: "Check the simulated transfer" });
    await admin.mutation(api.fundPayouts.resolveNoTransfer, { ...ref, reviewedAttempt: 0, reviewedRevision: 0, reason: "No debit on the bank statement" });
    expect(await admin.query(api.fundPayouts.detail, claim)).toMatchObject({ state: "reserved", reviewMode: "oneTreasurer", transferAttempt: 1 });
    await admin.mutation(api.fundPayouts.prepare, soloPrep);
    const transfer = { ...ref, day: "2027-04-10", reference: "TEST-SOLO-PAYOUT", amountPence: 8000 };
    await expect(admin.mutation(api.fundPayouts.recordTransfer, { ...transfer, proofId: evidence })).rejects.toThrow(/proof from this transfer/);
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...claim, filename: "transfer.pdf", bytes, purpose: "transfer" });
    await admin.mutation(api.fundPayouts.recordTransfer, { ...transfer, proofId });
    expect((await admin.query(api.fundClaims.read, claim))?.progress.nextStep).toMatchObject({ kind: "confirmPayment", canAct: true });
    const entry = await admin.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1 });
    expect(await admin.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1 })).toBe(entry);
    expect(await owner.query(api.fundClaims.read, claim)).toMatchObject({ status: "paid" });
    expect((await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page })).page.filter((item) => item.kind === "payout")).toHaveLength(1);
  });

  it("reviews the current preparation and transfer attempt and keeps older checks from clearing a discrepancy", async () => {
    const { t, check, newClaim, openVote, fundId, owner, admin, second, voter, members } = await setup();
    await check();
    const { ref: claim } = await newClaim();
    const vote = await openVote(claim);
    await t.run((ctx) => ctx.db.patch("fundMemberships", members.owner, { roles: ["treasurer"] }));
    await expect(owner.mutation(api.fundVotes.resolve, { ...vote, reason: "Claimant should not resolve", reopenReview: true })).rejects.toThrow(/independent/);
    await admin.mutation(api.fundVotes.cast, { ...vote, yes: true });
    await second.mutation(api.fundVotes.cast, { ...vote, yes: true });
    const payout = await admin.query(api.fundPayouts.detail, claim);
    if (!payout) throw new Error("Expected a payout reservation.");
    const ref = { fundId, payoutId: payout.id };
    await admin.mutation(api.fundPayouts.prepare, { ...ref, payee: "First synthetic payee" });
    await admin.mutation(api.fundPayouts.prepare, { ...ref, payee: "Updated synthetic payee" });
    await expect(second.mutation(api.fundPayouts.authorise, { ...ref, reviewedRevision: 1 })).rejects.toThrow(/preparation changed/);
    await second.mutation(api.fundPayouts.authorise, { ...ref, reviewedRevision: 2 });
    const upload = (index: number) => admin.action(api.fundClaimFiles.upload, {
      ...claim, filename: `proof-${index}.pdf`, bytes: new TextEncoder().encode(`%PDF-1.7\nSynthetic proof ${index}`).buffer, purpose: "transfer",
    });
    for (let index = 1; index <= 5; index++) await upload(index);
    const oldProof = await upload(1);
    await expect(upload(6)).rejects.toThrow(/up to 5/);
    const transfer = { ...ref, day: "2027-04-10", reference: "Synthetic bank reference", amountPence: 8000 };
    await admin.mutation(api.fundPayouts.recordTransfer, { ...transfer, proofId: oldProof });
    await admin.mutation(api.fundPayouts.uncertain, { ...ref, reason: "Bank found no cleared transfer" });
    const firstReview = { ...ref, reviewedAttempt: 0, reviewedRevision: 1, reason: "Bank confirmed no debit" };
    await second.mutation(api.fundPayouts.resolveNoTransfer, firstReview);
    await admin.mutation(api.fundPayouts.prepare, { ...ref, payee: "Updated synthetic payee" });
    await second.mutation(api.fundPayouts.authorise, { ...ref, reviewedRevision: 3 });
    await admin.mutation(api.fundPayouts.uncertain, { ...ref, reason: "Awaiting renewed bank check" });
    await expect(second.mutation(api.fundPayouts.resolveNoTransfer, firstReview)).rejects.toThrow(/transfer changed/);
    await expect(admin.mutation(api.fundPayouts.recordTransfer, { ...transfer, proofId: oldProof })).rejects.toThrow(/this transfer attempt/);
    const proofId = await upload(1);
    expect(proofId).not.toBe(oldProof);
    expect((await owner.query(api.fundClaims.transferEvidence, { ...claim, paginationOpts: page })).page).toHaveLength(6);
    await t.run(async (ctx) => {
      await ctx.db.patch("fundMemberships", members.admin, { roles: ["administrator"] });
      await ctx.db.patch("fundMemberships", members.voter, { roles: ["treasurer"] });
    });
    const recovered = { ...transfer, amountPence: 8100, proofId };
    await second.mutation(api.fundPayouts.recordTransfer, recovered);
    await expect(second.mutation(api.fundPayouts.recordTransfer, recovered)).resolves.toBeNull();
    await second.mutation(api.fundPayouts.uncertain, { ...ref, reason: "Awaiting a second bank review" });
    const secondReview = { ...ref, reviewedAttempt: 1, reviewedRevision: 2, reason: "I checked the bank" };
    await expect(second.mutation(api.fundPayouts.resolveNoTransfer, secondReview)).rejects.toThrow(/send or record/);
    await expect(voter.mutation(api.fundPayouts.resolveNoTransfer, { ...secondReview, reviewedRevision: 1 })).rejects.toThrow(/transfer changed/);
    expect(await voter.query(api.fundPayouts.detail, claim)).toMatchObject({ state: "uncertain", proofId, actualPence: 8100 });
    await expect(voter.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1 })).rejects.toThrow(/recorded transfer changed/);
    await voter.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 2, discrepancyReason: "Actual bank debit exceeded the authorised amount" });
    await second.mutation(api.fundLedger.checkBank, { fundId, day: "2027-04-09", bankPence: 60000, reason: "Earlier matching statement" });
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ bankCheckNeeded: true, cashPence: 51900, reservedPence: 0 });
    await second.mutation(api.fundLedger.checkBank, { fundId, day: "2027-04-10", bankPence: 51900, reason: "Matching statement covers the debit" });
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ bankCheckNeeded: false });
  });

  it("uses net payouts after linked debits and refunds in both eligibility limits", async () => {
    const { admin, second, owner, fundId, check, newClaim, openVote } = await setup();
    await check();
    const { ref: root } = await newClaim();
    const vote = await openVote(root);
    await admin.mutation(api.fundVotes.cast, { ...vote, yes: true });
    await second.mutation(api.fundVotes.cast, { ...vote, yes: true });
    const payout = await admin.query(api.fundPayouts.detail, root);
    if (!payout) throw new Error("Expected a payout.");

    const action = { fundId, payoutId: payout.id };
    await admin.mutation(api.fundPayouts.prepare, { ...action, payee: "Synthetic payee" });
    await second.mutation(api.fundPayouts.authorise, { ...action, reviewedRevision: 1 });
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...root, filename: "correction-transfer.pdf", bytes, purpose: "transfer" });
    const day = "2027-04-10";
    await admin.mutation(api.fundPayouts.recordTransfer, { ...action, day, reference: "original transfer", amountPence: 8000, proofId });
    const payoutEntryId = await second.mutation(api.fundPayouts.confirm, { ...action, reviewedRevision: 1 });

    const { ref: followUp } = await newClaim();
    await admin.mutation(api.fundVotes.linkEvent, { ...followUp, rootId: root.id, reason: "Related repair" });
    const limits = () => admin.query(api.fundVotes.review, followUp);
    expect(await limits()).toMatchObject({ eventRemaining: 7000, memberRemaining: 142000 });

    const debit = { fundId, entryId: payoutEntryId, day, cashPence: -1000, reason: "Additional debit", reference: "correction debit" };
    await expect(owner.mutation(api.fundLedger.adjust, debit)).rejects.toThrow(/treasurer/i);
    const debitId = await admin.mutation(api.fundLedger.adjust, debit);
    expect(await limits()).toMatchObject({ eventRemaining: 6000, memberRemaining: 141000 });

    await admin.mutation(api.fundLedger.adjust, {
      fundId, entryId: debitId, day, cashPence: 4000, reason: "Partial refund", reference: "correction refund",
    });
    expect(await limits()).toMatchObject({ eventRemaining: 10000, memberRemaining: 145000 });
    expect(await admin.query(api.fundPayouts.detail, root)).toMatchObject({ actualPence: 8000 });
    const { page: entries } = await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page });
    expect(entries).toContainEqual(expect.objectContaining({ id: payoutEntryId, kind: "payout", cashPence: -8000 }));
  });

  it("holds new approvals at the history limit but allows a recorded transfer to settle as a discrepancy", async () => {
    const { t, admin, second, owner, fundId, check, newClaim, openVote } = await setup();
    await check();
    const { ref: claim } = await newClaim();
    const vote = await openVote(claim);
    await admin.mutation(api.fundVotes.cast, { ...vote, yes: true });
    await second.mutation(api.fundVotes.cast, { ...vote, yes: true });
    const payout = await admin.query(api.fundPayouts.detail, claim);
    if (!payout) throw new Error("Expected a payout reservation.");
    const ref = { fundId, payoutId: payout.id };
    await admin.mutation(api.fundPayouts.prepare, { ...ref, payee: "Synthetic payee" });
    await second.mutation(api.fundPayouts.authorise, { ...ref, reviewedRevision: 1 });
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...claim, filename: "transfer.pdf", bytes, purpose: "transfer" });
    const day = "2027-04-10";
    await admin.mutation(api.fundPayouts.recordTransfer, { ...ref, day, reference: "Current transfer", amountPence: 8000, proofId });
    await t.run(async (ctx) => {
      const current = await ctx.db.get("fundPayouts", payout.id);
      if (!current?.senderId) throw new Error("Expected a recorded sender.");
      const history = await ctx.db.insert("fundPayouts", { fundId, claimId: claim.id, eventId: claim.id, claimantId: current.claimantId,
        voteId: vote.voteId, amountPence: 1000, active: false, settledDay: day, state: "paid" });
      for (let index = 0; index < 1025; index++) {
        await ctx.db.insert("fundLedgerEntries", { fundId, day, cashPence: index % 2 ? 1 : -1, kind: "payoutCorrection",
          actorId: current.senderId, reference: `History correction ${index}`, payoutId: history });
      }
    });
    const { ref: followUp } = await newClaim();
    await expect(openVote(followUp)).rejects.toThrow(/review the payout history/);
    await expect(second.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1 })).rejects.toThrow(/characters/);
    await second.mutation(api.fundPayouts.confirm, { ...ref, reviewedRevision: 1, discrepancyReason: "Bank debit confirmed while limits need review" });
    expect(await owner.query(api.fundPayouts.detail, claim)).toMatchObject({ state: "paid" });
  });

  it("shows who can still vote by name on named votes and keeps choices private until close", async () => {
    const { t, admin, second, owner, voter, outsider, fundId, members, accept, check, newClaim, openVote } = await setup();
    const fund = { fundId };
    await t.run(async (ctx) => {
      const membership = await ctx.db.get("fundMemberships", members.voter);
      if (!membership) throw new Error("Expected a voter.");
      await ctx.db.patch("users", membership.userId, { name: "Synthetic voter" });
    });
    await check(190000);
    expect(await owner.query(api.fundVotes.settings, fund)).toBe("anonymous");
    expect(await outsider.query(api.fundVotes.settings, fund)).toBeNull();
    for (const account of [second, owner, outsider]) {
      await expect(account.mutation(api.fundVotes.setVisibility, { fundId, visibility: "named" })).rejects.toThrow(/administrator/i);
    }

    const { ref: anonymousClaim } = await newClaim();
    const anonymousVote = await openVote(anonymousClaim);
    await t.run((ctx) => ctx.db.patch("fundVotes", anonymousVote.voteId, { ballotVisibility: undefined }));
    await admin.mutation(api.fundVotes.cast, { ...anonymousVote, yes: true });
    await admin.mutation(api.fundVotes.setVisibility, { fundId, visibility: "named" });
    expect(await voter.query(api.fundVotes.detail, anonymousClaim)).toMatchObject({ visibility: "anonymous", ballot: null });
    expect((await voter.query(api.fundDashboard.claim, anonymousClaim))?.progress.nextStep).toMatchObject({ kind: "vote", names: [], remaining: 2 });
    await second.mutation(api.fundVotes.cast, { ...anonymousVote, yes: true });
    expect(await admin.query(api.fundVotes.namedBallots, anonymousVote)).toBeNull();
    expect(await admin.query(api.fundVotes.detail, anonymousClaim)).toMatchObject({ status: "passed", ballot: true, visibility: "anonymous" });

    const { ref: namedClaim } = await newClaim();
    await expect(second.mutation(api.fundVotes.start, { ...namedClaim, amountPence: 8000, publicSummary: "Urgent repair", expectedVisibility: "anonymous" }))
      .rejects.toThrow(/privacy changed/);
    const namedVote = await openVote(namedClaim);
    expect((await owner.query(api.fundClaims.read, namedClaim))?.progress.nextStep).toMatchObject({ kind: "vote", remaining: 3,
      names: expect.arrayContaining(["Synthetic administrator", "Synthetic member", "Synthetic voter"]) });
    expect((await voter.query(api.fundDashboard.claim, namedClaim))?.progress.nextStep).toMatchObject({ kind: "vote", names: [], remaining: 3 });
    await t.run((ctx) => ctx.db.patch("fundVotes", namedVote.voteId, { showPendingVoterNames: undefined }));
    expect((await owner.query(api.fundClaims.read, namedClaim))?.progress.nextStep).toMatchObject({ kind: "vote", remaining: 3, names: [] });
    await t.run((ctx) => ctx.db.patch("fundVotes", namedVote.voteId, { showPendingVoterNames: true }));
    await expect(admin.mutation(api.fundVotes.cast, { ...namedVote, yes: true })).rejects.toThrow(/Review who can see your ballot/);
    const namedBallot = { ...namedVote, expectedVisibility: "named" } as const;
    await admin.mutation(api.fundVotes.cast, { ...namedBallot, yes: true });
    await second.mutation(api.fundVotes.cast, { ...namedBallot, yes: false });
    const openDetail = await owner.query(api.fundVotes.detail, namedClaim);
    expect(openDetail).toMatchObject({ visibility: "named", status: "open", votesCast: 2 });
    expect(openDetail?.yes).toBeUndefined();
    expect(openDetail?.no).toBeUndefined();
    const openHistory = (await owner.query(api.fundVotes.history, { ...namedClaim, paginationOpts: page })).page[0];
    expect(openHistory?.yes).toBeUndefined();
    expect(openHistory?.no).toBeUndefined();
    expect((await owner.query(api.fundClaims.read, namedClaim))?.progress.nextStep).toMatchObject({ kind: "vote", names: ["Synthetic voter"], remaining: 1 });
    expect((await voter.query(api.fundDashboard.claim, namedClaim))?.progress.nextStep).toMatchObject({ canVote: false, reviewRules: true });
    expect(await admin.query(api.fundVotes.namedBallots, namedVote)).toBeNull();
    await admin.mutation(api.fundVotes.setVisibility, { fundId, visibility: "anonymous" });
    await accept(voter);
    await voter.mutation(api.fundVotes.cast, { ...namedBallot, yes: true });

    const names = await owner.query(api.fundVotes.namedBallots, namedVote);
    expect(names).toHaveLength(3);
    expect(names).toContainEqual(expect.objectContaining({ name: "Synthetic administrator", yes: true }));
    expect(names).toContainEqual(expect.objectContaining({ name: "Synthetic member", yes: false }));
    expect(await voter.query(api.fundVotes.namedBallots, namedVote)).toBeNull();
    await owner.mutation(api.fundClaims.setNameSharing, { ...namedClaim, shareRequesterName: true });
    expect(await voter.query(api.fundVotes.namedBallots, namedVote)).toEqual(names);
    expect(await outsider.query(api.fundVotes.namedBallots, namedVote)).toBeNull();
    const otherFundId = await outsider.mutation(api.fundMembership.create, { name: "Other test fund" });
    expect(await outsider.query(api.fundVotes.namedBallots, { fundId: otherFundId, voteId: namedVote.voteId })).toBeNull();
    expect((await owner.query(api.fundVotes.history, { ...namedClaim, paginationOpts: page })).page[0]?.visibility).toBe("named");
    const events = (await admin.query(api.fundDashboard.audit, { fundId, paginationOpts: page })).page;
    const recorded = events.filter((event) => event.action === "ballotRecorded");
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.every((event) => event.actor === "Fund system")).toBe(true);
    expect(events.some((event) => event.action === "ballotVisibilityChanged")).toBe(true);

    await admin.mutation(api.fundMembership.change, { fundId, membershipId: members.second, reason: "Revoke membership", change: { kind: "suspend" } });
    expect(await second.query(api.fundVotes.namedBallots, namedVote)).toBeNull();
  });

  it("restores access only via approved account-bound agreement and leaves prior roles removed", async () => {
    const { admin, second, outsider, fundId, members } = await setup();
    await admin.mutation(api.fundMembership.change, { fundId, membershipId: members.second, reason: "Synthetic suspension", change: { kind: "suspend" } });
    const args = { fundId, membershipId: members.second, reason: "Synthetic family approval" };
    await admin.mutation(api.fundMembership.approveReactivation, args);
    const source = { kind: "reactivation" as const, fundId };
    const reviewed = await second.query(api.fundConstitution.current, { source });
    expect(await outsider.query(api.fundConstitution.current, { source })).toBeNull();
    if (!reviewed?.document) throw new Error("Expected a scoped reactivation document.");
    const acceptance = { fundId, versionId: reviewed.document.id, fullName: "Synthetic member", agreed: true };
    expect(await outsider.mutation(api.fundConstitution.reactivate, acceptance)).toBe("unavailable");
    expect(await second.mutation(api.fundConstitution.reactivate, acceptance)).toBe("active");
    expect(await second.query(api.fundDashboard.home, { fundId })).toMatchObject({ canManageLedger: false });
  });

  it("records mixed support as one payout, then applies repayments and write-offs once", async () => {
    const { admin, owner, second, voter, fundId, check, newClaim } = await setup();
    await check();
    const saved = await admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: null, data: {
      summary: "Synthetic loan rules", text: "Interest-free mixed support", changes: "Enable test loans", requiresAgreement: false,
      effective: { kind: "immediate" }, rules: { ...proposedFundRules, allowLoans: true },
    } });
    await admin.mutation(api.fundConstitutionAdmin.publish, { fundId, expected: saved, approvalReference: "Synthetic loan approval" });
    const { ref } = await newClaim();
    const voteId = await admin.mutation(api.fundVotes.start, { ...ref, amountPence: 8000, publicSummary: "Synthetic mixed support",
      loanPence: 6000, loanPlan: { firstDueDay: "2027-05-31", installments: 3 } });
    await admin.mutation(api.fundVotes.cast, { fundId, voteId, yes: true });
    await second.mutation(api.fundVotes.cast, { fundId, voteId, yes: true });
    const payout = await admin.query(api.fundPayouts.detail, ref);
    if (!payout) throw new Error("Expected a payout.");
    const awaiting = { fundId, stage: "awaitingPayment" as const, paginationOpts: page };
    expect((await owner.query(api.fundDashboard.claims, awaiting)).page.map(({ id }) => id)).toContain(ref.id);
    const action = { fundId, payoutId: payout.id };
    await admin.mutation(api.fundPayouts.prepare, { ...action, payee: "Synthetic payee" });
    expect(await owner.query(api.fundClaims.read, ref)).toMatchObject({ status: "approved", progress: { votePassed: true, paymentState: "prepared" } });
    const shared = await voter.query(api.fundDashboard.claim, ref);
    expect(shared).toMatchObject({ status: "approved", progress: { votePassed: true,
      nextStep: { kind: "approveTransfer", names: ["Synthetic member"], canAct: false } } });
    expect(shared?.progress.paymentState).toBeUndefined();
    await second.mutation(api.fundPayouts.authorise, { ...action, reviewedRevision: 1 });
    expect((await admin.query(api.fundClaims.read, ref))?.progress.nextStep).toMatchObject({ kind: "recordTransfer", canAct: true });
    expect((await voter.query(api.fundDashboard.claim, ref))?.progress.nextStep).toMatchObject({ kind: "recordTransfer", names: ["Synthetic administrator"], canAct: false });
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...ref, filename: "synthetic-transfer.pdf", bytes, purpose: "transfer" });
    await admin.mutation(api.fundPayouts.recordTransfer, { ...action, proofId, day: "2027-04-10", reference: "synthetic-loan", amountPence: 8000 });
    expect(await second.query(api.fundPayouts.detail, ref)).toMatchObject({
      state: "sent", recordedProof: { id: proofId, filename: "synthetic-transfer.pdf", mimeType: "application/pdf" },
    });
    expect((await second.query(api.fundClaims.read, ref))?.progress.nextStep).toMatchObject({ kind: "confirmPayment", canAct: true });
    expect((await admin.query(api.fundClaims.read, ref))?.progress.nextStep).toMatchObject({ kind: "confirmPayment", canAct: true });
    await second.mutation(api.fundPayouts.confirm, { ...action, reviewedRevision: 1 });
    expect(await owner.query(api.fundPayouts.detail, ref)).toMatchObject({ state: "paid", actualPence: 8000, loanPence: 6000 });
    expect(await voter.query(api.fundDashboard.claim, ref)).toMatchObject({ status: "paid", progress: { paidDay: "2027-04-10" } });
    expect((await voter.query(api.fundDashboard.claim, ref))?.progress.nextStep).toBeUndefined();
    expect((await owner.query(api.fundDashboard.claims, awaiting)).page).toEqual([]);
    const loan = (await owner.query(api.fundLoans.list, { fundId, paginationOpts: page })).page[0];
    expect(loan).toMatchObject({ supportPence: 8000, principalPence: 6000, installments: [{ day: "2027-05-31" }, { day: "2027-06-30" }, { day: "2027-07-31" }] });
    const forecast = (await owner.query(api.fundDashboard.home, { fundId }))?.forecastPence;
    const payment = { fundId, loanId: loan.id, day: "2027-04-10", reference: "synthetic repayment", amountPence: 2500, kind: "repayment" as const, expectedPence: 6000 };
    await admin.mutation(api.fundLoans.record, payment);
    await expect(admin.mutation(api.fundLoans.record, payment)).rejects.toThrow(/outstanding/);
    await admin.mutation(api.fundLoans.record, { ...payment, kind: "writeOff", amountPence: 3500, expectedPence: 3500, reference: "synthetic write-off approval" });
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ cashPence: 54500, forecastPence: forecast });
    expect((await owner.query(api.fundLoans.list, { fundId, paginationOpts: page })).page[0]?.outstandingPence).toBe(0);
  });
});
