import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { InviteSource } from "../convex/lib/fundInviteAccess";
import { digestSecret } from "../convex/lib/fundInviteSecrets";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const paginationOpts = { cursor: null, numItems: 20 };
const mail = vi.hoisted(() => ({
  send: vi.fn<(payload: { to: string[]; text: string }) => Promise<{ error: null | { message: string } }>>(),
}));
vi.mock("resend", () => ({ Resend: class { emails = { send: mail.send }; } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
  vi.stubEnv("RESEND_API_KEY", "test");
  vi.stubEnv("AUTH_EMAIL_FROM", "Test <sender@example.test>");
  vi.stubEnv("APP_URL", "https://budget.example.test");
  vi.stubEnv("FUND_EMAIL_TEST_RECIPIENTS", "invitee@example.test");
  mail.send.mockReset().mockResolvedValue({ error: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { adminId, inviteeId, duplicateId, otherId, guestId } = await t.run(async (ctx) => ({
    adminId: await ctx.db.insert("users", { email: "admin@example.test" }),
    inviteeId: await ctx.db.insert("users", { email: "Invitee@Example.Test" }),
    duplicateId: await ctx.db.insert("users", { email: "invitee@example.test" }),
    otherId: await ctx.db.insert("users", { email: "other@example.test" }),
    guestId: await ctx.db.insert("users", { email: "invitee@example.test", isAnonymous: true }),
  }));
  const signedIn = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|session` });
  const bootstrap = { key: "test-fund", name: "Test Fund", shortName: "Fund", approvalReference: "Test approval", userId: adminId, authorizedBy: adminId };
  const fundId = await t.mutation(internal.fundMembership.bootstrap, bootstrap);
  const otherFundId = await t.mutation(internal.fundMembership.bootstrap, { ...bootstrap, key: "other-fund", userId: otherId, authorizedBy: otherId });
  const admin = signedIn(adminId);
  const invitee = signedIn(inviteeId);
  async function send(recipient: { email: string } | { replace: Id<"fundInvites"> } = { email: " INVITEE@example.test " }) {
    await admin.action(api.fundInviteEmail.send, { fundId, recipient });
    const token = mail.send.mock.lastCall?.[0].text.match(/#([a-f0-9]{64})/)?.[1];
    if (!token) throw new Error("Expected an invitation link in the test email");
    return token;
  }
  async function requestCode(source: string | InviteSource) {
    await invitee.action(api.fundInviteEmail.requestCode, typeof source === "string" ? { token: source } : source);
    const code = mail.send.mock.lastCall?.[0].text.match(/\b\d{8}\b/)?.[0];
    if (!code) throw new Error("Expected a verification code in the test email");
    return code;
  }
  async function inviteId(token: string) {
    const row = await t.run((ctx) => ctx.db.query("fundInvites")
      .withIndex("by_token_digest", (q) => q.eq("tokenDigest", digestSecret(token))).unique());
    if (!row) throw new Error("Expected a stored invitation");
    return row._id;
  }
  return { t, admin, invitee, inviteeId, duplicate: signedIn(duplicateId), other: signedIn(otherId), guest: signedIn(guestId),
    bootstrap, fundId, otherFundId, send, requestCode, inviteId };
}

describe("fund invitations", () => {
  it("requires a scoped admin and restricts a forwarded link to the intended regular account", async () => {
    const { t, admin, invitee, other, guest, fundId, send, requestCode } = await setup();
    for (const reader of [t, invitee, other, guest]) {
      expect((await reader.query(api.fundInvitations.list, { fundId, paginationOpts })).page).toEqual([]);
      await expect(reader.action(api.fundInviteEmail.send, { fundId, recipient: { email: "x@example.test" } })).rejects.toThrow(/administrator/);
    }
    expect(mail.send).not.toHaveBeenCalled();
    const token = await send();
    expect(mail.send.mock.lastCall?.[0].to).toEqual(["invitee@example.test"]);
    expect(await t.query(api.fundInvitations.status, { token })).toEqual({ kind: "unavailable" });
    expect(await guest.query(api.fundInvitations.status, { token })).toEqual({ kind: "unavailable" });
    expect(await other.query(api.fundInvitations.status, { token })).toEqual({ kind: "wrongAccount" });
    await expect(other.action(api.fundInviteEmail.requestCode, { token })).rejects.toThrow(/unavailable/);
    const code = await requestCode(token);
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code })).toBe("verified");
    expect(await invitee.query(api.fundInvitations.status, { token })).toEqual({ kind: "verified", fundName: "Test Fund" });
    expect(await invitee.query(api.workspaces.getFundHome, { fundId })).toBeNull();
    expect((await invitee.query(api.workspaces.listFunds, { paginationOpts })).page).toEqual([]);
    expect((await admin.query(api.fundInvitations.list, { fundId, paginationOpts })).page[0]).toMatchObject({ delivery: "sent" });
  });

  it("binds verification to one account and rejects code replays and expired codes", async () => {
    const { invitee, duplicate, send, requestCode } = await setup();
    const token = await send();
    const first = await requestCode(token);
    expect(await duplicate.mutation(api.fundInvitations.verifyCode, { token, code: first })).toBe("invalidCode");
    vi.advanceTimersByTime(10 * 60_000);
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code: first })).toBe("invalidCode");
    const second = await requestCode(token);
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code: second })).toBe("verified");
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code: second })).toBe("invalidCode");
    expect(await duplicate.query(api.fundInvitations.status, { token })).toEqual({ kind: "eligible", hasCode: false });
    await expect(duplicate.action(api.fundInviteEmail.requestCode, { token })).rejects.toThrow(/unavailable/);
    expect(await invitee.query(api.fundInvitations.status, { token })).toEqual({ kind: "verified", fundName: "Test Fund" });
  });

  it("discovers invitations by account and verifies email before granting access or accepting", async () => {
    const { t, invitee, duplicate, admin, other, guest, fundId, send, requestCode, inviteId, bootstrap } = await setup();
    const token = await send();
    const invitationId = await inviteId(token);
    const invite = { invitationId };
    const source = { kind: "invitation", invitationId } as const;
    const versionId = await t.mutation(internal.fundConstitution.publish, {
      fundId, publishedBy: bootstrap.userId, summary: "Test Fund rules", text: "Synthetic rules for the invitation.",
      effectiveAt: Date.now(), approvalReference: "Test family approval",
    });
    expect((await invitee.query(api.fundInvitations.pending, { paginationOpts })).page).toMatchObject([{ id: invitationId, expiresAt: expect.any(Number) }]);
    for (const reader of [t, admin, other, guest]) {
      expect((await reader.query(api.fundInvitations.pending, { paginationOpts })).page).toEqual([]);
      expect(await reader.query(api.fundInvitations.status, invite)).toEqual({ kind: "unavailable" });
      expect(await reader.mutation(api.fundInvitations.decline, invite)).toBe("unavailable");
    }
    expect(await invitee.query(api.fundInvitations.status, invite)).toEqual({ kind: "eligible", hasCode: false });
    expect(await invitee.query(api.fundConstitution.current, { source })).toBeNull();
    const accept = { invitationId, versionId, fullName: "Test Invitee", agreed: true };
    expect(await invitee.mutation(api.fundConstitution.accept, accept)).toEqual({ kind: "verifyAgain" });
    const code = await requestCode(invite);
    expect(await duplicate.mutation(api.fundInvitations.verifyCode, { ...invite, code })).toBe("invalidCode");
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { ...invite, code })).toBe("verified");
    expect(await invitee.query(api.fundInvitations.status, invite)).toEqual({ kind: "verified", fundName: "Test Fund" });
    expect(await invitee.query(api.fundConstitution.current, { source })).toMatchObject({ document: { id: versionId } });
    expect(await invitee.mutation(api.fundConstitution.accept, accept)).toMatchObject({ kind: "joined", fundId });
    expect((await invitee.query(api.fundInvitations.pending, { paginationOpts })).page).toEqual([]);
    expect(await invitee.query(api.workspaces.getFundHome, { fundId })).toMatchObject({ fundId });
  });

  it("declines a verified invitation, removes it from the inbox and allows a fresh invitation", async () => {
    const { invitee, duplicate, admin, fundId, send, requestCode, inviteId } = await setup();
    const token = await send();
    const invitationId = await inviteId(token);
    const invite = { invitationId };
    expect(await invitee.mutation(api.fundInvitations.decline, invite)).toBe("verifyAgain");
    const code = await requestCode(invite);
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code })).toBe("verified");
    expect(await duplicate.mutation(api.fundInvitations.decline, invite)).toBe("verifyAgain");
    expect(await invitee.mutation(api.fundInvitations.decline, invite)).toBe("declined");
    expect(await invitee.query(api.fundInvitations.status, { token })).toEqual({ kind: "unavailable" });
    expect((await invitee.query(api.fundInvitations.pending, { paginationOpts })).page).toEqual([]);
    expect((await admin.query(api.fundInvitations.list, { fundId, paginationOpts })).page[0]).toMatchObject({ declined: true, used: false });
    expect(await invitee.query(api.workspaces.getFundHome, { fundId })).toBeNull();
    const next = await send();
    expect((await invitee.query(api.fundInvitations.pending, { paginationOpts })).page).toMatchObject([{ id: await inviteId(next) }]);
  });

  it("keeps dashboard challenges and quotas separate from other accounts and the emailed link", async () => {
    const { invitee, duplicate, send, requestCode, inviteId } = await setup();
    const token = await send();
    const invitationId = await inviteId(token);
    const linkCode = await requestCode(token);
    const dashboardCode = await requestCode({ invitationId });
    for (let index = 0; index < 5; index++) {
      await duplicate.action(api.fundInviteEmail.requestCode, { invitationId });
      vi.advanceTimersByTime(61_000);
    }
    await expect(duplicate.action(api.fundInviteEmail.requestCode, { invitationId })).rejects.toThrow(/Too many/);
    expect(await invitee.query(api.fundInvitations.status, { token })).toMatchObject({ hasCode: true });
    expect(await invitee.query(api.fundInvitations.status, { invitationId })).toMatchObject({ hasCode: true });
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code: linkCode })).toBe("verified");
    expect(await duplicate.mutation(api.fundInvitations.verifyCode, { invitationId, code: dashboardCode })).toBe("invalidCode");
  });

  it("limits code sends and failures, including across replacements", async () => {
    const { invitee, send, requestCode, inviteId } = await setup();
    const token = await send();
    const code = await requestCode(token);
    const wrong = code === "11111111" ? "22222222" : "11111111";
    await expect(invitee.action(api.fundInviteEmail.requestCode, { token })).rejects.toThrow(/Too many/);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code: wrong })).toBe("invalidCode");
    }
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token, code })).toBe("invalidCode");
    const replacement = await send({ replace: await inviteId(token) });
    await expect(invitee.action(api.fundInviteEmail.requestCode, { token: replacement })).rejects.toThrow(/Too many/);
    for (let request = 0; request < 4; request += 1) {
      vi.advanceTimersByTime(60_000);
      await requestCode(replacement);
    }
    vi.advanceTimersByTime(60_000);
    await expect(invitee.action(api.fundInviteEmail.requestCode, { token: replacement })).rejects.toThrow(/Too many/);
  });

  it("invalidates in-progress onboarding on replacement or revocation and denies consumed invitations", async () => {
    const { t, admin, invitee, inviteeId, fundId, send, requestCode, inviteId } = await setup();
    const first = await send();
    const code = await requestCode(first);
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token: first, code })).toBe("verified");
    const second = await send({ replace: await inviteId(first) });
    expect(await invitee.query(api.fundInvitations.status, { token: first })).toEqual({ kind: "unavailable" });
    expect(await invitee.query(api.fundInvitations.status, { token: second })).toEqual({ kind: "eligible", hasCode: false });
    vi.advanceTimersByTime(60_000);
    const secondCode = await requestCode(second);
    await admin.mutation(api.fundInvitations.revoke, { fundId, id: await inviteId(second) });
    expect(await invitee.mutation(api.fundInvitations.verifyCode, { token: second, code: secondCode })).toBe("unavailable");
    const third = await send();
    const thirdId = await inviteId(third);
    await t.run((ctx) => ctx.db.patch("fundInvites", thirdId, { consumedAt: Date.now(), consumedBy: inviteeId }));
    expect(await invitee.query(api.fundInvitations.status, { token: third })).toEqual({ kind: "unavailable" });
  });

  it("treats expired invites as unavailable and cannot reactivate a suspended member", async () => {
    const { t, invitee, inviteeId, fundId, send } = await setup();
    const expired = await send();
    vi.advanceTimersByTime(7 * 24 * 60 * 60_000);
    expect(await invitee.query(api.fundInvitations.status, { token: expired })).toEqual({ kind: "unavailable" });
    const active = await send();
    await t.run((ctx) => ctx.db.insert("fundMemberships", {
      fundId, userId: inviteeId, status: "suspended", roles: [],
    }));
    expect(await invitee.query(api.fundInvitations.status, { token: active })).toEqual({ kind: "unavailable" });
    await expect(invitee.action(api.fundInviteEmail.requestCode, { token: active })).rejects.toThrow(/unavailable/);
    expect(await invitee.query(api.workspaces.getFundHome, { fundId })).toBeNull();
  });

  it("records provider failure without leaking tokens or creating membership", async () => {
    const { admin, invitee, fundId } = await setup();
    mail.send.mockResolvedValueOnce({ error: { message: "delivery failed" } });
    await expect(admin.action(api.fundInviteEmail.send, { fundId, recipient: { email: "invitee@example.test" } })).rejects.toThrow(/couldn’t be sent/);
    const { page } = await admin.query(api.fundInvitations.list, { fundId, paginationOpts });
    expect(page[0]).toMatchObject({ delivery: "failed" });
    expect(page[0]).not.toHaveProperty("tokenDigest");
    expect(await invitee.query(api.workspaces.getFundHome, { fundId })).toBeNull();
  });

  it("explains recipient restrictions without creating or replacing an invitation", async () => {
    const { admin, invitee, fundId, inviteId, send } = await setup();
    const recipient = { email: "invitee@example.test" };
    const token = await send(recipient);
    const id = await inviteId(token);
    mail.send.mockClear();
    vi.stubEnv("FUND_EMAIL_TEST_RECIPIENTS", "");

    await expect(admin.action(api.fundInviteEmail.send, { fundId, recipient })).rejects.toThrow(/approved test addresses/);
    await expect(admin.action(api.fundInviteEmail.send, { fundId, recipient: { replace: id } })).rejects.toThrow(/approved test addresses/);
    expect(mail.send).not.toHaveBeenCalled();
    const { page } = await admin.query(api.fundInvitations.list, { fundId, paginationOpts });
    expect(page).toMatchObject([{ id, delivery: "sent", revoked: false }]);
    expect(await invitee.query(api.fundInvitations.status, { token })).toMatchObject({ kind: "eligible" });

    vi.stubEnv("FUND_EMAIL_TEST_RECIPIENTS", undefined);
    await expect(admin.action(api.fundInviteEmail.send, { fundId, recipient: { replace: id } })).resolves.toBeNull();
    expect(mail.send).toHaveBeenCalledOnce();
  });
});

describe("fund membership administration", () => {
  it("audits bootstrap and scoped role changes, protects the last administrator and denies suspended members", async () => {
    const { t, admin, invitee, inviteeId, other, fundId, otherFundId, bootstrap, send } = await setup();
    await expect(t.mutation(internal.fundMembership.bootstrap, bootstrap)).rejects.toThrow(/already/);
    const { page } = await admin.query(api.fundMembership.list, { fundId, paginationOpts });
    const owner = page[0];
    if (!owner) throw new Error("Expected the bootstrap administrator");
    const membershipId = await t.run((ctx) => ctx.db.insert("fundMemberships", {
      fundId, userId: inviteeId, status: "active", roles: [],
    }));
    const reason = "Approved by the test fund";
    await expect(admin.mutation(api.fundMembership.change, {
      fundId, membershipId: owner.id, reason, change: { kind: "roles", roles: ["administrator", "treasurer"] },
    })).rejects.toThrow(/another fund administrator/);
    await expect(admin.mutation(api.fundMembership.change, { fundId, membershipId: owner.id, reason, change: { kind: "remove" } })).rejects.toThrow(/keep an active/);
    await expect(other.mutation(api.fundMembership.change, { fundId: otherFundId, membershipId, reason, change: { kind: "remove" } })).rejects.toThrow(/unavailable/);
    await admin.mutation(api.fundMembership.change, { fundId, membershipId, reason, change: { kind: "roles", roles: ["treasurer", "administrator"] } });
    expect(await invitee.query(api.fundMembership.canManage, { fundId })).toBe(true);
    await invitee.mutation(api.fundMembership.change, { fundId, membershipId: owner.id, reason, change: { kind: "suspend" } });
    expect(await admin.query(api.workspaces.getFundHome, { fundId })).toBeNull();
    await expect(admin.mutation(api.fundMembership.change, { fundId, membershipId, reason, change: { kind: "remove" } })).rejects.toThrow(/administrator/);
    await expect(invitee.mutation(api.fundMembership.change, { fundId, membershipId, reason, change: { kind: "remove" } })).rejects.toThrow(/keep an active/);
    const audit = await t.run((ctx) => ctx.db.query("fundMembershipEvents")
      .withIndex("by_membership_and_at", (q) => q.eq("membershipId", owner.id)).take(10));
    expect(audit).toMatchObject([
      { reason: "Test approval", after: { status: "active", roles: ["administrator"] } },
      { actorId: inviteeId, reason, after: { status: "suspended" } },
    ]);
    await expect(send()).rejects.toThrow(/administrator/);
  });
});
