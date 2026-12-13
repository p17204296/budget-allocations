import { Resend, type CreateEmailRequestOptions } from "resend";

type AppEmail = { to: string[]; subject: string; text: string };
type EmailPurpose = "passwordReset" | "fundInvitation" | "fundInvitationCode" | "fundAgreementCode";

export function appEmailSender(apiKey = process.env.RESEND_API_KEY) {
  const from = process.env.AUTH_EMAIL_FROM;
  if (!apiKey || !from) return null;
  const resend = new Resend(apiKey);
  return async (purpose: EmailPurpose, message: AppEmail, options?: CreateEmailRequestOptions) => {
    try {
      const { error } = await resend.emails.send({ ...message, from }, options);
      if (!error) return true;
      console.warn("Resend rejected an application email", { purpose, status: error.statusCode });
    } catch {
      console.warn("Application email transport failed", { purpose });
    }
    return false;
  };
}
