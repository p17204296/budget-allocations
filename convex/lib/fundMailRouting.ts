export function mailRecipientAllowed(email: string) {
  const testRecipients = process.env.FUND_EMAIL_TEST_RECIPIENTS;
  if (testRecipients === undefined) return true;
  return testRecipients.split(",").some((allowed) => allowed.trim().toLowerCase() === email.trim().toLowerCase());
}
