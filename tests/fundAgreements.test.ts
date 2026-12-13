import { Buffer } from "node:buffer";
import { createHmac } from "node:crypto";
import { convexTest } from "convex-test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { CreateEmailOptions, CreateEmailRequestOptions, CreateEmailResponse } from "resend";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { agreementJobTag, agreementRetryWindowMs, agreementSubject } from "../convex/lib/agreementDelivery";
import { digestSecret } from "../convex/lib/fundInviteSecrets";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");
const now = Date.UTC(2026, 11, 6, 12);
const secret = Buffer.from("disposable agreement webhook signing secret");
const token = "6e".repeat(32);
const page = { cursor: null, numItems: 10 };
const mail = vi.hoisted(() => ({
  send: vi.fn<(options: CreateEmailOptions, request?: CreateEmailRequestOptions) => Promise<CreateEmailResponse>>(),
}));
vi.mock("resend", async (loadActual) => {
  const actual = await loadActual<typeof import("resend")>();
  return { Resend: class {
    readonly emails = { send: mail.send };
    readonly webhooks = new actual.Resend("mock-key").webhooks;
  } };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.stubEnv("RESEND_API_KEY", "mock-key");
  vi.stubEnv("AUTH_EMAIL_FROM", "Fund <sender@example.test>");
  vi.stubEnv("FUND_EMAIL_TEST_RECIPIENTS", "member@example.test,new@example.test");
  vi.stubEnv("FUND_AGREEMENT_WEBHOOK_SECRET", `whsec_${secret.toString("base64")}`);
  mail.send.mockReset().mockResolvedValue({ error: null, data: { id: "test-provider-first" }, headers: null });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { memberId, adminId, outsiderId, peerId } = await t.run(async (ctx) => ({
    memberId: await ctx.db.insert("users", { email: "member@example.test" }),
    adminId: await ctx.db.insert("users", { email: "admin@example.test" }),
    outsiderId: await ctx.db.insert("users", { email: "outsider@example.test" }),
    peerId: await ctx.db.insert("users", { email: "peer@example.test" }),
  }));
  const signIn = (id: Id<"users">) => t.withIdentity({ subject: `${id}|session` });
  const admin = signIn(adminId);
  const member = signIn(memberId);
  const outsider = signIn(outsiderId);
  const peer = signIn(peerId);
  const bootstrap = { key: "test-fund", name: "Test Fund", shortName: "Fund", approvalReference: "Test approval" };
  const fundId = await t.mutation(internal.fundMembership.bootstrap, { ...bootstrap, userId: adminId, authorizedBy: adminId });
  const otherFundId = await t.mutation(internal.fundMembership.bootstrap, { ...bootstrap, key: "other-fund", userId: outsiderId, authorizedBy: outsiderId });
  const publish = (text: string, effectiveAt: number) => t.mutation(internal.fundConstitution.publish, {
    fundId, publishedBy: adminId, text, summary: "Test constitution", effectiveAt, approvalReference: "Test approval",
  });
  const versionId = await publish("The original fund’s contribution was £40.", now - 1000);
  await t.run(async (ctx) => {
    await ctx.db.insert("fundMemberships", { fundId, userId: peerId, roles: [], status: "active" });
    await ctx.db.insert("fundInvites", {
      fundId, tokenDigest: digestSecret(token), createdBy: adminId, expiresAt: now + 60_000, email: "member@example.test",
      delivery: "sent", verification: { userId: memberId, expiresAt: now + 60_000 },
    });
  });
  const result = await member.mutation(api.fundConstitution.accept, { token, versionId, fullName: "Test Member", agreed: true });
  if (result.kind !== "joined") throw new Error("Expected accepted constitution");
  const acceptanceId = result.acceptanceId;
  const displayed = await member.query(api.fundAgreements.list, { fundId, view: "mine", paginationOpts: page });
  const jobId = displayed.page[0]?.delivery?.id;
  if (!jobId) throw new Error("Expected queued email");
  const read = (job = jobId) => t.run((ctx) => ctx.db.get("fundAgreementEmails", job));
  const process = (id = jobId) => t.action(internal.fundAgreementDelivery.processJob, { id });
  return { t, member, admin, peer, outsider, memberId, adminId, fundId, otherFundId, acceptanceId, jobId, publish, process, read };
}

function signature(payload: string, id: string, timestamp: string) {
  return `v1,${createHmac("sha256", secret).update(`${id}.${timestamp}.${payload}`).digest("base64")}`;
}

function event(jobId: Id<"fundAgreementEmails">, type: string, at: number, providerId = "test-provider-first") {
  return {
    type, created_at: new Date(at).toISOString(),
    data: { email_id: providerId, subject: agreementSubject, tags: { [agreementJobTag]: jobId } },
  };
}

describe("private agreement PDFs", () => {
  it("requires an active owner or a specifically authorised administrator for PDF bytes", async () => {
    const { t, admin, member, peer, outsider, adminId, fundId, otherFundId, acceptanceId } = await setup();
    const args = { fundId, acceptanceId };
    const summary = await admin.query(api.fundAgreements.list, { fundId, view: "admin", paginationOpts: page });
    expect(summary.page).toMatchObject([{ fullName: "Test Member", version: 1, acceptedAt: now, canPreview: false }]);
    expect((await peer.query(api.fundAgreements.list, { fundId, view: "mine", paginationOpts: page })).page).toEqual([]);
    expect((await outsider.query(api.fundAgreements.list, { fundId, view: "admin", paginationOpts: page })).page).toEqual([]);
    for (const identity of [t, admin, peer, outsider]) {
      await expect(identity.action(api.fundConstitutionPdf.downloadAgreement, args)).rejects.toThrow(/unavailable/);
    }
    await expect(member.action(api.fundConstitutionPdf.downloadAgreement, { ...args, fundId: otherFundId })).rejects.toThrow(/unavailable/);
    const grant = { ...args, administratorId: adminId, allowed: true, approvalReference: "Test consent" };
    await t.mutation(internal.fundAgreements.setPreviewGrant, grant);
    const pdf = await admin.action(api.fundConstitutionPdf.downloadAgreement, args);
    expect(await member.action(api.fundConstitutionPdf.downloadAgreement, args)).toEqual(pdf);
    await t.mutation(internal.fundAgreements.setPreviewGrant, { ...grant, allowed: false });
    await expect(admin.action(api.fundConstitutionPdf.downloadAgreement, args)).rejects.toThrow(/unavailable/);
  });

  it("archives one PDF even across concurrent requests and a later constitution", async () => {
    const { t, member, fundId, acceptanceId, publish } = await setup();
    await publish("A newer version starts with £45.", now);
    const args = { fundId, acceptanceId };
    const [first, second] = await Promise.all([
      member.action(api.fundConstitutionPdf.downloadAgreement, args),
      member.action(api.fundConstitutionPdf.downloadAgreement, args),
    ]);
    expect(first.filename).toBe("fund-agreement-v1.pdf");
    expect(Buffer.from(first.base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    expect(second).toEqual(first);
    const stored = await t.run((ctx) => ctx.db.query("fundAgreementFiles").withIndex("by_acceptance", (q) => q.eq("acceptanceId", acceptanceId)).take(2));
    expect(stored).toHaveLength(1);
    expect((await t.query(internal.fundAgreements.pdfSource, { acceptanceId }))?.document.text).toMatch(/£40/);
  });

  it("replaces an agreement PDF saved before Markdown was formatted", async () => {
    const { t, member, fundId, acceptanceId } = await setup();
    const staleId = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([new TextEncoder().encode("%PDF-1.4\n## Membership\n")]));
      await ctx.db.insert("fundAgreementFiles", { fundId, acceptanceId, storageId });
      return storageId;
    });
    const pdf = await member.action(api.fundConstitutionPdf.downloadAgreement, { fundId, acceptanceId });
    const task = getDocument({ data: Uint8Array.from(Buffer.from(pdf.base64, "base64")) });
    try {
      const document = await task.promise;
      const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
        const page = await document.getPage(index + 1);
        return (await page.getTextContent()).items.flatMap((item) => "str" in item ? [item.str] : []).join(" ");
      }));
      const rendered = pages.join(" ");
      expect(rendered).toContain("£40");
      expect(rendered).not.toContain("##");
    } finally {
      await task.destroy();
    }
    const stored = await t.run((ctx) => ctx.db.query("fundAgreementFiles").withIndex("by_acceptance", (q) => q.eq("acceptanceId", acceptanceId)).unique());
    expect(stored).toMatchObject({ renderer: 1 });
    expect(stored?.storageId).not.toBe(staleId);
    expect(await member.action(api.fundConstitutionPdf.downloadAgreement, { fundId, acceptanceId })).toEqual(pdf);
  });
});

describe("agreement delivery", () => {
  it("automatically dispatches legacy queued records once delivery is configured", async () => {
    const { t, read, jobId } = await setup();
    await t.run((ctx) => ctx.db.patch("fundAgreementEmails", jobId, { nextAttemptAt: undefined }));
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(now);
    vi.stubEnv("FUND_AGREEMENT_WEBHOOK_SECRET", undefined);
    await t.mutation(internal.fundAgreementQueue.dispatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(mail.send).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ status: "pending" });

    vi.stubEnv("FUND_AGREEMENT_WEBHOOK_SECRET", `whsec_${secret.toString("base64")}`);
    await t.mutation(internal.fundAgreementQueue.dispatch, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(await read()).toMatchObject({ status: "sent" });
  });

  it("emails the archived bytes once, handles signed bounces and records a deliberate resend separately", async () => {
    const { t, member, admin, fundId, acceptanceId, jobId, process, read } = await setup();
    await Promise.all([process(), process()]);
    const archived = await member.action(api.fundConstitutionPdf.downloadAgreement, { fundId, acceptanceId });
    expect(mail.send).toHaveBeenCalledTimes(1);
    const call = mail.send.mock.calls[0];
    expect(call?.[0]).toMatchObject({ to: ["member@example.test"], tags: [{ name: agreementJobTag, value: jobId }] });
    expect(call?.[0].attachments?.[0]?.content?.toString("base64")).toBe(archived.base64);
    expect(call?.[1]?.idempotencyKey).toBe(`fund-agreement/${jobId}`);
    expect(await read()).toMatchObject({ status: "sent", providerId: "test-provider-first" });

    const payload = JSON.stringify(event(jobId, "email.bounced", now));
    const id = "test-delivery-event";
    const timestamp = String(now / 1000);
    const headers = { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": signature(payload, id, timestamp) };
    expect((await t.fetch("/resend/fund-agreements", { method: "POST", body: payload + " ", headers })).status).toBe(400);
    expect((await t.fetch("/resend/fund-agreements", { method: "POST", body: payload, headers })).status).toBe(200);
    expect((await t.fetch("/resend/fund-agreements", { method: "POST", body: payload, headers })).status).toBe(200);
    expect(await read()).toMatchObject({ status: "bounced" });
    expect(await member.query(api.workspaces.getFundHome, { fundId })).toMatchObject({ fundId });
    expect((await admin.query(api.fundAgreements.list, { fundId, view: "admin", paginationOpts: page })).page)
      .toMatchObject([{ delivery: { status: "bounced", action: "resend" } }]);

    const resend = { fundId, acceptanceId, previousJobId: jobId, action: "resend" } as const;
    const [newJob, duplicate] = await Promise.all([
      member.mutation(api.fundAgreements.requeue, resend),
      member.mutation(api.fundAgreements.requeue, resend),
    ]);
    expect(newJob).not.toBe(jobId);
    expect(duplicate).toBe(newJob);
    mail.send.mockResolvedValueOnce({ error: null, data: { id: "test-provider-second" }, headers: null });
    await process(newJob);
    expect(mail.send.mock.lastCall?.[0].attachments?.[0]?.content?.toString("base64")).toBe(archived.base64);
    expect(mail.send.mock.lastCall?.[1]?.idempotencyKey).toBe(`fund-agreement/${newJob}`);
    expect(await read(newJob)).toMatchObject({ replaces: jobId, status: "sent" });
    expect(await read()).toMatchObject({ status: "bounced" });
  });

  it("retries an ambiguous response with identical content, sender and key within the provider window", async () => {
    const { process, read, jobId } = await setup();
    mail.send.mockRejectedValueOnce(new Error("Simulated lost response"));
    await process();
    expect(await read()).toMatchObject({ status: "pending", firstSubmissionAt: now });
    await process();
    expect(mail.send).toHaveBeenCalledTimes(1);
    vi.setSystemTime(now + 2 * 60_000);
    vi.stubEnv("AUTH_EMAIL_FROM", "Changed <other@example.test>");
    await process();
    expect(mail.send).toHaveBeenCalledTimes(2);
    expect(mail.send.mock.calls[1]).toEqual(mail.send.mock.calls[0]);
    expect(await read()).toMatchObject({ status: "sent", sender: "Fund <sender@example.test>" });
    expect(mail.send.mock.lastCall?.[1]?.idempotencyKey).toBe(`fund-agreement/${jobId}`);
  });

  it("keeps callback ordering and blocks stale jobs with an expired provider key", async () => {
    const { t, process, read, jobId } = await setup();
    mail.send.mockRejectedValueOnce(new Error("Simulated lost response"));
    await process();
    const late = now + agreementRetryWindowMs;
    vi.setSystemTime(late);
    await process();
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(await read()).toMatchObject({ status: "reviewNeeded" });
    const fields = { providerId: "test-provider-first", jobTag: jobId };
    await t.mutation(internal.fundAgreementQueue.recordProviderEvent, { ...fields, at: late + 2000, status: "delivered" });
    await t.mutation(internal.fundAgreementQueue.recordProviderEvent, { ...fields, at: late + 1000, status: "sent" });
    await t.mutation(internal.fundAgreementQueue.recordProviderEvent, { ...fields, at: late + 3000, status: "delayed" });
    expect(await read()).toMatchObject({ status: "delivered", providerEventAt: late + 2000 });
  });

  it("withholds delivery after account details change and leaves the agreement available", async () => {
    const { t, member, memberId, fundId, acceptanceId, process, read } = await setup();
    await t.run((ctx) => ctx.db.patch("users", memberId, { email: "new@example.test" }));
    await process();
    expect(mail.send).not.toHaveBeenCalled();
    expect(await read()).toMatchObject({ status: "suppressed" });
    expect(await member.action(api.fundConstitutionPdf.downloadAgreement, { fundId, acceptanceId })).toMatchObject({ filename: "fund-agreement-v1.pdf" });
  });
});
