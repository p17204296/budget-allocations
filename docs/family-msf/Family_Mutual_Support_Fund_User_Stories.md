# Family Mutual Support Fund — user stories and product backlog

A shared family savings pot for unexpected expenses.

[Certain] Budget Allocations uses React, TypeScript, Vite, Tailwind, Convex Auth and Resend. Build the fund as an invite-only workspace within the existing Budget Allocations repository, Vercel app and Convex deployment. Reuse the theme and account identity. Give the fund its own records, membership and permissions. [Budget Allocations repository](https://github.com/p17204296/budget-allocations)

[Certain] The six-page family fund proposal contains draft operating rules, including £40 per person, a £5,000 savings goal, spending limits and family votes. The family approves the actual constitution before accepting it in the app. [family_emergency_fund.pdf](https://chatgpt.com/library?file_id=libfile_ddc8db255e6481919537b83e4c144d34&account_id=personal)

## Product decisions

[Likely] The simplest useful version is a private dashboard and an approval record for a separate family savings account. Family members continue paying into the account and two treasurers oversee transfers. The app records the decisions and money movements.

### Workspace access

A Budget Allocations account identifies the person signing in. An active membership record connects that account to the fund. For each fund request, Convex resolves the signed-in account, looks up its membership by `fundId` and account ID, and checks whether that membership permits the requested action or resource. Invitations also have a narrow onboarding flow so that a verified invitee can read and accept the constitution before joining.

| Access state | What the person can open |
| --- | --- |
| Signed-out visitor, guest or account without an invitation or membership | Their usual Budget Allocations experience. A direct fund URL shows sign-in or a generic access message without exposing fund details. |
| Verified invitee awaiting acceptance | Their own invitation, the current constitution and the agreement form. |
| Active fund member | The workspace and the fund records their membership permits. Treasurer and administrator actions require the corresponding role in that fund. |
| Suspended or former fund member | Their own Budget Allocations account and any other workspaces they can access. Fund requests are denied. |

| Dashboard figure | How it works |
| --- | --- |
| **Expected in the pot** | Opening balance plus all scheduled contributions due to date, minus net recorded claim payouts. With five members at £40, the forecast adds £200 a month or £2,400 over a full year before payouts. Marking a contribution as received has zero effect on this figure because its scheduled amount is already included. |
| **Recorded cash** | Opening balance plus money the treasurers have recorded as received, minus payouts they have recorded as sent, plus any documented cash adjustments. Show the last date it matched the bank account. |
| **Set aside for approved claims** | Total approved payouts still awaiting payment. Deduct this when calculating the cash available to consider for another claim. Apply the reserve and other spending limits before quoting what the fund can pay. |

**Example.** Three months in, five members owe £600 in total. If £40 is outstanding, the dashboard shows £600 expected and £560 recorded. Approving a £60 claim sets aside £60. Once £60 has actually been paid and checked, the figures become £540 expected and £500 recorded. Paying the outstanding £40 brings recorded cash up to £540.

### People and screens

| Person | What they can do |
| --- | --- |
| Invited family member | Verify their email, read the current constitution and join by explicitly accepting it. |
| Family member | See the shared fund and payment history, view their own contribution and agreement records, submit a claim and vote on eligible claims from other members. |
| Treasurer | Keep the contribution ledger, check the bank balance, and prepare or independently verify manual transfers. Treasurers also have normal membership rights. |
| Fund administrator | Manage invitations and roles for that fund, publish agreed constitution versions, and manage membership status. Any administrator who is also a treasurer follows the same two-person payment rule. |

An active member can switch between **Budget Allocations** and **Family Mutual Support Fund** by tapping the current workspace name in the header. The workspace switcher also lets them choose where to land after signing in. Invitees enter through their email link and land in the fund after joining. They can use it without setting up a personal budget. Inside the fund, mobile navigation has four tabs — **Home**, **Contributions**, **Claims** and **Documents**. Treasurers and administrators open management tools from their account menu. Reuse the Budget Allocations theme, and test sign-in, agreement and voting flows on a phone. [Budget Allocations stylesheet](https://github.com/p17204296/budget-allocations/blob/main/src/index.css)

## MVP user stories

### FEF-19 — Choose and switch workspaces on mobile

As a Budget Allocations user with access to the family fund, I want to choose where I land after signing in and switch workspaces from either dashboard, so that I can get to the one I use most.

[Mobile workspace mockup](https://chatgpt.com/library?file_id=libfile_01838779e144819194c7d86f78aabd06&account_id=personal)

- Keep the existing sign-in. On an ordinary visit to the app home, when a regular account has access to both workspaces and has no default or last-opened workspace, show a simple **Choose a workspace** screen. Use two large, full-width choices — **Budget Allocations** with **Your personal budget**, and **Family Mutual Support Fund** with **The shared family savings pot**. Tapping either opens it. A guest or personal-only account goes straight to the existing Budget Allocations dashboard and sees its existing header.
- On both dashboards, put a labelled switcher in the existing top-left brand area, with the current workspace name and a chevron. On a narrow screen the fund can display **Family Support Fund** in the header, with the full name in the chooser and accessible label. Let the label wrap on the smallest screens. Tapping the header opens a bottom sheet on mobile and an anchored menu on desktop. Mark the current workspace with a text label or accessible checkmark. Selecting the other workspace closes the sheet and opens its dashboard using the same session. Preserve the feedback and sign-out controls, the unsaved-changes prompt and the bottom navigation for the current workspace.
- In the switcher, **Open after sign-in** lets the user choose **Last opened** (the default behaviour), **Budget Allocations** or **Family Mutual Support Fund** if they have access. Save the choice to the user's private Convex settings so it follows them across devices. Switching updates the last-opened workspace without changing an explicit preference. Show the saved preference in the switcher and allow the user to change it from either workspace.
- For a fresh sign-in, handle a valid invitation or authorised deep link first, then an eligible explicit preference, then the last-opened workspace if it is still available. Completing an invitation opens the fund and records it as last opened without changing an explicit preference. For a direct visit, refresh or back navigation to an authorised route, keep the requested page. When a fund link is denied or membership behind a stored preference is lost, show the appropriate access message for a denied link and offer Budget Allocations. On the next ordinary sign-in, bypass the invalid preference and use an eligible workspace.
- Load the workspace list from the server using FEF-17. While membership is resolving, show a neutral loading state. Render family workspace choices and details only after Convex verifies active membership. The switcher controls navigation while Convex continues to enforce authorisation on each fund request.
- Test on a 320 px mobile viewport and with keyboard and screen-reader navigation. Give choices and controls at least a 44 px tap target, keep focus in the open sheet and return it on close. Test first choice, returning sign-in, a pinned family default, switching back to personal budgeting, opening an invite or claim link with a different default, and revocation while the fund is the selected default.

### FEF-01 — Invite family members and sign in

As an administrator, I want to invite specific family members so that they can each use their own account to see the shared fund.

- An active fund administrator can send, revoke or replace an expiring, single-use invitation for their fund. Convex stores the intended email address and a digest of a random token. Replacing an invitation invalidates the previous link and any onboarding verification tied to it.
- The recipient signs in with an existing Budget Allocations account or creates a regular account through the existing Convex Auth flow. A guest session must transition to a regular account before joining. As part of onboarding, a short-lived, single-use code sent by Resend verifies control of the invited address. Convex binds successful verification to the invitation and the signed-in account. The account email and invited email must match after normalisation.
- A forwarded link opened from a different account offers a way to switch accounts. Missing, revoked, expired and already-used invitations show a generic message with a way to contact the fund administrator. Code requests and verification attempts are rate-limited. An existing active member can sign in again without an invitation.
- Test joining from an existing account and a newly created account. Test a forwarded invitation, an expired code, an invitation revoked or replaced mid-onboarding, and replay after successful acceptance. A failed verification or unfinished onboarding creates no active membership.

### FEF-02 — Read and accept the constitution

As a new member, I want to read the rules on my phone and accept a specific version so that I know exactly what I have agreed to.

- The current constitution is readable as a web page and downloadable as a PDF. Both come from the same published text, with a version number and effective date. A plain-English summary links to the full text.
- The member enters or confirms their full name, ticks an initially empty agreement box and selects **Agree and join**. Convex checks that the invitation and account-bound verification are still valid and match the current fund and user. In one transaction it consumes the invitation, creates or activates the approved membership and records the acceptance and email job. The stored record includes the verified email at acceptance, name, document version, document hash and timestamp. The accepted version is immutable.
- Convex rejects a stale acceptance if a new version takes effect while the page is open and asks the member to review the current version. A retry from the same account returns the existing successful result. Concurrent requests result in one membership, one acceptance and one confirmation email job.

### FEF-03 — Receive and retrieve my agreement

As a member, I want proof of my agreement in my inbox and in the app so that I can refer to it later.

- After acceptance, Resend emails a personalised agreement PDF to the member’s verified address. It contains an acknowledgement identifying the member, version and acceptance date, followed by the exact accepted constitution. The member can download the same PDF in **Documents → My agreements**.
- The acceptance and the email job are saved together. A failed or bounced email leaves the acceptance valid, shows an accurate delivery status and can be retried. A retry of the same send produces no duplicate email, and a deliberate resend is recorded separately.
- Administrators can see who accepted which version and when, along with email delivery status. Each personal agreement is visible to its own member and any administrator explicitly permitted to retrieve it. Family members can see acceptance status for the current version if the family chooses to share it.

### FEF-04 — Manage the constitution and supporting documents

As an administrator, I want to publish the rules we agreed and keep earlier versions so that the family can trace changes.

- Documents lists the current constitution, prior published versions, each member’s own agreements and any shared fund documents. Members can open or download the files they have permission to see.
- An administrator prepares a draft with the proposed effective date and a short explanation of the changes. Publishing records the family’s authorisation reference, publisher and effective date. The text and app-enforced rules are activated together and old versions remain available.
- A version requiring fresh agreement prompts members at sign-in. Existing members can read the fund history and their own records while acceptance is pending. New claims and new votes require acceptance of the current rules. Open votes that cannot fairly finish during a rule change are held for an explicit recorded decision or reissued with a fresh voting snapshot.

### FEF-05 — See the fund at a glance

As a family member, I want to see where the fund stands without reading a spreadsheet so that I can understand what we have saved and what needs my attention.

- Home shows expected in the pot, recorded cash, the last bank check date, amounts set aside, progress toward £5,000 using recorded cash, and the member’s next contribution due date and amount.
- A short activity list shows aggregate monthly contributions, new claim decisions and confirmed payments. **Needs your attention** surfaces a vote awaiting the member, a due contribution or an agreement they need to read.
- The copy says **Bank check needed** before the first reconciliation or when a discrepancy is open. Forecast figures use the label **Expected in the pot** wherever displayed. Values, statuses and errors are conveyed in text as well as colour.

### FEF-06 — Schedule the monthly £40 automatically

As a member, I want my contribution scheduled each month so that the forecast updates automatically and I know when my £40 is due.

- On the 1st of each month in Europe/London, a Convex job creates one obligation per member eligible for that month. A daily catch-up processes missed months according to the historical schedule. Each membership and London calendar month has one obligation, including after deploys, retries or parallel runs.
- The first due month and amount are saved with each obligation. Approved changes to contribution rates or member start and end dates apply from their recorded effective month. A treasurer can review any historical correction, with the old value and reason preserved.
- A month’s schedule adds the amount due to the forecast and starts each new obligation at **Due**. The job never marks money as received. Pending invitations and future start dates do not increase the total.

### FEF-07 — Record contributions and check the bank balance

As a treasurer, I want to record what arrived and compare the fund ledger with the bank so that the family can use a checked cash figure to decide claims.

- A treasurer records the member, received date, GBP amount and bank reference or other evidence, then allocates it to one or more monthly obligations. The app handles partial and late payments. Any unallocated amount stays visible until assigned or classified. A duplicate bank entry is flagged before posting.
- Members see their own monthly statuses and outstanding amounts. The family dashboard shows aggregate due and received amounts. The family can agree a broader contribution visibility policy before launch.
- A bank check stores the bank’s closing balance and date, the app’s balance at that point, who checked it and any difference. A mismatch creates a visible reconciliation issue. Corrections are posted as linked ledger entries with a reason and reviewer, preserving the original history. The opening balance is set once through this same checked process.
- A payment decision uses recorded cash as its input. If the ledger has never been checked, the bank check has gone stale under the agreed policy, or a discrepancy is open, the treasurer is prompted to reconcile before releasing a new payout.

### FEF-08 — Request help and attach evidence

As a family member facing an emergency, I want to explain what happened and upload proof from my phone so that the family can review my request.

- The member can save a draft with an expense category, date, brief explanation, total cost, amount requested, and an estimate, invoice or receipt. Accept PDF, JPEG and PNG, with a clear, configurable size limit and the option to retry an interrupted upload. Submission requires the required fields and supporting evidence.
- The form describes normal, excluded and case-by-case expenses in plain English, with a private option to ask a treasurer for help submitting. The claimant can see the request status and add information requested by reviewers.
- Before submission the app identifies who can view the description and attachments and asks the member to redact unnecessary information. The claim list shows a short, reviewable summary. A claimant can withdraw before transfer, releasing any reservation. Once transfer has begun, the treasurers resolve the payout state before closing it.

| Draft eligibility | Expenses |
| --- | --- |
| Usually eligible | Urgent car or home repairs, medical or dental expenses, funeral costs, insurance excess. |
| Case by case | Job loss, urgent travel, replacing an essential appliance. |
| Excluded | Holidays, parties, routine car servicing, fines, business investments, ordinary bills and debt repayments. |

### FEF-09 — Check eligibility, limits and the reserve

As a treasurer, I want the app to explain the maximum payout and why so that I can send a valid amount to the family vote.

- The rule check shows the expense category, the initial three-month saving period for ordinary claims, the 75% share of supported costs, the person’s remaining £1,500 rolling 12-month limit and the event cap and reserve from the table below. A case-by-case expense or agreed exception requires the exception voting path. The reserve remains a hard stop under the proposed MVP rule.
- For the applicable tier, the suggested maximum is the lowest of the requested amount, the permitted share of the total cost, the remaining event cap, the remaining personal limit, and cash above that tier’s reserve. Floor the result at zero. Use confirmed cash after other payout reservations for the tier lookup and combine linked invoices and instalments for the same event when applying caps.
- The review shows each input, the rule version and whichever limit reduced the amount. Any proposed amount above the calculated ceiling is blocked unless the relevant rule is expressly overridable by the active constitution. A proposal with zero available cash cannot proceed to a payout.

| Cash before this claim | Maximum per event | Minimum to keep |
| --- | ---: | ---: |
| Below £1,000 | £150 | £500 |
| £1,000 to £2,499.99 | £300 | £750 |
| £2,500 to £4,999.99 | £750 | £1,500 |
| £5,000 to £9,999.99 | £1,250 | £3,000 |
| £10,000 and above | £2,000 | £5,000 |

**Worked example.** With £600 cash and a £600 eligible car repair, the 75% rule would allow £450, the event cap allows £150, and protecting the £500 reserve leaves £100. The largest ordinary payout is £100, assuming the personal limit has enough room and the initial saving period has passed.

### FEF-10 — Vote on a specific proposal

As a family member, I want to see the proposed payout and vote once so that decisions are traceable and fair.

- Starting a vote freezes the proposed amount, the rule version and the eligible voter list. The claimant cannot vote. The proposed approval thresholds apply to all eligible voters, including those who have yet to respond. For five eligible members including the claimant, the required yes votes are 3 of 4 for a majority, 3 of 4 for 75%, and 4 of 4 for unanimity. With zero eligible voters, the claim stays on hold.
- A fund administrator can choose anonymous or named voting for new proposals. Each proposal keeps its opening privacy setting and shows it before members vote. Active fund members can see names and choices after a named vote closes. Anonymous votes show totals, and each voter can see their own choice. Existing votes use anonymous results.
- Apply a strict majority up to and including £250, at least 75% rounded up above £250 through £750, and unanimity above £750 or for an exception. The app shows the count needed, progress and deadline. A tied or expired vote without enough yes votes closes without approval. An approved decision immediately attempts to reserve the funds.
- A material change to cost, proposed payout, category or evidence triggers a new vote and preserves the old result. Changes to membership during a vote follow the agreed policy and never quietly lower the vote threshold. If the cash can no longer be reserved, the claim shows **Vote passed · payment on hold** and explains why.
- A fund administrator can open a claim for a member who asks for help at a family meeting. The administrator records the meeting date, reference, approved amount and vote totals. The usual limits and voting threshold apply. The minutes entry identifies the administrator who recorded it and the member they helped.

### FEF-11 — Reserve the money and verify a payout

As a fund administrator, I want to choose who checks payouts so that our fund can work with one treasurer or require a second check.

- Once a vote passes, Convex rechecks the limits and creates a reservation in one transaction. Simultaneous approvals cannot reserve the same cash or exceed the claimant’s overall limit. The claim can show **Approved · awaiting payment** only after the reservation is in place. One active reservation per payout is allowed.
- The default requires two different treasurers. One prepares the payout and another checks the amount, recipient, approval and available funds before authorising the transfer. A fund administrator can choose to let one treasurer prepare and confirm payments. Each payment keeps the setting in place when preparation starts. A treasurer who made the claim needs another treasurer to handle the payment in either setting. Revalidate against current cash, the remaining reserve and other obligations before releasing the payout.
- The sending treasurer transfers money outside the app, records the bank reference and date, and attaches proof. The person confirming the payment checks the evidence against the bank. The two-treasurer setting requires a different treasurer to confirm. In one transaction, the app posts the ledger debit, clears the reservation and updates the claim to **Paid**. A duplicate confirmation or retry leaves one debit.
- For a meeting claim, an administrator can record the payment checks, transfer and confirmation on behalf of the treasurers who performed them. The claim identifies the administrator who entered each step and the treasurer they acted for. The fund’s payment checks still apply.
- A payment attempt with an uncertain outcome stays reserved until the treasurers check the bank. If the bank confirms a transfer but the app’s checks subsequently flag a discrepancy, record the actual money movement with a linked reconciliation issue and reviewer trail. The app preserves the transaction history and stops a second transfer from being recorded as the same payout.

### FEF-12 — Find claims, receipts and payment history

As a family member, I want to see what the fund paid for and find the supporting records so that spending is transparent.

- The Claims tab lists open and closed claims with amount requested, amount approved or paid, date and status. It includes plain-language statuses for **Draft**, **Under review**, **Voting**, **Approved**, **Payment on hold**, **Paid**, **Declined** and **Withdrawn**. The claimant sees their draft privately until submission.
- Claim details distinguish the expense evidence from proof of the fund’s bank transfer. The shared history shows the amount and date paid with a category and short summary. The claimant, authorised treasurers and assigned family voters can view the evidence relevant to their role. Medical and other sensitive receipts use a redacted copy for voters where needed.
- Each receipt download checks the current membership and permission for that specific file. Private receipts and agreements are fetched through an authenticated endpoint that serves the content after checking access. Direct storage URLs and sensitive documents are kept out of public pages, analytics and claim emails.

### FEF-13 — Send a monthly family update

As a family member, I want a short monthly update so that I can follow the fund even if I haven’t signed in recently.

- The monthly summary records the month’s amounts due and received, payouts, closing recorded cash, reservations and the last bank check date. The same dated report is visible in the app.
- Resend sends each active member a short email and a link to the signed-in report. The email avoids individual contribution arrears, claim explanations and receipt attachments. Each normal send runs once per member and reporting month, with status and deliberate retries recorded.

### FEF-14 — Review decisions and corrections

As a treasurer or administrator, I want a history of material actions so that the family can resolve mistakes and see how a decision was reached.

- The backend records who acted, when, what record was affected and the reason where applicable for membership and role changes, constitution publications, acceptances, votes, bank checks, and ledger writes.
- A correction creates a new reversal or adjustment linked to the original entry. An administrator acting alone cannot rewrite a completed vote, acceptance, bank check or payment.
- The main fund activity is visible to active members. More detailed audit records follow role permissions. Email content, sign-in codes and receipt contents stay out of logs.

### FEF-15 — Release the private workspace in Budget Allocations

As the fund owner, I want invitees to reach the fund through Budget Allocations so that family members can use it on their phones with their own accounts.

- Keep existing Budget Allocations accounts and personal screens. Show **Family Mutual Support Fund** in the invitation and onboarding, on workspace screens and in their browser titles, agreement PDFs and fund emails. Configure Vercel to resolve direct workspace links and return the user to the requested page after sign-in and authorisation. Keep email credentials on the server. Use a separate Convex backend and test email routing for deployment previews.
- Run an invite, email verification, constitution acceptance and confirmation email, then a complete sample claim on a production-equivalent preview with test records. Verify the production URL, sign-in and environment routing before inviting family members. Smoke test the personal budgeting and guest experiences as well.
- Acceptance tests include the access cases in FEF-17 and FEF-18, a month boundary during UK summer time, repeated scheduler runs, partial and late payments, tier and voting boundaries to the penny, simultaneous approvals, duplicate payout confirmation and agreement delivery failure.

### FEF-17 — Verify membership and permissions on every fund request

As a family member, I want the backend to verify who can access the fund so that only current, authorised members can see family information and act on it.

- Convex resolves the authenticated Budget Allocations user from the session and looks up their active membership in the requested fund. A single backend authorisation helper enforces this on fund queries, subscriptions, mutations and file endpoints. It also checks role and record-level permissions, such as which member owns an agreement or which voters can see a receipt. The membership lookup uses the authenticated user ID, never a user ID, email or role supplied by the browser.
- Every fund record is scoped by `fundId`, either directly or through an authorised parent record. Convex checks that referenced resources belong to the same fund. A Budget Allocations account, guest session, app-wide admin role, invitation link or guessed record ID grants no fund access on its own. Personal budget functions keep their existing ownership check. Fund membership never grants access to another member’s budget.
- The workspace switcher lists only funds for which the signed-in account currently has active membership. Uninvited users opening a fund URL receive a generic access message before the app fetches or displays any fund content. A verified invitee receives only their onboarding state and the constitution they are being asked to accept. File upload, attachment linking and downloads enforce fund and resource permissions at the server.
- Test signed-out visitors, guests, ordinary Budget Allocations users, mismatched invitees, verified invitees awaiting acceptance, active members, treasurers, fund administrators and suspended or former members. Exercise direct API calls and subscriptions as well as UI navigation, including cross-fund record IDs and direct receipt links. Check that denied requests return no private data and cannot change records.

### FEF-18 — Manage and revoke membership

As a fund administrator, I want to manage membership and fund-specific roles so that changes take effect even if the member is already signed in.

- A signed-in Budget Allocations user can create one family fund from Settings and automatically becomes its first administrator. Invitations to other funds do not count toward the limit. Funds already provisioned through the internal bootstrap do not count as self-service creations. Active fund administrators can invite members, assign fund roles, and suspend or remove access. Membership in another fund still requires an invitation or an internal bootstrap. Record who authorised each change and prevent ordinary membership management from removing the last active fund administrator.
- The fund dashboard links to a role guide and a directory of active members. The directory shows each person’s display name and fund roles. Contact details stay in the administrator’s membership screen.
- There is one membership record per fund and Budget Allocations account. Active, suspended and removed states are recorded, with dates and audit history. Former or suspended accounts require an explicit, audited reactivation under the family’s rules, including acceptance of the current constitution when required. Redeeming an invitation cannot silently override suspension or removal.
- Once membership is suspended, removed or downgraded, Convex enforces the new permissions on subsequent requests and subscriptions. An open workspace clears fund data and returns the user to Budget Allocations when access is lost. Existing sessions retain their personal budgeting access. Votes, claims, acceptances and ledger entries retain their historical attribution.
- Test membership changes while a user has an open dashboard, a pending payout action and a copy of a receipt’s app link. Verify that fund data disappears, later reads and writes are denied, scoped roles from another fund confer no permission, and personal budgeting access still works.

## Follow-on story — interest-free loans and mixed support

### FEF-16 — Track a loan and its repayments

As a treasurer and borrower, we want the agreed loan terms and each repayment recorded so that we can see the amount still due and reconcile actual deposits.

- The vote states the gift/loan split, repayment amount or schedule and due dates. Use a single claim payout with the linked split and terms. Both components count toward disbursement limits at payment.
- Each repayment is linked to the loan and recorded as cash received. It reduces the amount outstanding and affects recorded cash once. The expected contribution figure remains based on scheduled dues and paid claims, with repayments shown separately unless the family chooses to incorporate them into a revised forecast.
- Partial repayments, late repayments, early settlement and agreed write-offs have explicit recorded outcomes. A write-off changes the loan amount outstanding. An actual deposit or withdrawal is the event that changes cash.

## Build order and decisions before launch

1. **Mobile workspace entry** — FEF-19. Build and review the first-visit chooser, workspace switcher and opening preference with test accounts. Release the family entry point alongside the membership checks so it appears only for authorised members.
2. **Membership and documents** — FEF-01, FEF-17 and FEF-18. Bootstrap the first administrator and test direct API denial before entering family data. Complete constitution acceptance and agreement delivery with FEF-02 to FEF-04, then onboard the first two treasurers.
3. **Dashboard and cash record** — FEF-05 to FEF-07. Set the opening balance, validate the contribution calendar and reconcile an example month.
4. **End-to-end claims** — FEF-08 to FEF-12, with the audit history from FEF-14 built alongside each relevant action. Walk through the car repair example and a competing-claims case.
5. **Release and review** — FEF-13 and FEF-15. Run a complete dry run with test invites and claims, then release the workspace through the existing Budget Allocations app to invited family members. Schedule FEF-16 before live launch if the approved constitution offers loans or mixed payouts. The family can explicitly agree a gift-only pilot if it wants to start earlier.

| Decide with the family | Suggested starting position |
| --- | --- |
| First contribution month and going live | Confirm the first due date and opening cash. Start ordinary claims at the start of the fourth contribution month if the family agrees. Confirm whether an early emergency has an exception route. |
| Missed contributions and leaving | Record late or partial payments. Agree explicitly how missed payments, suspension, leaving, death and disputes affect eligibility, balances and voting. |
| Voting and exceptions | Use all eligible non-claimants as the denominator, with a stated deadline. Confirm who reviews disputes, which rules can be waived, and what happens when a voter becomes ineligible. |
| Bank account and treasurer cover | Agree who holds the separate account, the bank sign-off process, how recent the bank check must be and who steps in if a treasurer is unavailable or is the claimant. |
| Privacy and records | Agree who sees individual contribution status and member acceptances, how to provide redacted receipts and how long agreements and evidence are retained. |
| Loans | Agree repayment and write-off rules, including how loans affect rolling limits when repaid, or agree a gift-only pilot. |

## Implementation notes

- Use the existing `@convex-dev/auth` identity and user records in Budget Allocations. Add fund-specific `funds`, `fundMemberships` and `fundInvites` tables, with indexed lookups by fund and user for authorisation and by user for the workspace switcher. Keep personal budget records scoped by `userId`. Use an invite-bound Resend email code during onboarding and prove the shared sign-in, membership and recovery flows in a preview. [Budget Allocations schema](https://github.com/p17204296/budget-allocations/blob/main/convex/schema.ts) · [Convex Auth](https://labs.convex.dev/auth)
- Use integer pence for calculations, UTC timestamps for audit, explicit Europe/London contribution months, and a ledger with append-only corrections per fund. Likely supporting tables are `constitutionVersions`, `acceptances`, `contributionObligations`, `ledgerEntries`, `reconciliations`, `claims`, `votes`, `payouts`, `attachments`, `auditEvents` and `emailOutbox`. Use transactional lookups and writes for membership activation, monthly obligations, votes, reservations and payouts. Recheck recipient eligibility at send time for queued fund emails. Keep invitation tokens and email codes out of logs and analytics, and clear invitation tokens from the address bar after exchange. [Convex cron jobs](https://docs.convex.dev/scheduling/cron-jobs) · [Convex file storage security](https://docs.convex.dev/file-storage/overview)
- Use a server-side Resend send with the agreement PDF bytes and an application-level delivery record. Use scheduled, retryable delivery and stable send identifiers. Resend supports individual email attachments. Configure SPA deep links and isolate preview deployments. [Resend attachments](https://resend.com/docs/dashboard/emails/attachments) · [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite) · [Convex on Vercel](https://docs.convex.dev/production/hosting/vercel)
