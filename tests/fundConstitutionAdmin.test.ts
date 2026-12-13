import { Buffer } from "node:buffer";
import { convexTest } from "convex-test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FunctionArgs } from "convex/server";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { constitutionBody, proposedFundRules, rulesText } from "../convex/constitutionRules";
import { digestSecret, inviteCodeDigest } from "../convex/lib/fundInviteSecrets";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const now = Date.UTC(2026, 11, 6, 12);
const page = { cursor: null, numItems: 16 };
type Draft = FunctionArgs<typeof api.fundConstitutionAdmin.save>["data"];
const draft: Draft = {
  summary: "Development summary",
  text: "Development constitution with the approved practices.",
  changes: "Revised rules for development.",
  effective: { kind: "immediate" },
  requiresAgreement: true,
  rules: proposedFundRules,
};
const token = "0b".repeat(32);

async function pdfText(base64: string) {
  const task = getDocument({ data: Uint8Array.from(Buffer.from(base64, "base64")) });
  try {
    const document = await task.promise;
    const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
      const page = await document.getPage(index + 1);
      return (await page.getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []).join(" ");
    }));
    return pages.join(" ").replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const accounts = await t.run(async (ctx) => ({
    admin: await ctx.db.insert("users", { email: "fixture-admin@example.test" }),
    member: await ctx.db.insert("users", { email: "fixture-member@example.test" }),
    other: await ctx.db.insert("users", { email: "fixture-other-fund@example.test" }),
  }));
  const signIn = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|session` });
  const [admin, member, other] = [signIn(accounts.admin), signIn(accounts.member), signIn(accounts.other)];
  const fundId = await t.mutation(internal.fundMembership.bootstrap, {
    key: "test-fund-constitution", name: "Test Fund", shortName: "Test fund",
    approvalReference: "Bootstrap test", userId: accounts.admin, authorizedBy: accounts.admin,
  });
  const otherFundId = await t.mutation(internal.fundMembership.bootstrap, {
    key: "separate-fund", name: "Other fund", shortName: "Other fund",
    approvalReference: "Bootstrap test", userId: accounts.other, authorizedBy: accounts.other,
  });
  const initialVersion = await t.mutation(internal.fundConstitution.publish, {
    fundId, publishedBy: accounts.admin, effectiveAt: now - 1000, summary: "Initial summary",
    text: "Immutable earlier constitution.", approvalReference: "Initial test",
  });
  await t.run((ctx) => ctx.db.insert("fundInvites", {
    fundId, email: "fixture-member@example.test", tokenDigest: digestSecret(token), createdBy: accounts.admin,
    expiresAt: now + 60_000, delivery: "sent", verification: { userId: accounts.member, expiresAt: now + 60_000 },
  }));
  const join = await member.mutation(api.fundConstitution.accept, {
    token, versionId: initialVersion, fullName: "Development Member", agreed: true,
  });
  if (join.kind !== "joined") throw new Error("Expected a membership from a verified invitation");
  async function publish(data: Draft = draft) {
    const expected = await admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: null, data });
    return admin.mutation(api.fundConstitutionAdmin.publish, { fundId, expected, approvalReference: "Authorised development test" });
  }
  return { t, accounts, fundId, otherFundId, admin, member, other, initialVersion, initialAcceptance: join.acceptanceId, publish };
}

describe("constitution administration", () => {
  it("preserves the published source and renders Markdown and the saved rule tiers in its PDF", async () => {
    const { member, fundId, publish } = await setup();
    const summary = "The fund helps with **urgent bills**.";
    const text = [
      "## How family support works",
      "- Save the **receipt**.\n  1. Share the receipt with the treasurer.",
      "| Example expense | Help available |\n| --- | ---: |\n| Heating repair | £125 |",
      "| Six A | Six B | Six C | Six D | Six E | Six F |\n| --- | --- | --- | --- | --- | --- |",
      "| Wide A | Wide B | Wide C | Wide D | Wide E | Wide F | Wide G |\n| --- | --- | --- | --- | --- | --- | --- |",
      "| Item | Support | C | D | E | F | G |\n| --- | --- | --- | --- | --- | --- | --- |\n| Boiler repair | **Urgent** *review* | | | | | |",
    ].join("\n\n");
    const rules = { ...draft.rules, monthlyContributionPence: 4800 };
    const { id } = await publish({ ...draft, summary, text, rules });
    const document = await member.query(api.fundConstitution.readVersion, { fundId, versionId: id });
    expect(document?.rules).toEqual({ ...rules, allowLoans: false });
    expect(document?.text).toBe(`${text}\n\n${rulesText(rules)}`);
    expect(constitutionBody(document?.text ?? "", document?.rules)).toBe(text);

    const accepted = await member.mutation(api.fundConstitution.acceptVersion, {
      fundId, versionId: id, fullName: "Fixture Member", agreed: true,
    });
    if (accepted.kind !== "accepted") throw new Error("Expected the member to accept this version");
    const agreement = await member.action(api.fundConstitutionPdf.downloadAgreement, { fundId, acceptanceId: accepted.acceptanceId });
    const constitution = await member.action(api.fundConstitutionPdf.download, { source: { kind: "member", fundId }, versionId: id });
    for (const pdf of [constitution, agreement]) {
      const rendered = await pdfText(pdf.base64);
      expect(rendered).toContain("How family support works");
      expect(rendered).toContain("Share the receipt with the treasurer.");
      expect(rendered).toContain("Example expense Help available Heating repair £125");
      expect(rendered).toContain("Six A Six B Six C Six D Six E Six F");
      expect(rendered).toContain("Wide A Wide B Wide C Wide D Wide E Wide F Wide G");
      expect(rendered).toContain("Item Boiler repair Support Urgent review");
      expect(rendered).toContain("Monthly contribution £48.00");
      expect(rendered).toContain("Available cash from Maximum per event Cash to keep");
      expect(rendered.match(/Rules used by the app/g)).toHaveLength(1);
      expect(rendered).not.toMatch(/##|\*\*|\| ---/);
    }
  });

  it("limits draft access to scoped administrators and atomically publishes only the reviewed revision", async () => {
    const { t, admin, member, other, fundId, initialVersion, accounts } = await setup();
    const original = await admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: null, data: draft });
    for (const unauthorised of [t, member, other]) {
      expect(await unauthorised.query(api.fundConstitutionAdmin.editor, { fundId })).toBeNull();
      await expect(unauthorised.mutation(api.fundConstitutionAdmin.save, { fundId, expected: original, data: draft })).rejects.toThrow(/administrator/);
      await expect(unauthorised.mutation(api.fundConstitutionAdmin.publish, {
        fundId, expected: original, approvalReference: "Rejected changes",
      })).rejects.toThrow(/administrator/);
    }
    const revision = await admin.mutation(api.fundConstitutionAdmin.save, {
      fundId, expected: original, data: { ...draft, text: "Edited development constitution." },
    });
    await expect(admin.mutation(api.fundConstitutionAdmin.save, { fundId, expected: original, data: draft })).rejects.toThrow(/changed/);
    await expect(admin.mutation(api.fundConstitutionAdmin.publish, {
      fundId, expected: original, approvalReference: "Stale revision",
    })).rejects.toThrow(/changed/);
    await expect(admin.mutation(api.fundConstitutionAdmin.publish, {
      fundId, expected: revision, approvalReference: "",
    })).rejects.toThrow(/approval reference/);
    const publish = await admin.mutation(api.fundConstitutionAdmin.publish, {
      fundId, expected: revision, approvalReference: "Test approval minutes",
    });
    expect((await admin.query(api.fundConstitutionAdmin.editor, { fundId }))?.draft).toBeNull();
    const [old, version] = await t.run(async (ctx) => [
      await ctx.db.get("constitutionVersions", initialVersion),
      await ctx.db.get("constitutionVersions", publish.id),
    ]);
    expect(old?.text).toBe("Immutable earlier constitution.");
    expect(version).toMatchObject({
      version: 2, rules: draft.rules, requiresAgreement: true, effectiveAt: now,
      approvalReference: "Test approval minutes", publishedBy: accounts.admin, changes: draft.changes,
    });
    expect(version?.text).toMatch(/Edited development constitution\.\s+Rules used by the app[\s\S]*Monthly contribution: £40\.00/);
    expect(version?.documentHash).toBe(digestSecret(JSON.stringify({ summary: version?.summary, text: version?.text })));
  });

  it("keeps scheduled text and rules private until London midnight and retains earlier member downloads", async () => {
    const { t, member, other, fundId, initialVersion, publish } = await setup();
    const date = { kind: "date", day: "2027-07-01" } as const;
    const scheduledAt = Date.UTC(2027, 5, 30, 23);
    const scheduled = await publish({ ...draft, effective: date, rules: { ...draft.rules, monthlyContributionPence: 4500 } });
    expect(scheduled.effectiveAt).toBe(scheduledAt);
    const current = { source: { kind: "member", fundId } as const };
    expect((await member.query(api.fundConstitution.current, current))?.document?.id).toBe(initialVersion);
    expect((await member.query(api.fundConstitution.history, { fundId, paginationOpts: page })).page.map((version) => version.id))
      .toEqual([initialVersion]);
    expect(await member.query(api.fundConstitution.readVersion, { fundId, versionId: scheduled.id })).toBeNull();
    expect(await member.query(internal.fundConstitution.pdfSource, { ...current, versionId: scheduled.id })).toBeNull();
    vi.setSystemTime(scheduledAt);
    expect((await member.query(api.fundConstitution.current, current))?.document).toMatchObject({
      id: scheduled.id, text: expect.stringContaining("Monthly contribution: £45.00"),
    });
    expect(await t.run((ctx) => ctx.db.get("constitutionVersions", scheduled.id)))
      .toMatchObject({ rules: { monthlyContributionPence: 4500 }, effectiveAt: scheduledAt });
    expect((await member.query(api.fundConstitution.history, { fundId, paginationOpts: page })).page.map((version) => version.id))
      .toEqual([scheduled.id, initialVersion]);
    expect(await member.query(internal.fundConstitution.pdfSource, { ...current, versionId: initialVersion }))
      .toMatchObject({ text: "Immutable earlier constitution." });
    expect(await other.query(api.fundConstitution.readVersion, { fundId, versionId: initialVersion })).toBeNull();
  });

  it("preserves pending agreement across informational updates and records one renewal for the current version", async () => {
    const { t, member, other, fundId, initialAcceptance, publish } = await setup();
    const required = await publish();
    vi.setSystemTime(now + 1000);
    const information = await publish({ ...draft, requiresAgreement: false });
    const before = await member.query(api.fundConstitution.memberStatus, { fundId });
    expect(before).toMatchObject({ activeId: information.id, needsAgreement: true, suggestedName: "Development Member" });
    expect(await member.query(api.workspaces.getFundHome, { fundId })).toMatchObject({ fundId });
    expect((await member.query(api.fundAgreements.list, { fundId, view: "mine", paginationOpts: page })).page)
      .toMatchObject([{ id: initialAcceptance, version: 1 }]);
    const consent = { fundId, versionId: information.id, agreed: true, fullName: "Development Member" };
    expect(await other.mutation(api.fundConstitution.acceptVersion, consent)).toEqual({ kind: "unavailable" });
    expect(await member.mutation(api.fundConstitution.acceptVersion, { ...consent, versionId: required.id })).toEqual({ kind: "reviewCurrent" });
    const [first, retry] = await Promise.all([
      member.mutation(api.fundConstitution.acceptVersion, consent), member.mutation(api.fundConstitution.acceptVersion, consent),
    ]);
    expect(retry).toEqual(first);
    expect((await member.query(api.fundConstitution.memberStatus, { fundId }))?.needsAgreement).toBe(false);
    if (first.kind !== "accepted") throw new Error("Expected a renewal");
    await t.run(async (ctx) => {
      expect(await ctx.db.get("constitutionAcceptances", first.acceptanceId)).toMatchObject({
        versionId: information.id, verifiedEmail: "fixture-member@example.test",
      });
      const messages = await ctx.db.query("fundAgreementEmails")
        .withIndex("by_acceptance", (q) => q.eq("acceptanceId", first.acceptanceId)).take(2);
      expect(messages).toMatchObject([{ status: "pending" }]);
    });
  });

  it("records a bootstrap member’s agreement without using an unverified address for email", async () => {
    const { admin, t, fundId, publish, member } = await setup();
    const active = await publish();
    const result = await admin.mutation(api.fundConstitution.acceptVersion, {
      fundId, versionId: active.id, fullName: "Bootstrap Administrator", agreed: true,
    });
    if (result.kind !== "accepted") throw new Error("Expected an administrator agreement");
    await t.run(async (ctx) => {
      expect((await ctx.db.get("constitutionAcceptances", result.acceptanceId))?.verifiedEmail).toBeUndefined();
      expect(await ctx.db.query("fundAgreementEmails").withIndex("by_acceptance",
        (q) => q.eq("acceptanceId", result.acceptanceId)).unique()).toMatchObject({ status: "suppressed" });
    });
    const agreement = { fundId, acceptanceId: result.acceptanceId };
    const pdf = await admin.action(api.fundConstitutionPdf.downloadAgreement, agreement);
    expect(pdf.filename).toBe("fund-agreement-v2.pdf");
    vi.stubEnv("FUND_EMAIL_TEST_RECIPIENTS", "fixture-admin@example.test");
    const salt = "synthetic-salt";
    const code = "01234567";
    const request = { ...agreement, salt, digest: inviteCodeDigest(salt, code) };
    await expect(member.mutation(internal.fundAgreements.prepareDeliveryCode, request)).rejects.toThrow(/unavailable/);
    expect(await admin.mutation(internal.fundAgreements.prepareDeliveryCode, request)).toBe("fixture-admin@example.test");
    await expect(admin.mutation(internal.fundAgreements.prepareDeliveryCode, request)).rejects.toThrow(/Wait/);
    expect(await member.mutation(api.fundAgreements.verifyDeliveryCode, { ...agreement, code })).toBe(false);
    expect(await admin.mutation(api.fundAgreements.verifyDeliveryCode, { ...agreement, code: "12345678" })).toBe(false);
    expect(await admin.mutation(api.fundAgreements.verifyDeliveryCode, { ...agreement, code })).toBe(true);
    expect(await admin.mutation(api.fundAgreements.verifyDeliveryCode, { ...agreement, code })).toBe(false);
    expect(await admin.action(api.fundConstitutionPdf.downloadAgreement, agreement)).toEqual(pdf);
    await t.run(async (ctx) => {
      expect(await ctx.db.get("constitutionAcceptances", agreement.acceptanceId)).toMatchObject({ deliveryEmail: "fixture-admin@example.test" });
      const emails = await ctx.db.query("fundAgreementEmails").withIndex("by_acceptance",
        (q) => q.eq("acceptanceId", agreement.acceptanceId)).order("desc").take(2);
      expect(emails.map(({ status }) => status)).toEqual(["pending", "suppressed"]);
    });
  });
});

describe("shared supporting documents", () => {
  it("validates PDFs and serves them only to current members of the owning fund", async () => {
    const { t, admin, member, other, accounts, fundId, otherFundId } = await setup();
    const pdf = new TextEncoder().encode("%PDF-1.4\nDevelopment test document\n%%EOF").buffer;
    const args = { fundId, title: "Development notes", filename: "notes.pdf", pdf };
    await expect(member.action(api.fundDocumentFiles.upload, args)).rejects.toThrow(/administrator/);
    await expect(admin.action(api.fundDocumentFiles.upload, { ...args, pdf: new TextEncoder().encode("Not a PDF").buffer })).rejects.toThrow(/Choose a PDF/);
    const id = await admin.action(api.fundDocumentFiles.upload, args);
    expect((await member.query(api.fundDocuments.list, { fundId, paginationOpts: page })).page)
      .toMatchObject([{ id, title: "Development notes" }]);
    expect((await other.query(api.fundDocuments.list, { fundId, paginationOpts: page })).page).toEqual([]);
    await expect(other.action(api.fundDocumentFiles.download, { fundId, id })).rejects.toThrow(/unavailable/);
    await expect(other.action(api.fundDocumentFiles.download, { fundId: otherFundId, id })).rejects.toThrow(/unavailable/);
    expect(await member.action(api.fundDocumentFiles.download, { fundId, id })).toEqual({
      filename: "notes.pdf", base64: Buffer.from(pdf).toString("base64"),
    });
    await t.run(async (ctx) => {
      const membership = await ctx.db.query("fundMemberships").withIndex("by_fund_and_user",
        (q) => q.eq("fundId", fundId).eq("userId", accounts.member)).unique();
      if (!membership) throw new Error("Expected a membership");
      await ctx.db.patch("fundMemberships", membership._id, { status: "suspended" });
    });
    await expect(member.action(api.fundDocumentFiles.download, { fundId, id })).rejects.toThrow(/unavailable/);
  });
});
