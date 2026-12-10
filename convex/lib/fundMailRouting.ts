export function mailRecipientAllowed(email: string) {
  const testRecipients = process.env.FUND_EMAIL_TEST_RECIPIENTS;
  if (testRecipients === undefined) return true;
  return testRecipients.split(",").some((allowed) => allowed.trim().toLowerCase() === email.trim().toLowerCase());
}

export function reportMailOrigin() {
  const configured = process.env.APP_URL ?? process.env.SITE_URL;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}
