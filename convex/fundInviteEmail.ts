import { generateRandomString } from "@oslojs/crypto/random";
import { ConvexError, v } from "convex/values";
import { Resend } from "resend";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { digestSecret, inviteCodeDigest, newInviteToken } from "./lib/fundInviteSecrets";
import { mailRecipientAllowed } from "./lib/fundMailRouting";
import { inviteSourceArgs } from "./fundValidators";
import { inviteLookup } from "./lib/fundInviteAccess";

function getSender() {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.AUTH_EMAIL_FROM;
  if (!key || !from) throw new ConvexError("Invitation email is not configured.");
  return { client: new Resend(key), from };
}

export const send = action({
  args: {
    fundId: v.id("funds"),
    recipient: v.union(v.object({ email: v.string() }), v.object({ replace: v.id("fundInvites") })),
  },
  returns: v.null(),
  handler: async (ctx, { fundId, recipient }) => {
    const { client, from } = getSender();
    const appUrl = process.env.APP_URL;
    if (!appUrl) throw new ConvexError("Invitation links are not configured.");
    const link = new URL("/fund/invite", appUrl);
    const token = newInviteToken();
    link.hash = token;
    const id = await ctx.runMutation(internal.fundInvitations.createForDelivery, { fundId, recipient, tokenDigest: digestSecret(token) });
    const details = await ctx.runQuery(internal.fundInvitations.deliveryDetails, { id });
    let sent = false;
    try {
      if (details && mailRecipientAllowed(details.email)) {
        sent = !(await client.emails.send({
          from,
          to: [details.email],
          subject: "You’ve been invited to a family fund",
          text: `You’ve been invited to join ${details.fundName}. Sign in or create a Budget Allocations account with this email address to continue.\n\n${link.href}\n\nThis invitation expires in 7 days.`,
        }, { idempotencyKey: `fund-invite/${id}` })).error;
      }
    } finally {
      await ctx.runMutation(internal.fundInvitations.finishDelivery, { id, sent });
    }
    if (!sent) throw new ConvexError("The invitation couldn’t be sent. You can replace it from the invitation list.");
    return null;
  },
});

export const requestCode = action({
  args: inviteSourceArgs,
  returns: v.null(),
  handler: async (ctx, source) => {
    const { client, from } = getSender();
    const lookup = inviteLookup(source);
    if (!lookup) throw new ConvexError("Invitation unavailable.");
    const code = generateRandomString({ read: (bytes) => { crypto.getRandomValues(bytes); } }, "0123456789", 8);
    const salt = newInviteToken();
    const codeDigest = inviteCodeDigest(salt, code);
    const result = await ctx.runMutation(internal.fundInvitations.prepareCode, { lookup, codeDigest, salt });
    if (result === "limited") throw new ConvexError("Too many requests. Wait before requesting another code.");
    if (result !== "ready") throw new ConvexError("Invitation unavailable.");
    const email = await ctx.runQuery(internal.fundInvitations.codeRecipient, { lookup, codeDigest });
    if (!email || !mailRecipientAllowed(email)) throw new ConvexError("Invitation unavailable.");
    const { error } = await client.emails.send({
      from, to: [email], subject: "Your family fund verification code",
      text: `Your code is ${code}. It will expire within 10 minutes. If you didn't request this code, you can ignore this email.`,
    });
    if (error) throw new ConvexError("The code couldn’t be sent. You can request another shortly.");
    return null;
  },
});

export const requestAgreementCode = action({
  args: { fundId: v.id("funds"), acceptanceId: v.id("constitutionAcceptances") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { client, from } = getSender();
    const code = generateRandomString({ read: (bytes) => { crypto.getRandomValues(bytes); } }, "0123456789", 8);
    const salt = newInviteToken();
    const email = await ctx.runMutation(internal.fundAgreements.prepareDeliveryCode, { ...args, salt, digest: inviteCodeDigest(salt, code) });
    const { error } = await client.emails.send({ from, to: [email], subject: "Verify your agreement delivery address",
      text: `Your code is ${code}. It expires in 10 minutes. If you didn’t request it, you can ignore this email.` });
    if (error) throw new ConvexError("The code couldn’t be sent. You can request another shortly.");
    return null;
  },
});
