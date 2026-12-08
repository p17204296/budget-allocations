import { convexTest } from "convex-test";
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { proposedFundRules } from "../convex/constitutionRules";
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

async function setup() {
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
    key: "operations-fund", name: "Synthetic test fund", shortName: "Test fund", userId: adminId, approvalReference: "Synthetic approval",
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
});

describe("fund voting and payouts", () => {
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
    await expect(admin.mutation(api.fundPayouts.authorise, ref)).rejects.toThrow(/did not prepare/);
    await second.mutation(api.fundPayouts.authorise, ref);
    await expect(owner.mutation(api.fundClaims.withdraw, approved)).rejects.toThrow(/resolve the transfer/);
    await admin.mutation(api.fundPayouts.uncertain, { ...ref, reason: "Synthetic transfer awaiting bank lookup" });
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ reservedPence: 8000 });
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...approved, filename: "transfer.pdf", bytes, purpose: "transfer" });
    await admin.mutation(api.fundPayouts.recordTransfer, { ...ref, day: "2027-04-10", reference: "TEST-PAYOUT", amountPence: 8000, proofId });
    await expect(admin.mutation(api.fundPayouts.confirm, ref)).rejects.toThrow(/did not send/);
    const firstConfirmation = await second.mutation(api.fundPayouts.confirm, ref);
    expect(await second.mutation(api.fundPayouts.confirm, ref)).toBe(firstConfirmation);
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ cashPence: 52000, reservedPence: 0 });
    expect((await admin.query(api.fundLedger.entries, { fundId, paginationOpts: page })).page.filter((item) => item.kind === "payout")).toHaveLength(1);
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
    await second.mutation(api.fundPayouts.authorise, action);
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...root, filename: "correction-transfer.pdf", bytes, purpose: "transfer" });
    const day = "2027-04-10";
    await admin.mutation(api.fundPayouts.recordTransfer, { ...action, day, reference: "original transfer", amountPence: 8000, proofId });
    const payoutEntryId = await second.mutation(api.fundPayouts.confirm, action);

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

  it("publishes names only after a named vote closes and keeps legacy votes private", async () => {
    const { t, admin, second, owner, voter, outsider, fundId, members, accept, check, newClaim, openVote } = await setup();
    const fund = { fundId };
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
    await second.mutation(api.fundVotes.cast, { ...anonymousVote, yes: true });
    expect(await admin.query(api.fundVotes.namedBallots, anonymousVote)).toBeNull();
    expect(await admin.query(api.fundVotes.detail, anonymousClaim)).toMatchObject({ status: "passed", ballot: true, visibility: "anonymous" });

    const { ref: namedClaim } = await newClaim();
    await expect(second.mutation(api.fundVotes.start, { ...namedClaim, amountPence: 8000, publicSummary: "Urgent repair", expectedVisibility: "anonymous" }))
      .rejects.toThrow(/privacy changed/);
    const namedVote = await openVote(namedClaim);
    await expect(admin.mutation(api.fundVotes.cast, { ...namedVote, yes: true })).rejects.toThrow(/Review who can see your ballot/);
    const namedBallot = { ...namedVote, expectedVisibility: "named" } as const;
    await admin.mutation(api.fundVotes.cast, { ...namedBallot, yes: true });
    await second.mutation(api.fundVotes.cast, { ...namedBallot, yes: false });
    expect(await owner.query(api.fundVotes.detail, namedClaim)).toMatchObject({ visibility: "named", status: "open" });
    expect(await admin.query(api.fundVotes.namedBallots, namedVote)).toBeNull();
    await admin.mutation(api.fundVotes.setVisibility, { fundId, visibility: "anonymous" });
    await accept(voter);
    await voter.mutation(api.fundVotes.cast, { ...namedBallot, yes: true });

    const names = await owner.query(api.fundVotes.namedBallots, namedVote);
    expect(names).toHaveLength(3);
    expect(names).toContainEqual(expect.objectContaining({ name: "Synthetic administrator", yes: true }));
    expect(names).toContainEqual(expect.objectContaining({ name: "Synthetic member", yes: false }));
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
    const { admin, owner, second, fundId, check, newClaim } = await setup();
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
    const action = { fundId, payoutId: payout.id };
    await admin.mutation(api.fundPayouts.prepare, { ...action, payee: "Synthetic payee" });
    await second.mutation(api.fundPayouts.authorise, action);
    const proofId = await admin.action(api.fundClaimFiles.upload, { ...ref, filename: "synthetic-transfer.pdf", bytes, purpose: "transfer" });
    await admin.mutation(api.fundPayouts.recordTransfer, { ...action, proofId, day: "2027-04-10", reference: "synthetic-loan", amountPence: 8000 });
    await second.mutation(api.fundPayouts.confirm, action);
    const loan = (await owner.query(api.fundLoans.list, { fundId, paginationOpts: page })).page[0];
    expect(loan).toMatchObject({ principalPence: 6000, installments: [{ day: "2027-05-31" }, { day: "2027-06-30" }, { day: "2027-07-31" }] });
    const forecast = (await owner.query(api.fundDashboard.home, { fundId }))?.forecastPence;
    const payment = { fundId, loanId: loan.id, day: "2027-04-10", reference: "synthetic repayment", amountPence: 2500, kind: "repayment" as const, expectedPence: 6000 };
    await admin.mutation(api.fundLoans.record, payment);
    await expect(admin.mutation(api.fundLoans.record, payment)).rejects.toThrow(/outstanding/);
    await admin.mutation(api.fundLoans.record, { ...payment, kind: "writeOff", amountPence: 3500, expectedPence: 3500, reference: "synthetic write-off approval" });
    expect(await owner.query(api.fundDashboard.home, { fundId })).toMatchObject({ cashPence: 54500, forecastPence: forecast });
    expect((await owner.query(api.fundLoans.list, { fundId, paginationOpts: page })).page[0]?.outstandingPence).toBe(0);
  });
});
