import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { proposedFundRules } from "../convex/constitutionRules";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const now = Date.UTC(2026, 11, 6, 12);
const paginationOpts = { cursor: null, numItems: 10 };
const details = {
  category: "repairs" as const, expenseDate: "2026-12-05", description: "Synthetic repair invoice",
  totalPence: 13550, requestedPence: 8000,
};
const invoice = new TextEncoder().encode("%PDF-1.5\nSynthetic test invoice\n%%EOF").buffer;

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { adminId, claimantId, treasurerId, peerId, guestId } = await t.run(async (ctx) => ({
    adminId: await ctx.db.insert("users", { name: "Test administrator", email: "claims-admin@example.test" }),
    claimantId: await ctx.db.insert("users", { name: "Test claimant" }),
    treasurerId: await ctx.db.insert("users", { name: "Test treasurer" }),
    peerId: await ctx.db.insert("users", { name: "Test peer" }),
    guestId: await ctx.db.insert("users", { isAnonymous: true }),
  }));
  const fund = { key: "test-claims", name: "Claims test fund", shortName: "Fund", approvalReference: "Test approval" };
  const fundId = await t.mutation(internal.fundMembership.bootstrap, { ...fund, userId: adminId, authorizedBy: adminId });
  const otherFundId = await t.mutation(internal.fundMembership.bootstrap, { ...fund, key: "other-claims", userId: adminId, authorizedBy: adminId });
  const { claimantMembership, treasurerMembership } = await t.run(async (ctx) => {
    await ctx.db.insert("fundMemberships", { fundId, userId: peerId, status: "active", roles: [] });
    await ctx.db.insert("fundMemberships", { fundId, userId: guestId, status: "active", roles: ["treasurer"] });
    await ctx.db.insert("fundMemberships", { fundId: otherFundId, userId: peerId, status: "active", roles: ["treasurer"] });
    return {
      claimantMembership: await ctx.db.insert("fundMemberships", { fundId, userId: claimantId, status: "active", roles: [] }),
      treasurerMembership: await ctx.db.insert("fundMemberships", { fundId, userId: treasurerId, status: "active", roles: ["treasurer"] }),
    };
  });
  const signIn = (id: Id<"users">) => t.withIdentity({ subject: `${id}|session` });
  const member = signIn(claimantId);
  const treasurer = signIn(treasurerId);
  const admin = signIn(adminId);
  const peer = signIn(peerId);
  const guest = signIn(guestId);
  const versionId = await t.mutation(internal.fundConstitution.publish, {
    fundId, publishedBy: adminId, summary: "Test constitution", text: "Synthetic original rules", approvalReference: "Test approval", effectiveAt: now - 1000,
  });
  const accept = (id = versionId) => member.mutation(api.fundConstitution.acceptVersion, { fundId, versionId: id, fullName: "Test claimant", agreed: true });
  const id = await member.mutation(api.fundClaims.openDraft, { fundId });
  const ref = { fundId, id };
  const upload = () => member.action(api.fundClaimFiles.upload, { ...ref, bytes: invoice, filename: "synthetic-invoice.pdf" });
  const save = () => member.mutation(api.fundClaims.saveDraft, { ...ref, revision: 0, details });
  const submit = () => member.mutation(api.fundClaims.submit, { ...ref, revision: 1, confirmedSharing: true });
  return { t, member, admin, treasurer, peer, guest, fundId, otherFundId, id, ref, save, submit, upload, accept, claimantMembership, treasurerMembership };
}

describe("private fund claims", () => {
  it("reuses the open draft and rejects stale saves while allowing partial drafts", async () => {
    const { member, ref, id, fundId } = await setup();
    expect(await Promise.all([member.mutation(api.fundClaims.openDraft, { fundId }), member.mutation(api.fundClaims.openDraft, { fundId })])).toEqual([id, id]);
    await member.mutation(api.fundClaims.saveDraft, { ...ref, revision: 0, details: { description: "Started on my phone" } });
    await expect(member.mutation(api.fundClaims.saveDraft, { ...ref, revision: 0, details })).rejects.toThrow(/changed/);
    expect(await member.query(api.fundClaims.read, ref)).toMatchObject({ revision: 1, details: { description: "Started on my phone" } });
  });

  it("requires details, evidence, acknowledgement and consent in the submission mutation", async () => {
    const { member, ref, save, submit, upload, accept, t } = await setup();
    await save();
    await expect(submit()).rejects.toThrow(/agree to the current constitution/);
    await accept();
    await expect(submit()).rejects.toThrow(/Attach an estimate/);
    await expect(member.action(api.fundClaimFiles.upload, { ...ref, filename: "invoice.pdf", bytes: new Uint8Array([13, 14]).buffer })).rejects.toThrow(/Choose a PDF/);
    const first = await upload();
    const retry = await upload();
    expect(first).toBe(retry);
    await expect(member.mutation(api.fundClaims.submit, { ...ref, revision: 1, confirmedSharing: false })).rejects.toThrow(/Confirm who/);
    await submit();
    await submit();
    expect(await member.query(api.fundClaims.read, ref)).toMatchObject({ status: "submitted", evidence: [{ id: first }] });
    expect(await t.run((ctx) => ctx.db.get("fundClaims", ref.id))).toMatchObject({ versionId: expect.any(String), submittedAt: now });
  });

  it("gates submission when a scheduled mandatory version takes effect while leaving the draft readable", async () => {
    const { admin, member, ref, save, submit, accept, upload, fundId } = await setup();
    await accept();
    const draft = await admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: null, data: {
      summary: "Synthetic summary", text: "Synthetic text", changes: "Synthetic new rules", requiresAgreement: true,
      effective: { kind: "date", day: "2026-12-07" }, rules: proposedFundRules,
    } });
    const version = await admin.mutation(api.fundConstitutionAdmin.publish, {
      fundId, expected: draft, approvalReference: "Test approval",
    });
    await save();
    await upload();
    expect((await member.query(api.fundConstitution.memberStatus, { fundId }))?.needsAgreement).toBe(false);
    vi.setSystemTime(Date.UTC(2026, 11, 7));
    await expect(submit()).rejects.toThrow(/agree to the current constitution/);
    expect(await member.query(api.fundClaims.read, ref)).toMatchObject({ status: "draft" });
    await accept(version.id);
    await submit();
  });

  it("scopes submitted evidence to the claimant, administrators and active treasurers in the same fund", async () => {
    const { t, member, admin, peer, guest, treasurer, otherFundId, fundId, ref, save, accept, upload, submit,
      treasurerMembership, claimantMembership } = await setup();
    await accept();
    await save();
    const evidenceId = await upload();
    const file = { ...ref, evidenceId };
    expect(await treasurer.query(api.fundClaims.read, ref)).toBeNull();
    expect(await admin.query(api.fundClaims.read, ref)).toBeNull();
    await expect(treasurer.action(api.fundClaimFiles.download, file)).rejects.toThrow(/unavailable/);
    await submit();
    expect((await treasurer.query(api.fundClaims.list, { fundId, view: "review", paginationOpts })).page).toHaveLength(1);
    expect(await treasurer.query(api.fundClaims.read, ref)).toMatchObject({ claimant: "Test claimant" });
    const attachment = await treasurer.action(api.fundClaimFiles.download, file);
    expect(Buffer.from(attachment.base64, "base64")).toEqual(Buffer.from(invoice));
    expect(await admin.query(api.fundClaims.read, ref)).toMatchObject({ meetingAdmin: true, canEditOnBehalf: false });
    expect((await admin.action(api.fundClaimFiles.download, file)).base64).toBe(attachment.base64);
    for (const identity of [t, peer, guest]) {
      expect(await identity.query(api.fundClaims.read, ref)).toBeNull();
      await expect(identity.action(api.fundClaimFiles.download, file)).rejects.toThrow(/unavailable/);
    }
    await expect(member.action(api.fundClaimFiles.download, { ...file, fundId: otherFundId })).rejects.toThrow(/unavailable/);
    await t.run((ctx) => ctx.db.patch("fundMemberships", treasurerMembership, { roles: [] }));
    await expect(treasurer.action(api.fundClaimFiles.download, file)).rejects.toThrow(/unavailable/);
    await t.run((ctx) => ctx.db.patch("fundMemberships", claimantMembership, { status: "suspended" }));
    expect(await member.query(api.fundClaims.read, ref)).toBeNull();
    await expect(member.action(api.fundClaimFiles.download, file)).rejects.toThrow(/unavailable/);
  });

  it("uses the configured file limit and identifies images by bytes", async () => {
    vi.stubEnv("FUND_CLAIM_EVIDENCE_MAX_MB", "1");
    const { member, ref } = await setup();
    const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const oversized = new Uint8Array(1024 * 1024 + 1);
    oversized.set(pngHeader);
    expect(await member.query(api.fundClaims.read, ref)).toMatchObject({ evidenceMaxMb: 1 });
    await expect(member.action(api.fundClaimFiles.upload, { ...ref, bytes: oversized.buffer, filename: "big.png" })).rejects.toThrow(/1 MB/);
    const evidenceId = await member.action(api.fundClaimFiles.upload, {
      ...ref, bytes: new Uint8Array(pngHeader).buffer, filename: "image.jpg",
    });
    expect(await member.action(api.fundClaimFiles.download, { ...ref, evidenceId })).toMatchObject({ filename: "image.png", mimeType: "image/png" });
  });

  it("shares a draft only on request, permits a review exchange, and keeps a withdrawn claim in history", async () => {
    const { member, treasurer, peer, ref, save, upload, accept, submit } = await setup();
    await member.mutation(api.fundClaims.sendMessage, { ...ref, kind: "help", text: "Can you help with this synthetic invoice?" });
    expect(await treasurer.query(api.fundClaims.read, ref)).toMatchObject({ status: "draft", sharedWithTreasurers: true });
    expect((await peer.query(api.fundClaims.messages, { ...ref, paginationOpts })).page).toEqual([]);
    await treasurer.mutation(api.fundClaims.sendMessage, { ...ref, kind: "reply", text: "Yes, attach the synthetic invoice." });
    await accept();
    await save();
    await upload();
    await submit();
    await treasurer.mutation(api.fundClaims.sendMessage, { ...ref, kind: "request", text: "Which date did the expense occur?" });
    expect(await member.query(api.fundClaims.read, ref)).toMatchObject({ status: "needsInformation" });
    await member.mutation(api.fundClaims.sendMessage, { ...ref, kind: "reply", text: "On 5 December." });
    await member.mutation(api.fundClaims.withdraw, ref);
    expect(await treasurer.query(api.fundClaims.read, ref)).toMatchObject({ status: "withdrawn", submittedAt: now });
    expect((await member.query(api.fundClaims.messages, { ...ref, paginationOpts })).page).toHaveLength(4);
    await expect(upload()).rejects.toThrow(/unavailable/);
  });
});
