import { convexTest } from "convex-test";
import { Buffer } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { digestSecret } from "../convex/lib/fundInviteSecrets";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const now = Date.UTC(2026, 11, 6, 12);
const summary = "A private fund for test expenses.";
const text = "Development constitution\n\n1. The fund’s test balance starts at £20.\n\n2. Members must review the rules.";
const token = "ab".repeat(32);
const source = { kind: "invitation", token } as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { adminId, recipientId, otherId, guestId, anotherAdminId } = await t.run(async (ctx) => ({
    adminId: await ctx.db.insert("users", { email: "admin@example.test" }),
    recipientId: await ctx.db.insert("users", { email: "Recipient@example.test" }),
    otherId: await ctx.db.insert("users", { email: "other@example.test" }),
    guestId: await ctx.db.insert("users", { email: "recipient@example.test", isAnonymous: true }),
    anotherAdminId: await ctx.db.insert("users", { email: "outside-admin@example.test" }),
  }));
  const bootstrap = { key: "development-fund", name: "Test Fund", shortName: "Fund", approvalReference: "Test approval", userId: adminId, authorizedBy: adminId };
  const fundId = await t.mutation(internal.fundMembership.bootstrap, bootstrap);
  const elsewhere = await t.mutation(internal.fundMembership.bootstrap, { ...bootstrap, key: "elsewhere-fund", userId: anotherAdminId, authorizedBy: anotherAdminId });
  const inviteId = await t.run((ctx) => ctx.db.insert("fundInvites", {
    fundId, email: "recipient@example.test", tokenDigest: digestSecret(token), createdBy: adminId,
    expiresAt: now + 3600_000, delivery: "sent",
  }));
  const signIn = (id: Id<"users">) => t.withIdentity({ subject: `${id}|session` });
  const publish = (effectiveAt = now - 1000, body = text) => t.mutation(internal.fundConstitution.publish, {
    fundId, publishedBy: adminId, summary, text: body, effectiveAt, approvalReference: "Test approval",
  });
  const verify = (expiresAt = now + 1800_000) => t.run((ctx) => ctx.db.patch("fundInvites", inviteId, {
    verification: { userId: recipientId, expiresAt },
  }));
  return {
    t, adminId, recipientId, anotherAdminId, fundId, elsewhere, inviteId, publish, verify,
    admin: signIn(adminId), recipient: signIn(recipientId), other: signIn(otherId), guest: signIn(guestId),
  };
}

describe("constitution and accession", () => {
  it("only exposes the current document and PDF to a verified invitee or active member", async () => {
    const { t, recipient, admin, other, guest, fundId, publish, verify } = await setup();
    const versionId = await publish(undefined, text.replace(/\n/g, "\r\n"));
    await publish(now + 2000, "Future version");
    const memberSource = { kind: "member", fundId } as const;
    expect(await recipient.query(api.fundConstitution.current, { source })).toBeNull();
    await verify();
    const current = await recipient.query(api.fundConstitution.current, { source });
    expect(current).toEqual({
      document: { id: versionId, version: 1, fundName: "Test Fund", summary, text, effectiveAt: now - 1000 },
      refreshAfterMs: 2000,
    });
    expect((await admin.query(api.fundConstitution.current, { source: memberSource }))?.document).toEqual(current?.document);
    expect(await recipient.query(api.fundConstitution.current, { source: memberSource })).toBeNull();
    for (const account of [t, guest, other]) {
      expect(await account.query(api.fundConstitution.current, { source })).toBeNull();
      expect(await account.query(internal.fundConstitution.pdfSource, { source, versionId })).toBeNull();
    }
    await expect(other.action(api.fundConstitutionPdf.download, { source, versionId })).rejects.toThrow(/unavailable/);
    const file = await recipient.action(api.fundConstitutionPdf.download, { source, versionId });
    expect(file.filename).toBe("fund-constitution-v1.pdf");
    expect(Buffer.from(file.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("rejects a stale or cross-fund version even when a future version becomes effective with the form open", async () => {
    const { t, recipient, anotherAdminId, elsewhere, publish, verify, fundId } = await setup();
    const oldId = await publish();
    const newId = await publish(now + 3000, "Current rules after the effective time.");
    const otherVersion = await t.mutation(internal.fundConstitution.publish, {
      fundId: elsewhere, publishedBy: anotherAdminId, text, summary, effectiveAt: now, approvalReference: "Separate fund",
    });
    await verify();
    vi.setSystemTime(now + 3000);
    const consent = { token, fullName: "Test Member", agreed: true };
    expect(await recipient.mutation(api.fundConstitution.accept, { ...consent, versionId: oldId })).toEqual({ kind: "reviewCurrent" });
    expect(await recipient.mutation(api.fundConstitution.accept, { ...consent, versionId: otherVersion })).toEqual({ kind: "reviewCurrent" });
    expect(await recipient.query(internal.fundConstitution.pdfSource, { source, versionId: oldId })).toBeNull();
    expect(await recipient.query(internal.fundConstitution.pdfSource, { source, versionId: otherVersion })).toBeNull();
    expect(await recipient.query(api.workspaces.getFundHome, { fundId })).toBeNull();
    expect((await recipient.query(api.fundConstitution.current, { source }))?.document?.id).toBe(newId);
    expect(await recipient.mutation(api.fundConstitution.accept, { ...consent, versionId: newId })).toMatchObject({ kind: "joined", fundId });
  });

  it("commits one acceptance, membership, confirmation job and last-opened workspace across retries", async () => {
    const { t, adminId, recipient, recipientId, inviteId, fundId, publish, verify, other } = await setup();
    const versionId = await publish();
    await verify();
    await recipient.mutation(api.workspaces.setOpeningWorkspace, { workspace: { kind: "budget" } });
    await recipient.mutation(api.settings.updateCurrency, { currency: "EUR" });
    const request = { token, versionId, fullName: "  Test Member  ", agreed: true };
    await expect(recipient.mutation(api.fundConstitution.accept, { ...request, agreed: false })).rejects.toThrow(/agreement box/);
    const results = await Promise.all([
      recipient.mutation(api.fundConstitution.accept, request),
      recipient.mutation(api.fundConstitution.accept, request),
    ]);
    const first = results[0];
    if (first?.kind !== "joined") throw new Error("Expected an accepted invitation");
    expect(results[1]).toEqual(first);
    expect(await recipient.mutation(api.fundConstitution.accept, { ...request, fullName: "Changed on retry" })).toEqual(first);
    expect(await other.mutation(api.fundConstitution.accept, request)).toEqual({ kind: "unavailable" });
    expect(await recipient.query(api.fundInvitations.status, { token })).toEqual({ kind: "unavailable" });
    expect(await recipient.query(api.workspaces.getFundHome, { fundId })).toMatchObject({ fundId });
    expect(await recipient.query(api.workspaces.getOpeningSettings)).toEqual({
      openingWorkspace: { kind: "budget" }, lastWorkspace: { kind: "fund", fundId },
    });
    expect(await recipient.query(api.settings.getUserSettings)).toEqual({ currency: "EUR" });
    expect(await t.run((ctx) => ctx.db.get("users", recipientId))).toMatchObject({ name: "Test Member" });
    await t.run(async (ctx) => {
      const acceptances = await ctx.db.query("constitutionAcceptances")
        .withIndex("by_invitation", (q) => q.eq("invitationId", inviteId)).take(2);
      const acceptance = acceptances[0];
      if (!acceptance) throw new Error("Expected a recorded acceptance");
      expect(acceptances).toHaveLength(1);
      expect(acceptance).toMatchObject({
        _id: first.acceptanceId, userId: recipientId, versionId, version: 1, fullName: "Test Member",
        verifiedEmail: "recipient@example.test", documentHash: digestSecret(JSON.stringify({ summary, text })), acceptedAt: now,
      });
      expect(await ctx.db.get("fundInvites", inviteId)).toMatchObject({ consumedBy: recipientId, consumedAt: now });
      expect(await ctx.db.get("fundMemberships", acceptance.membershipId)).toMatchObject({ fundId, userId: recipientId, status: "active", roles: [] });
      const audit = await ctx.db.query("fundMembershipEvents")
        .withIndex("by_membership_and_at", (q) => q.eq("membershipId", acceptance.membershipId)).take(2);
      expect(audit).toMatchObject([{ actorId: adminId, after: { status: "active", roles: [] } }]);
      const jobs = await ctx.db.query("fundAgreementEmails")
        .withIndex("by_acceptance", (q) => q.eq("acceptanceId", first.acceptanceId)).take(2);
      expect(jobs).toMatchObject([{ fundId, acceptanceId: first.acceptanceId, status: "pending" }]);
    });
  });

  it("saves the name entered while accepting an invitation", async () => {
    const { t, recipient, recipientId, fundId, publish, verify } = await setup();
    const versionId = await publish();
    await verify();
    await t.run((ctx) => ctx.db.patch("users", recipientId, { name: "Old name" }));
    const request = { token, versionId, agreed: true };
    await expect(recipient.mutation(api.fundConstitution.accept, { ...request, fullName: "A".repeat(81) })).rejects.toThrow(/80 characters/);
    expect(await recipient.query(api.workspaces.getFundHome, { fundId })).toBeNull();
    expect(await t.run((ctx) => ctx.db.get("users", recipientId))).toMatchObject({ name: "Old name" });
    await recipient.mutation(api.fundConstitution.accept, { ...request, fullName: "  Ada Invitee  " });
    expect(await t.run((ctx) => ctx.db.get("users", recipientId))).toMatchObject({ name: "Ada Invitee" });
    await recipient.mutation(api.fundConstitution.accept, { ...request, fullName: "Changed after joining" });
    expect(await t.run((ctx) => ctx.db.get("users", recipientId))).toMatchObject({ name: "Ada Invitee" });
  });

  it("cannot accept after verification expires, an invitation is revoked, or membership is inactive", async () => {
    const { t, admin, recipient, recipientId, inviteId, fundId, publish, verify } = await setup();
    const versionId = await publish();
    const request = { token, versionId, fullName: "Test Member", agreed: true };
    await verify(now + 1000);
    vi.setSystemTime(now + 1000);
    expect(await recipient.mutation(api.fundConstitution.accept, request)).toEqual({ kind: "verifyAgain" });
    await verify();
    const inactiveId = await t.run((ctx) => ctx.db.insert("fundMemberships", {
      fundId, userId: recipientId, status: "suspended", roles: ["treasurer"],
    }));
    expect(await recipient.mutation(api.fundConstitution.accept, request)).toEqual({ kind: "unavailable" });
    expect(await recipient.query(internal.fundConstitution.pdfSource, { source: { kind: "member", fundId }, versionId })).toBeNull();
    await t.run((ctx) => ctx.db.delete("fundMemberships", inactiveId));
    await admin.mutation(api.fundInvitations.revoke, { fundId, id: inviteId });
    expect(await recipient.mutation(api.fundConstitution.accept, request)).toEqual({ kind: "unavailable" });
    expect(await recipient.query(api.fundConstitution.current, { source })).toBeNull();
    expect(await recipient.query(api.workspaces.getFundHome, { fundId })).toBeNull();
  });

  it("publishes append-only fund versions under the authority of an active administrator", async () => {
    const { t, fundId, anotherAdminId, publish } = await setup();
    await expect(t.mutation(internal.fundConstitution.publish, {
      fundId, publishedBy: anotherAdminId, text, summary, effectiveAt: now, approvalReference: "Test approval",
    })).rejects.toThrow(/administrator/);
    const first = await publish();
    await expect(publish()).rejects.toThrow(/after the latest/);
    const second = await publish(now, "New version");
    const records = await t.run(async (ctx) => [
      await ctx.db.get("constitutionVersions", first),
      await ctx.db.get("constitutionVersions", second),
    ]);
    expect(records).toMatchObject([{ version: 1, text }, { version: 2, text: "New version" }]);
  });
});
