# Family Mutual Support Fund release

## Isolated preview

- Set the Vercel preview build's `VITE_CONVEX_URL` to a development Convex deployment. Keep Vercel Authentication enabled. Confirm that a direct claim and monthly report URL return the application shell, then sign in with a synthetic account to verify the intended route.
- Set the development Convex `APP_URL` to the preview and `FUND_EMAIL_TEST_RECIPIENTS` to the controlled test inboxes. The invitations, verification codes, agreements, and reports all honour this list. Keep production credentials and member data out of the preview.
- Configure the Resend sender and signed `/resend/fund-agreements` webhook for development, using the Convex site URL and `FUND_AGREEMENT_WEBHOOK_SECRET`. Exercise a delivered agreement and a bounced agreement, including the status shown in My agreements. Enable `FUND_MONTHLY_EMAIL_ENABLED` in development when testing monthly delivery.
- Run the membership, contribution, bank-check, claim, vote, reservation, transfer-proof, and settlement flows with synthetic accounts. Retain sandbox records only for the duration of testing. Exercise guest and personal-only accounts, revocation, a competing reservation, and the 320 px navigation.

## Family sign-off

- Record the approved constitution, first contribution month, bank closing balance, voting window, bank-check age, evidence access and retention, and exception policy. Record the chosen payment checks and confirm which treasurers can handle payments.
- Release the gift-only pilot through the existing invite-only app. Keep interest-free loans disabled in the published rules until their repayment and write-off policy is approved.
- Start with report email disabled. Set production Convex `APP_URL` to the public HTTPS app origin and confirm it opens a signed-in report before enabling `FUND_MONTHLY_EMAIL_ENABLED`. Enable and monitor it once a controlled mailbox receives the report and its signed callback is reflected in the app.
