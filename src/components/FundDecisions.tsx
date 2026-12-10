import { Card, SectionCard } from "./ui";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { amount, field, FundField, FundForm, fundError, pounds } from "./FundForm";
import { PdfPreview } from "./PdfPreview";
import { FundClaimGuidance, FundImpact } from "./FundClaimGuidance";
import { FundSupportBreakdown } from "./FundSupportBreakdown";
import { focusClaimProgress } from "./FundClaimTimeline";
import { FundMeetingMember } from "./FundMeetingMember";

type FundRef = { fundId: Id<"funds"> };
type ClaimRef = FundRef & { id: Id<"fundClaims"> };
type Claim = NonNullable<FunctionReturnType<typeof api.fundClaims.read>>;
type Decision = NonNullable<FunctionReturnType<typeof api.fundVotes.detail>>;
type Payout = NonNullable<FunctionReturnType<typeof api.fundPayouts.detail>>;

export const claimStatusLabels: Record<Claim["status"], string> = {
  draft: "Draft", submitted: "Submitted for review", needsInformation: "More information requested", withdrawn: "Withdrawn",
  voting: "Voting", paymentHold: "Vote passed · payment on hold", approved: "Approved · awaiting payment", paid: "Paid", declined: "Declined",
};

export function TreasurerLimitPreview({ fundId, id, status }: ClaimRef & { status: Claim["status"] }) {
  const visible = status === "submitted" || status === "needsInformation" || status === "paymentHold";
  const limits = useQuery(api.fundVotes.review, visible ? { fundId, id } : "skip");
  if (!visible) return null;
  return <SectionCard title="Check against the fund rules" id="claim-review" bodyClassName="fund-card-body">
    {limits === undefined ? <p role="status">Checking the current limits…</p>
      : limits ? <FundClaimGuidance limits={limits} requested={limits.requested} />
      : <p>The fund needs current rules before a treasurer can check this claim.</p>}
  </SectionCard>;
}

const voteLabels: Record<Decision["status"], string> = {
  open: "Voting open", held: "Vote on hold", passed: "Vote passed", declined: "Vote declined", closed: "Vote closed",
};

const payoutLabels: Record<Payout["state"], string> = {
  reserved: "Ready to prepare", prepared: "Waiting for another treasurer to approve", authorised: "Ready to send from the bank",
  sent: "Sent · waiting for the bank payment check", uncertain: "Bank payment needs checking", paid: "Paid", released: "Returned to claim review",
};

export function FundDecision({ fundId, claimId, claim, sharedId }: FundRef & { claimId: string; claim?: Claim; sharedId?: Id<"fundClaims"> }) {
  const vote = useQuery(api.fundVotes.detail, { fundId, id: claimId });
  const available = useQuery(api.fundClaims.canReview, { fundId });
  if (!claim && vote === undefined) return <p role="status">Opening claim…</p>;
  const id = claim?.id ?? vote?.claimId ?? sharedId;
  if (!id) return null;
  const canReview = Boolean(claim && !claim.owner && (available || claim.meetingAdmin));
  const nextStep = claim?.progress.nextStep;
  return <>
    {claim?.submittedAt && <PayoutView fundId={fundId} id={id} maxMb={claim.evidenceMaxMb} meetingClaim={claim.meeting}
      canPrepare={(nextStep?.kind === "preparePayment" || nextStep?.kind === "approveTransfer") && nextStep.canAct} />}
    {vote && <VotePanel fundId={fundId} vote={vote} manage={Boolean(available && canReview)} />}
    {canReview && claim && <ManageDecision fundId={fundId} id={id} claim={claim} vote={vote ?? null} treasurer={Boolean(available)} />}
    {Boolean(vote || claim?.submittedAt || sharedId) && <VoteHistory fundId={fundId} id={id} currentVoteId={vote?.voteId} />}
  </>;
}

function VotePanel({ fundId, vote, manage }: FundRef & { vote: Decision; manage: boolean }) {
  const cast = useMutation(api.fundVotes.cast);
  const resolve = useMutation(api.fundVotes.resolve);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const args = { fundId, voteId: vote.voteId };
  async function ballot(yes: boolean) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await cast({ ...args, yes, expectedVisibility: vote.visibility });
      setMessage(result === "recorded" ? "Your ballot was recorded." : result === "held" ? "The vote is on hold." : "The vote has closed.");
    } catch (reason) { setError(fundError(reason)); }
    finally { setBusy(false); }
  }
  return <SectionCard title="Proposal and vote" id="claim-vote" bodyClassName="fund-card-body fund-ballot-body">
    <div className="fund-ballot-heading">
      <div><span className="fund-status-pill" data-status={vote.status === "open" ? "voting" : vote.status === "passed" ? "approved" : vote.status}>{voteLabels[vote.status]}</span>
        <h3>{vote.summary}</h3><p>Fund rules · Version {vote.version}</p></div>
      <div className="fund-claim-row-amount"><span>Amount proposed</span><strong>{pounds(vote.amountPence)}</strong></div>
    </div>
    <FundImpact available={vote.spending.uncommittedPence} amount={vote.amountPence} reserve={vote.spending.minimumReservePence} snapshot />
    <FundSupportBreakdown totalPence={vote.amountPence} loanPence={vote.loanPence} />
    {vote.amountException && <div className="fund-rule-check" data-tone="exception">
      <strong>One-off exception to the {pounds(vote.amountException.normalMaximum)} fund limit</strong>
      <p>Every eligible voter must agree to this amount.</p>
      <p>{vote.amountException.reason}</p>
    </div>}
    {vote.loanTerms && <p>{vote.loanTerms}</p>}
    {vote.loanPlan && <p>{vote.loanPlan.installments} monthly instalments from {vote.loanPlan.firstDueDay}.</p>}
    <p><strong>{vote.yes === undefined ? `${vote.votesCast} of ${vote.voters} votes cast` : `${vote.yes} yes · ${vote.no} no`}</strong>. {vote.yesRequired} of {vote.voters} eligible voters must vote yes{vote.spending.exception ? " to approve this exception" : ""}.</p>
    {!vote.meetingDay && <p>Closes {new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }).format(vote.closesAt)} London time</p>}
    {vote.meetingDay ? <p><strong>Family meeting decision.</strong> The administrator recorded the vote totals from the meeting on {vote.meetingDay}.</p>
      : vote.visibility === "named" ? <p><strong>Named vote.</strong> {vote.canSeeNamedBallots
        ? vote.showPendingVoterNames ? "You can see who still needs to vote and see choices once voting closes."
          : "You can see each voter’s name and choice after voting closes."
        : "Only the requester, fund administrators and treasurers can see voter names on this private claim."}</p>
      : <p><strong>Anonymous vote.</strong> Fund members see the totals. You can see your own choice.</p>}
    {vote.holdReason && <p>{vote.holdReason}</p>}
    {vote.agreementRequired && <p>Read and agree to the current fund rules before voting.</p>}
    {vote.ballot !== null && <p>Your recorded vote is {vote.ballot ? "Yes" : "No"}.</p>}
    {vote.evidence.length > 0 && <div className="fund-ballot-evidence">
      <h3>Evidence shared with voters</h3>
      <ul className="fund-admin-list">{vote.evidence.map((file) =>
        <li key={file.id}><ClaimAttachment fundId={fundId} id={vote.claimId} file={file} /></li>)}</ul>
    </div>}
    {vote.canVote && <p>Review the reason for the expense, any shared evidence, and what would remain in the fund. A yes vote supports this amount. A no vote declines this proposal.</p>}
    {vote.canVote && <div className="fund-admin-actions">
      <button className="btn-primary" type="button" disabled={busy} onClick={() => void ballot(true)}>Vote yes</button>
      <button className="btn-secondary" type="button" disabled={busy} onClick={() => void ballot(false)}>Vote no</button>
    </div>}
    {message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}
    {!vote.meetingDay && vote.canSeeNamedBallots && vote.status !== "open" && vote.status !== "held" && <NamedBallots key={vote.voteId} {...args} />}
    {manage && (vote.status === "open" || vote.status === "held") && <details><summary>Resolve this proposal</summary>
      <FundForm label="Record resolution" submit={(data) => resolve({ ...args, reason: field(data, "reason"), reopenReview: field(data, "result") === "review" })}>
        <label>Resolution<select className="form-input" name="result"><option value="review">Close and return to review</option><option value="decline">Close and decline</option></select></label>
        <FundField name="reason" label="Reason for closing the proposal" />
      </FundForm>
    </details>}
  </SectionCard>;
}

function ManageDecision({ fundId, id, claim, vote, treasurer }: ClaimRef & { claim: Claim; vote: Decision | null; treasurer: boolean }) {
  const canProposeOnline = treasurer && (claim.status === "submitted" || claim.status === "paymentHold" ||
    claim.status === "declined" || vote?.status === "held");
  const canRecordMeeting = claim.meetingAdmin && (claim.status === "submitted" || claim.status === "voting" ||
    claim.status === "declined" || claim.status === "paymentHold");
  const propose = canProposeOnline || canRecordMeeting;
  const limits = useQuery(api.fundVotes.review, propose ? { fundId, id } : "skip");
  const start = useMutation(api.fundVotes.start);
  const recordMeeting = useMutation(api.fundVotes.recordMeetingApproval);
  const retry = useMutation(api.fundVotes.retryReservation);
  const rules = useQuery(api.fundConstitution.rulesForDecisions, { fundId });
  const visibility = useQuery(api.fundVotes.settings, { fundId });
  const [supportType, setSupportType] = useState<"" | "gift" | "loan" | "mixed">("");
  const [meetingChoice, setMeetingChoice] = useState<boolean>();
  const [exceptionChoice, setExceptionChoice] = useState(false);
  const repaymentRequired = Boolean(rules?.allowLoans && (supportType === "loan" || supportType === "mixed"));
  const meeting = canRecordMeeting && (!canProposeOnline || (meetingChoice ?? claim.meeting));
  if (!limits || !propose) return null;
  const exceptionMaximum = limits.exceptionMaximum ?? 0;
  const allowAmountException = exceptionMaximum > limits.maximum;
  const amountException = exceptionChoice && allowAmountException;
  const proposedMaximum = amountException ? exceptionMaximum : limits.maximum;
  return <SectionCard title={meeting ? "Record the family’s approval" : "Prepare the proposal for members"} id={canRecordMeeting ? "claim-meeting-approval" : undefined} bodyClassName="fund-card-body">
    {canRecordMeeting && canProposeOnline && <button className="btn-secondary" type="button" onClick={() => setMeetingChoice(!meeting)}>
      {meeting ? "Prepare an online vote instead" : "Record approval from a family meeting"}
    </button>}
    {(claim.status === "voting" || claim.status === "declined") && <FundClaimGuidance limits={limits} requested={limits.requested} />}
    {limits.maximum > 0
      ? <p>Check the original evidence. The usual limit for this claim is <strong>{pounds(limits.maximum)}</strong>.</p>
      : <p>The usual limit for this claim is £0.00.</p>}
    {claim.status === "submitted" && !vote && !meeting && <LinkExpenses fundId={fundId} id={id} />}
    {claim.status === "submitted" && !meeting && <UploadVoterFile fundId={fundId} id={id} maxMb={claim.evidenceMaxMb} />}
    {claim.status === "paymentHold" && <FundForm label="Retry reservation" submit={() => retry({ fundId, id })}>
      <p>The original proposal and amount must still meet the current rules.</p>
    </FundForm>}
    {allowAmountException && <label className="claim-checkbox">
      <input type="checkbox" checked={amountException} onChange={(event) => setExceptionChoice(event.currentTarget.checked)} />
      Consider a one-off exception up to {pounds(exceptionMaximum)}. Every eligible voter must agree.
    </label>}
    {proposedMaximum > 0 && visibility && rules && <FundForm key={meeting ? "meeting" : "online"}
      label={meeting ? "Record meeting approval" : vote ? "Issue fresh vote" : "Open vote"} submit={async (data) => {
      const amountPence = amount(data);
      if (amountPence > proposedMaximum) throw new Error(`Enter an amount up to ${pounds(proposedMaximum)}.`);
      const loanPence = repaymentRequired ? (supportType === "mixed" ? amount(data, "loan") : amountPence) : undefined;
      if (supportType === "mixed" && loanPence !== undefined && (loanPence <= 0 || loanPence >= amountPence)) {
        throw new Error("Enter a loan amount greater than £0 and smaller than the total support amount.");
      }
      const proposal = { fundId, id, amountPence, publicSummary: field(data, "summary"), amountException,
        exceptionReason: field(data, "exception") || undefined, loanPence,
        loanTerms: repaymentRequired ? field(data, "terms") || undefined : undefined,
        loanPlan: repaymentRequired ? { firstDueDay: field(data, "due"), installments: Number(field(data, "installments")) } : undefined,
      };
      if (meeting) {
        await recordMeeting({ ...proposal, replacingVoteId: vote?.voteId, day: field(data, "meetingDay"), reference: field(data, "meetingReference"),
          yes: Number(field(data, "yes")), no: Number(field(data, "no")), attested: field(data, "confirmMeeting") === "on" });
        focusClaimProgress();
      } else await start({ ...proposal, expectedVisibility: visibility, reissueReason: field(data, "reissue") || undefined });
      setSupportType("");
    }}>
      <p>{meeting ? "Enter the totals from the meeting. Count only eligible members who have agreed to the fund rules. The claimant sits out."
        : `This proposal will use ${visibility === "named" ? "named voting. Who can see names depends on whether the requester shares their name." : "anonymous voting."}`}</p>
      {meeting && vote && <p>This records a fresh decision and keeps the previous proposal and its ballots in the vote history.</p>}
      <label>Total support proposed (£)<input className="form-input" name="pounds" type="text" inputMode="decimal"
        placeholder={`Up to ${pounds(proposedMaximum)}`} required /></label>
      {rules.allowLoans ? <label>How will the fund help?
        <select className="form-input" name="supportType" required value={supportType} onChange={(event) => {
          const value = event.currentTarget.value;
          if (value === "" || value === "gift" || value === "loan" || value === "mixed") setSupportType(value);
        }}>
          <option value="">Choose how the fund will help</option>
          <option value="gift">Full gift · the recipient keeps it all</option>
          <option value="loan">Interest-free loan · the recipient pays it all back</option>
          <option value="mixed">Part gift, part interest-free loan</option>
        </select>
      </label> : <p><strong>Full gift.</strong> The recipient keeps the full amount.</p>}
      {repaymentRequired && <>
        {supportType === "mixed" && <FundField name="loan" label="Amount to pay back (£)" type="decimal" />}
        <FundField name="due" label="First repayment date" type="date" />
        <p>The first repayment must fall after voting closes.</p>
        <label>Number of monthly repayments<input className="form-input" type="number" name="installments" min={1} max={120} required /></label>
        <FundField name="terms" label="Notes about paying it back" optional />
      </>}
      <FundField name="summary" label="Short summary visible to fund members" maxLength={180} />
      <p>Leave out names, diagnoses, account numbers, and details members do not need.</p>
      {(limits.exception || amountException) && <FundField name="exception" label="Why this claim needs an exception" />}
      {vote && !meeting && <FundField name="reissue" label="Reason for reissuing the vote" />}
      {meeting && <>
        <FundField name="meetingDay" label="Meeting date" type="date" />
        <FundField name="meetingReference" label="Meeting or minutes reference" />
        <div className="fund-expense-amounts">
          <label>Yes votes<input className="form-input" name="yes" type="number" min={0} max={200} required /></label>
          <label>No votes<input className="form-input" name="no" type="number" min={0} max={200} defaultValue={0} required /></label>
        </div>
        <ConfirmInput name="confirmMeeting" text="I confirm these are the family’s actual votes and the amount they approved." />
      </>}
    </FundForm>}
  </SectionCard>;
}

function LinkExpenses(args: ClaimRef) {
  const claims = usePaginatedQuery(api.fundVotes.relatedClaims, args, { initialNumItems: 12 });
  const link = useMutation(api.fundVotes.linkEvent);
  return <details><summary>Link expenses for the same event</summary>
    <FundForm label="Save linked event" submit={(data) => link({ ...args, rootId: claims.results.find((item) => item.id === field(data, "root"))?.id ?? null, reason: field(data, "reason") })}>
      <label>Root claim<select className="form-input" name="root"><option value="">Use this claim as a separate event</option>
        {claims.results.map((item) => <option key={item.id} value={item.id}>{formatConstitutionDate(item.at)} · {item.description}</option>)}
      </select></label>
      <FundField name="reason" label="Why these expenses belong together" />
    </FundForm>
    {claims.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => claims.loadMore(12)}>Older claims</button>}
  </details>;
}

function NamedBallots({ fundId, voteId }: FundRef & { voteId: Id<"fundVotes"> }) {
  const [open, setOpen] = useState(false);
  const ballots = useQuery(api.fundVotes.namedBallots, open ? { fundId, voteId } : "skip");
  return <details onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>See named ballots</summary>
    {open && (ballots === undefined ? <p role="status">Opening ballots…</p> : ballots?.length ? (
      <ul className="fund-admin-list" role="list">
        {ballots.map((ballot) => <li key={ballot.id}><span>{ballot.name} · <strong>{ballot.yes ? "Yes" : "No"}</strong></span></li>)}
      </ul>
    ) : <p>No named ballots to show.</p>)}
  </details>;
}

function VoteHistory({ fundId, id, currentVoteId }: ClaimRef & { currentVoteId?: Id<"fundVotes"> }) {
  const votes = usePaginatedQuery(api.fundVotes.history, { fundId, id }, { initialNumItems: 8 });
  if (!votes.results.length) return null;
  return <Card><details className="surface-body"><summary>Vote history</summary>
    <ul className="fund-admin-list">{votes.results.map((vote) => <li key={vote.id}>
      <strong>{formatConstitutionDate(vote.at)} · {voteLabels[vote.status]} · {pounds(vote.amountPence)}</strong>
      <p>Version {vote.version} · {vote.yes === undefined ? `${vote.votesCast} votes cast` : `${vote.yes} yes, ${vote.no} no`} · {vote.yesRequired} of {vote.voterCount} required</p>
      {vote.reason && <p>{vote.reason}</p>}
      {vote.id !== currentVoteId && vote.canSeeNamedBallots && vote.status !== "open" && vote.status !== "held" &&
        <NamedBallots fundId={fundId} voteId={vote.id} />}
    </li>)}</ul>
    {votes.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => votes.loadMore(8)}>Earlier proposals</button>}
  </details></Card>;
}

function UploadVoterFile({ fundId, id, maxMb }: ClaimRef & { maxMb: number }) {
  const upload = useAction(api.fundClaimFiles.upload);
  return <FundForm label="Upload voter copy" submit={async (data) => {
    const file = data.get("evidence");
    if (!(file instanceof File) || !file.size || file.size > maxMb * 1024 * 1024) throw new Error(`Choose a PDF or image up to ${maxMb} MB.`);
    await upload({ fundId, id, purpose: "voter", filename: file.name, bytes: await file.arrayBuffer() });
  }}>
    <label>Redacted evidence for assigned voters
      <input type="file" name="evidence" accept=".pdf,.png,.jpg,.jpeg" required />
    </label>
  </FundForm>;
}

export function ClaimAttachment({ fundId, id, file }: ClaimRef & { file: { id: Id<"fundClaimEvidence">; filename: string; mimeType: string } }) {
  const [open, setOpen] = useState(false);
  const [image, setImage] = useState<{ url: string; filename: string }>();
  const [error, setError] = useState("");
  const download = useAction(api.fundClaimFiles.download);
  const load = useCallback(() => download({ fundId, id, evidenceId: file.id }), [download, file.id, fundId, id]);
  return <>
    <button className="btn-secondary" type="button" aria-expanded={open} onClick={() => {
      setOpen(!open);
      if (open || file.mimeType === "application/pdf" || image) return;
      void load().then((result) => setImage({ url: `data:${result.mimeType};base64,${result.base64}`, filename: result.filename }))
        .catch((reason: unknown) => setError(fundError(reason)));
    }}>{open ? "Close preview" : `Preview ${file.filename}`}</button>
    {open && (file.mimeType === "application/pdf" ? <PdfPreview id={`decision-file-${file.id}`} loadPdf={load} />
      : image ? <div className="claim-evidence-image"><img src={image.url} alt={image.filename} />
        <a className="btn-secondary" href={image.url} download={image.filename}>Download image</a></div>
        : <p role={error ? "alert" : "status"}>{error || "Opening image…"}</p>)}
  </>;
}

function PayoutView({ maxMb, canPrepare, meetingClaim, ...args }: ClaimRef & { maxMb: number; canPrepare: boolean; meetingClaim: boolean }) {
  const payout = useQuery(api.fundPayouts.detail, args);
  if (!payout) return null;
  return <PayoutActions key={`${payout.id}:${payout.transferAttempt}`} args={args} payout={payout} maxMb={maxMb}
    canPrepare={canPrepare} meetingClaim={meetingClaim} />;
}

function PayoutActions({ args, payout, maxMb, canPrepare, meetingClaim }: { args: ClaimRef; payout: Payout; maxMb: number; canPrepare: boolean; meetingClaim: boolean }) {
  const prepare = useMutation(api.fundPayouts.prepare);
  const reset = useMutation(api.fundPayouts.resetPreparation);
  const release = useMutation(api.fundPayouts.releaseForReview);
  const authorise = useMutation(api.fundPayouts.authorise);
  const uncertain = useMutation(api.fundPayouts.uncertain);
  const noTransfer = useMutation(api.fundPayouts.resolveNoTransfer);
  const record = useMutation(api.fundPayouts.recordTransfer);
  const confirm = useMutation(api.fundPayouts.confirm);
  const upload = useAction(api.fundClaimFiles.upload);
  const screenshot = useRef<HTMLInputElement>(null);
  const [selectedProof, setProof] = useState<Id<"fundClaimEvidence">>();
  const [meetingSender, setMeetingSender] = useState<Id<"fundMemberships">>();
  const [meetingChecker, setMeetingChecker] = useState<Id<"fundMemberships">>();
  const [meetingVerifier, setMeetingVerifier] = useState<Id<"fundMemberships">>();
  const [meetingReporter, setMeetingReporter] = useState<Id<"fundMemberships">>();
  const [meetingChoice, setMeetingChoice] = useState<boolean>();
  const ref = { fundId: args.fundId, payoutId: payout.id };
  const payoutPence = payout.actualPence ?? payout.amountPence;
  const solo = payout.reviewMode === "oneTreasurer";
  const awaitingConfirmation = payout.state === "sent" || (payout.state === "uncertain" && Boolean(payout.proofId));
  const meeting = payout.meetingRecorder && (!payout.canAct || (meetingChoice ?? (meetingClaim || (awaitingConfirmation && !payout.canVerify))));
  const selectedSender = meetingSender ?? (payout.state === "prepared" ? payout.senderMembershipId : undefined);
  const canRecordTransfer = ((payout.state === "authorised" || payout.state === "uncertain") &&
    (payout.isSender || (meeting && (payout.senderMembershipId || payout.state === "uncertain")))) || payout.canRecover;
  const canConfirmTransfer = awaitingConfirmation && (payout.canVerify || meeting);
  const canPrepareNow = canPrepare && (payout.state === "reserved" || (payout.state === "prepared" && meeting));
  const pendingTransfer = payout.state !== "paid" && payout.state !== "released";
  function onBehalfOf(member: Id<"fundMemberships"> | undefined) {
    if (meeting && !member) throw new Error("Choose the treasurer whose action you’re recording.");
    return meeting ? member : undefined;
  }
  return <SectionCard title="Payment to the recipient" bodyClassName="fund-card-body">
    <div className="fund-payout-heading"><strong>{payoutLabels[payout.state]}</strong><strong>{pounds(payoutPence)}</strong></div>
    <p>{solo ? "One treasurer can prepare and confirm this payment." : "A second treasurer checks this payment."}</p>
    {pendingTransfer && <p>The fund is holding {pounds(payout.amountPence)} for this claim. That money is already promised and can’t be used for another claim.</p>}
    {payout.state === "paid" && <FundSupportBreakdown totalPence={payoutPence} loanPence={payout.loanPence} />}
    {payout.payee && <p>Name on the receiving bank account <strong>{payout.payee}</strong></p>}
    {payout.transferDay && <p>Transfer date {payout.transferDay}</p>}
    {payout.bankReference && <p>Bank reference {payout.bankReference}</p>}
    {payout.bankTransactionId && <p>Bank transaction ID {payout.bankTransactionId}</p>}
    {payout.actualPence !== undefined && payout.actualPence !== payout.amountPence &&
      <p><strong>The approved amount was {pounds(payout.amountPence)}.</strong> The treasurer checking the transfer must explain the difference.</p>}
    {payout.state === "authorised" && !payout.isSender && <p>The treasurer who prepared this payment can now send it from the bank.</p>}
    {payout.state === "sent" && !canConfirmTransfer && <p>{solo ? "A treasurer" : "A second treasurer"} will check the payment evidence against the bank before the claim shows as paid.</p>}
    {pendingTransfer && payout.meetingRecorder && payout.canAct && <button id={awaitingConfirmation && !canConfirmTransfer ? "claim-confirm-payment" : undefined}
      className="btn-secondary" type="button" onClick={() => setMeetingChoice(!meeting)}>
      {meeting ? "Handle this payment as treasurer" : "Record payment steps on behalf of a treasurer"}
    </button>}
    {(payout.canAct || meeting) && <div key={meeting ? "meeting" : "direct"} className="fund-card-body">
      {canPrepareNow && (
        <FundForm id={meeting && payout.state === "prepared" ? "claim-approve-payment" : "claim-prepare-payment"}
          label={meeting ? "Record payment checks" : solo ? "Prepare payment" : "Send for approval"} submit={async (data) => {
          if (meeting && !selectedSender) throw new Error("Choose who will send the transfer from the bank.");
          await prepare({ ...ref, payee: field(data, "payee"), expectedReviewMode: payout.reviewMode,
            meeting: meeting && selectedSender ? { sender: selectedSender, checker: solo ? undefined : meetingChecker, attested: field(data, "checksAgreed") === "on" } : undefined });
          focusClaimProgress();
        }}>
          <p><strong>Prepare the payment.</strong> {meeting ? "Record the treasurers who checked the amount and receiving account before the money is sent."
            : solo ? "The app checks the approved amount and fund rules before you send the transfer."
              : "A second treasurer checks the details before you can send money from the bank."}</p>
          <label>Name on the bank account receiving the money
            <input className="form-input" name="payee" maxLength={300} required defaultValue={payout.payee} aria-describedby="fund-payment-recipient-help" />
          </label>
          <p id="fund-payment-recipient-help">Enter the account holder’s name as it appears in your banking app. This could be the family member or the organisation being paid.</p>
          {meeting && <>
            <FundMeetingMember fundId={args.fundId} label="Treasurer sending the money" value={selectedSender} onChange={setMeetingSender} treasurer />
            {!solo && <FundMeetingMember fundId={args.fundId} label="Treasurer who checked the payment" value={meetingChecker}
              onChange={setMeetingChecker} treasurer exclude={selectedSender} />}
            <ConfirmInput name="checksAgreed" text="The selected treasurer or treasurers checked the recipient, amount and approved proposal." />
          </>}
        </FundForm>
      )}
      {!meeting && payout.state === "prepared" && !payout.isSender && <FundForm key={payout.preparationRevision} id="claim-approve-payment" label="Approve bank transfer"
        submit={async () => {
          await authorise({ ...ref, reviewedRevision: payout.preparationRevision });
          focusClaimProgress();
        }}>
        <p>Check the receiving account name and amount against the proposal members approved before giving the sender permission to pay.</p>
        <ConfirmInput text="I checked who will receive the money, how much, and what members approved." />
      </FundForm>}
      {payout.state === "prepared" && <details><summary id="claim-reset-payment">Reset preparation</summary>
        <FundForm label="Reset preparation" submit={(data) => reset({ ...ref, reason: field(data, "reason"), onBehalf: onBehalfOf(meetingReporter) })}>
          {meeting && <FundMeetingMember fundId={args.fundId} label="Treasurer resetting this preparation"
            value={meetingReporter} onChange={setMeetingReporter} treasurer />}
          <FundField name="reason" label="Reason for resetting" />
        </FundForm>
      </details>}
      {(payout.state === "reserved" || payout.state === "prepared") && <details><summary>Release funds and return to review</summary>
        <FundForm label="Release reservation" submit={(data) => release({ ...ref, reason: field(data, "reason"), onBehalf: onBehalfOf(meetingReporter) })}>
          {meeting && <FundMeetingMember fundId={args.fundId} label="Treasurer returning the claim to review"
            value={meetingReporter} onChange={setMeetingReporter} treasurer />}
          <p>Only release this money if it has not been sent. The family can then consider a new amount.</p>
          <FundField name="reason" label="Reason to return to review" />
        </FundForm>
      </details>}
      {canRecordTransfer && <FundForm id="claim-record-payment" label="Mark transfer as sent" submit={async (data) => {
        const day = field(data, "day");
        const reference = field(data, "reference");
        const bankTransactionId = field(data, "bankTransactionId") || undefined;
        const amountPence = amount(data);
        const onBehalf = meeting ? payout.senderMembershipId ?? meetingSender : undefined;
        if (meeting && !onBehalf) throw new Error("Choose the treasurer who can confirm the money was sent.");
        const file = data.get("proof");
        let proofId = selectedProof;
        if (file instanceof File && file.size > 0) {
          if (file.size > maxMb * 1024 * 1024) throw new Error(`Choose a PDF or image up to ${maxMb} MB.`);
          proofId = await upload({ ...args, purpose: "transfer", filename: file.name, bytes: await file.arrayBuffer() });
          setProof(proofId);
          if (screenshot.current) screenshot.current.value = "";
        }
        if (!proofId) throw new Error("Attach the bank screenshot or receipt for this payment.");
        await record({ ...ref, proofId, day, reference, bankTransactionId, amountPence, onBehalf });
        focusClaimProgress();
      }}>
        <p>{meeting ? "Record what the treasurer actually sent from the bank."
          : payout.state === "authorised" ? "After you send the money in your banking app, record the payment here."
          : "Check the bank before recording this payment. If the money went out, record what the bank shows."}</p>
        {meeting && !payout.senderMembershipId && <FundMeetingMember fundId={args.fundId} label="Treasurer reporting the transfer"
          value={meetingSender} onChange={setMeetingSender} treasurer />}
        <FundField name="day" label="Date you sent the money" type="date" />
        <FundField name="reference" label="Bank transfer reference" />
        <p>You can reuse the same reference for separate payments.</p>
        <FundField name="bankTransactionId" label="Bank transaction ID (optional)" optional />
        <p>If your bank shows a unique ID for this transfer, enter it here. Use a screenshot or receipt that shows this payment.</p>
        <FundField name="pounds" label="Amount you sent (£)" type="decimal" defaultValue={(payout.amountPence / 100).toFixed(2)} />
        <p>The approved amount is {pounds(payout.amountPence)}. If the bank shows a different amount was already sent, enter what went out so the checker can record the difference.</p>
        {payout.attemptProof.length > 0 && <label>Use a screenshot or receipt already attached
          <select className="form-input" value={selectedProof ?? ""} onChange={(event) =>
            setProof(payout.attemptProof.find((file) => file.id === event.target.value)?.id)}>
            <option value="">Choose a file already attached</option>
            {payout.attemptProof.map((file) => <option key={file.id} value={file.id}>{file.filename}</option>)}
          </select>
        </label>}
        <label>{selectedProof ? "Replace the attached screenshot or receipt" : "Attach a bank screenshot or receipt"}
          <input ref={screenshot} type="file" name="proof" accept=".pdf,.png,.jpg,.jpeg" required={!selectedProof} />
        </label>
      </FundForm>}
      {(payout.state === "authorised" || payout.state === "sent") && <details><summary id="claim-check-payment">Report an uncertain outcome</summary>
        {payout.state === "authorised" && <p>To change the approved amount before sending, first ask a treasurer to check that no money went out.</p>}
        <FundForm label="Keep reservation on hold" submit={(data) => uncertain({ ...ref, reason: field(data, "reason"), onBehalf: onBehalfOf(meetingReporter) })}>
          {meeting && <FundMeetingMember fundId={args.fundId} label="Treasurer reporting the issue"
            value={meetingReporter} onChange={setMeetingReporter} treasurer />}
          <FundField name="reason" label="What needs checking at the bank" />
        </FundForm>
      </details>}
      {canConfirmTransfer && <div id="claim-confirm-payment" tabIndex={-1} className="fund-confirm-payment">
        {payout.recordedProof && <ClaimAttachment key={payout.recordedProof.id} {...args} file={payout.recordedProof} />}
        <FundForm key={payout.transferRevision} label="Confirm payment and mark as paid" submit={async (data) => {
          const onBehalf = meeting ? meetingVerifier : undefined;
          if (meeting && !onBehalf) throw new Error("Choose the treasurer who checked the completed payment.");
          await confirm({ ...ref, reviewedRevision: payout.transferRevision, discrepancyReason: field(data, "reason") || undefined, onBehalf,
            confirmedOnBehalf: meeting ? field(data, "meetingVerified") === "on" : undefined });
          focusClaimProgress();
        }}>
          {meeting && <FundMeetingMember fundId={args.fundId} label="Treasurer who checked the completed transfer" value={meetingVerifier}
            onChange={setMeetingVerifier} treasurer exclude={solo ? undefined : payout.senderMembershipId} />}
          <ConfirmInput name={meeting ? "meetingVerified" : undefined} text={meeting ? "The selected treasurer checked the proof and confirmed the money left the bank."
            : "I checked the screenshot or receipt and confirmed the money left the bank."} />
          <FundField name="reason" label="If the amount differs, explain what the bank shows" optional />
        </FundForm>
      </div>}
      {payout.state === "uncertain" && (payout.canVerify || meeting) && <FundForm key={payout.transferRevision}
        label="Record that no transfer moved" submit={(data) => noTransfer({
          ...ref, reviewedAttempt: payout.transferAttempt, reviewedRevision: payout.transferRevision, reason: field(data, "reason"),
          onBehalf: onBehalfOf(meetingReporter), confirmedOnBehalf: meeting ? field(data, "noTransferChecked") === "on" : undefined,
        })}>
        {meeting && <FundMeetingMember fundId={args.fundId} label="Treasurer who checked that the transfer did not go out"
          value={meetingReporter} onChange={setMeetingReporter} treasurer exclude={solo ? undefined : payout.senderMembershipId} />}
        <ConfirmInput name="noTransferChecked" text={meeting ? "The selected treasurer checked the bank and confirmed no money went out."
          : "I checked the bank and verified that this transfer did not move."} />
        <FundField name="reason" label="Bank check and resolution" />
      </FundForm>}
    </div>}
  </SectionCard>;
}

function ConfirmInput({ text, name }: { text: string; name?: string }) {
  return <label className="claim-checkbox"><input type="checkbox" name={name} required /> {text}</label>;
}
