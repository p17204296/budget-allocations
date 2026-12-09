import { Card, SectionCard } from "./ui";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { amount, field, FundField, FundForm, fundError, pounds } from "./FundForm";
import { PdfPreview } from "./PdfPreview";
import { FundClaimGuidance, FundImpact } from "./FundClaimGuidance";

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
  return <SectionCard title="Check against the constitution" bodyClassName="fund-card-body">
    {limits === undefined ? <p role="status">Checking the current limits…</p>
      : limits ? <FundClaimGuidance limits={limits} requested={limits.requested} />
      : <p>The fund needs a current constitution before a treasurer can check this claim.</p>}
  </SectionCard>;
}

const voteLabels: Record<Decision["status"], string> = {
  open: "Voting open", held: "Vote on hold", passed: "Vote passed", declined: "Vote declined", closed: "Vote closed",
};

const payoutLabels: Record<Payout["state"], string> = {
  reserved: "Funds set aside", prepared: "Awaiting independent authorisation", authorised: "Authorised for manual transfer",
  sent: "Transfer recorded · awaiting confirmation", uncertain: "Transfer outcome uncertain", paid: "Paid", released: "Reservation released",
};

export function FundDecision({ fundId, claimId, claim, sharedId }: FundRef & { claimId: string; claim?: Claim; sharedId?: Id<"fundClaims"> }) {
  const vote = useQuery(api.fundVotes.detail, { fundId, id: claimId });
  const available = useQuery(api.fundClaims.canReview, { fundId });
  if (!claim && vote === undefined) return <p role="status">Opening claim…</p>;
  const id = claim?.id ?? vote?.claimId ?? sharedId;
  if (!id) return null;
  const canReview = Boolean(available && claim && !claim.owner);
  return <>
    {vote && <VotePanel fundId={fundId} vote={vote} manage={canReview} />}
    {canReview && claim && <ManageDecision fundId={fundId} id={id} claim={claim} vote={vote ?? null} />}
    {claim?.submittedAt && <PayoutView fundId={fundId} id={id} />}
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
  return <SectionCard title="Proposal and vote" bodyClassName="fund-card-body fund-ballot-body">
    <div className="fund-ballot-heading">
      <div><span className="fund-status-pill" data-status={vote.status === "open" ? "voting" : vote.status === "passed" ? "approved" : vote.status}>{voteLabels[vote.status]}</span>
        <h3>{vote.summary}</h3><p>Constitution version {vote.version}</p></div>
      <div className="fund-claim-row-amount"><span>Amount proposed</span><strong>{pounds(vote.amountPence)}</strong></div>
    </div>
    <FundImpact available={vote.spending.uncommittedPence} amount={vote.amountPence} reserve={vote.spending.minimumReservePence} snapshot />
    {vote.loanPence !== undefined && <p>{pounds(vote.amountPence - vote.loanPence)} gift · {pounds(vote.loanPence)} interest-free loan. {vote.loanTerms}</p>}
    {vote.loanPlan && <p>{vote.loanPlan.installments} monthly instalments from {vote.loanPlan.firstDueDay}.</p>}
    <p><strong>{vote.yes} yes · {vote.no} no</strong>. {vote.yesRequired} of {vote.voters} eligible voters must vote yes{vote.spending.exception ? " to approve this exception" : ""}.</p>
    <p>Closes {new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London" }).format(vote.closesAt)} London time</p>
    {vote.visibility === "named" ? <p><strong>Named vote.</strong> Fund members can see each voter’s name and choice after voting closes.</p>
      : <p><strong>Anonymous vote.</strong> Fund members see the totals. You can see your own choice.</p>}
    {vote.holdReason && <p>{vote.holdReason}</p>}
    {vote.agreementRequired && <p>Review and accept the current constitution before voting.</p>}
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
    {vote.visibility === "named" && vote.status !== "open" && vote.status !== "held" && <NamedBallots key={vote.voteId} {...args} />}
    {manage && (vote.status === "open" || vote.status === "held") && <details><summary>Resolve this proposal</summary>
      <FundForm label="Record resolution" submit={(data) => resolve({ ...args, reason: field(data, "reason"), reopenReview: field(data, "result") === "review" })}>
        <label>Resolution<select className="form-input" name="result"><option value="review">Close and return to review</option><option value="decline">Close and decline</option></select></label>
        <FundField name="reason" label="Reason for closing the proposal" />
      </FundForm>
    </details>}
  </SectionCard>;
}

function ManageDecision({ fundId, id, claim, vote }: ClaimRef & { claim: Claim; vote: Decision | null }) {
  const propose = claim.status === "submitted" || claim.status === "paymentHold" || claim.status === "declined" || vote?.status === "held";
  const limits = useQuery(api.fundVotes.review, propose ? { fundId, id } : "skip");
  const start = useMutation(api.fundVotes.start);
  const retry = useMutation(api.fundVotes.retryReservation);
  const rules = useQuery(api.fundConstitution.rulesForDecisions, { fundId });
  const visibility = useQuery(api.fundVotes.settings, { fundId });
  if (!limits || !propose) return null;
  return <SectionCard title="Prepare the proposal for members" bodyClassName="fund-card-body">
    {(claim.status === "voting" || claim.status === "declined") && <FundClaimGuidance limits={limits} requested={limits.requested} />}
    {limits.maximum > 0
      ? <p>Check the original evidence, then propose up to <strong>{pounds(limits.maximum)}</strong>. Members will vote on the amount you propose.</p>
      : <p>Review the constitution check before opening a vote. The rules currently allow no payout.</p>}
    {claim.status === "submitted" && !vote && <LinkExpenses fundId={fundId} id={id} />}
    {claim.status === "submitted" && <UploadDecisionFile fundId={fundId} id={id} purpose="voter" maxMb={claim.evidenceMaxMb} />}
    {claim.status === "paymentHold" && <FundForm label="Retry reservation" submit={() => retry({ fundId, id })}>
      <p>The original proposal and amount must still meet the current rules.</p>
    </FundForm>}
    {limits.maximum > 0 && visibility && <FundForm label={vote ? "Issue fresh vote" : "Open vote"} submit={(data) => start({
      expectedVisibility: visibility,
      fundId, id, amountPence: amount(data), publicSummary: field(data, "summary"), exceptionReason: field(data, "exception") || undefined,
      reissueReason: field(data, "reissue") || undefined, loanPence: field(data, "loan") ? amount(data, "loan") : undefined,
      loanTerms: field(data, "terms") || undefined,
      loanPlan: field(data, "loan") ? { firstDueDay: field(data, "due"), installments: Number(field(data, "installments")) } : undefined,
    })}>
      <p>This proposal will use {visibility === "named" ? "named voting. Voter names and choices become visible after it closes." : "anonymous voting."}</p>
      <label>Proposed payout (£)<input className="form-input" name="pounds" type="text" inputMode="decimal"
        placeholder={`Up to ${pounds(limits.maximum)}`} required /></label>
      <FundField name="summary" label="Short summary visible to fund members" maxLength={180} />
      <p>Leave out names, diagnoses, account numbers, and details members do not need.</p>
      {limits.exception && <FundField name="exception" label="Exception reason" />}
      {vote && <FundField name="reissue" label="Reason for reissuing the vote" />}
      {rules?.allowLoans && <><FundField name="loan" label="Interest-free loan portion (£)" type="decimal" optional />
        <FundField name="due" label="First repayment date" type="date" optional />
        <label>Number of monthly instalments<input className="form-input" type="number" name="installments" min={1} max={120} /></label>
        <FundField name="terms" label="Additional repayment terms" optional /></>}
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
      <p>Version {vote.version} · {vote.yes} yes, {vote.no} no · {vote.yesRequired} of {vote.voterCount} required</p>
      {vote.reason && <p>{vote.reason}</p>}
      {vote.id !== currentVoteId && vote.visibility === "named" && vote.status !== "open" && vote.status !== "held" &&
        <NamedBallots fundId={fundId} voteId={vote.id} />}
    </li>)}</ul>
    {votes.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => votes.loadMore(8)}>Earlier proposals</button>}
  </details></Card>;
}

function UploadDecisionFile({ fundId, id, purpose, maxMb, onUploaded }: ClaimRef & {
  purpose: "voter" | "transfer"; maxMb?: number; onUploaded?: (file: Id<"fundClaimEvidence">) => void;
}) {
  const upload = useAction(api.fundClaimFiles.upload);
  return <FundForm label={purpose === "voter" ? "Upload voter copy" : "Upload transfer proof"} submit={async (data) => {
    const file = data.get("evidence");
    if (!(file instanceof File) || !file.size || (maxMb && file.size > maxMb * 1024 * 1024)) throw new Error("Choose a supported file within the size limit.");
    const result = await upload({ fundId, id, purpose, filename: file.name, bytes: await file.arrayBuffer() });
    onUploaded?.(result);
  }}>
    <label>{purpose === "voter" ? "Redacted evidence for assigned voters" : "Bank transfer proof"}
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

function PayoutView(args: ClaimRef) {
  const payout = useQuery(api.fundPayouts.detail, args);
  if (!payout) return null;
  return <PayoutActions key={`${payout.id}:${payout.transferAttempt}`} args={args} payout={payout} />;
}

function PayoutActions({ args, payout }: { args: ClaimRef; payout: Payout }) {
  const prepare = useMutation(api.fundPayouts.prepare);
  const reset = useMutation(api.fundPayouts.resetPreparation);
  const release = useMutation(api.fundPayouts.releaseForReview);
  const authorise = useMutation(api.fundPayouts.authorise);
  const uncertain = useMutation(api.fundPayouts.uncertain);
  const noTransfer = useMutation(api.fundPayouts.resolveNoTransfer);
  const record = useMutation(api.fundPayouts.recordTransfer);
  const confirm = useMutation(api.fundPayouts.confirm);
  const [selectedProof, setProof] = useState<Id<"fundClaimEvidence">>();
  const proof = payout.attemptProof.find((file) => file.id === selectedProof)?.id;
  const ref = { fundId: args.fundId, payoutId: payout.id };
  return <SectionCard title="Payout" bodyClassName="fund-card-body"><p>{payoutLabels[payout.state]} · {pounds(payout.actualPence ?? payout.amountPence)}</p>
    {payout.payee && <p>Payee {payout.payee}</p>}
    {payout.transferDay && <p>Transfer date {payout.transferDay}</p>}
    {payout.bankReference && <p>Bank reference {payout.bankReference}</p>}
    {payout.canAct && <>
      {(payout.state === "reserved" || (payout.state === "prepared" && payout.isSender)) && (
        <FundForm label="Prepare payout" submit={(data) => prepare({ ...ref, payee: field(data, "payee") })}>
          <FundField name="payee" label="Payee name used to check the transfer" />
        </FundForm>
      )}
      {payout.state === "prepared" && !payout.isSender && <FundForm key={payout.preparationRevision} label="Authorise manual transfer"
        submit={() => authorise({ ...ref, reviewedRevision: payout.preparationRevision })}>
        <p>Verify the payee, amount and approval before authorising the designated sender.</p>
        <ConfirmInput text="I checked the payee, amount and approved proposal." />
      </FundForm>}
      {payout.state === "prepared" && <details><summary>Reset preparation</summary>
        <FundForm label="Reset preparation" submit={(data) => reset({ ...ref, reason: field(data, "reason") })}><FundField name="reason" label="Reason for resetting" /></FundForm>
      </details>}
      {(payout.state === "reserved" || payout.state === "prepared") && <details><summary>Release funds and return to review</summary>
        <FundForm label="Release reservation" submit={(data) => release({ ...ref, reason: field(data, "reason") })}>
          <FundField name="reason" label="Reason to return to review" />
        </FundForm>
      </details>}
      {((payout.state === "authorised" || payout.state === "uncertain") && payout.isSender || payout.canRecover) && <>
        <UploadDecisionFile {...args} purpose="transfer" onUploaded={setProof} />
        {payout.attemptProof.length > 0 && <label>Transfer proof
          <select className="form-input" value={proof ?? ""} onChange={(event) =>
            setProof(payout.attemptProof.find((file) => file.id === event.target.value)?.id)}>
            <option value="">Choose proof from this attempt</option>
            {payout.attemptProof.map((file) => <option key={file.id} value={file.id}>{file.filename}</option>)}
          </select>
        </label>}
        {proof && <FundForm label="Record bank transfer" submit={(data) => record({ ...ref, proofId: proof, day: field(data, "day"),
          reference: field(data, "reference"), amountPence: amount(data) })}>
          <FundField name="day" label="Transfer date" type="date" /><FundField name="reference" label="Unique bank reference" />
          <FundField name="pounds" label="Actual amount transferred (£)" type="decimal" />
        </FundForm>}
      </>}
      {(payout.state === "authorised" || payout.state === "sent") && <details><summary>Report an uncertain outcome</summary>
        <FundForm label="Keep reservation on hold" submit={(data) => uncertain({ ...ref, reason: field(data, "reason") })}>
          <FundField name="reason" label="What needs checking at the bank" />
        </FundForm>
      </details>}
      {(payout.state === "sent" || (payout.state === "uncertain" && payout.proofId)) && !payout.isSender && !payout.isRecorder && (
        <FundForm key={payout.transferRevision} label="Confirm posted transfer" submit={(data) =>
          confirm({ ...ref, reviewedRevision: payout.transferRevision, discrepancyReason: field(data, "reason") || undefined })}>
          <ConfirmInput text="I verified the actual bank debit and the transfer evidence." />
          <FundField name="reason" label="If flagged, reason for recording the actual debit" optional />
        </FundForm>
      )}
      {payout.state === "uncertain" && !payout.isSender && !payout.isRecorder && <FundForm key={payout.transferRevision}
        label="Record that no transfer moved" submit={(data) => noTransfer({
          ...ref, reviewedAttempt: payout.transferAttempt, reviewedRevision: payout.transferRevision, reason: field(data, "reason"),
        })}>
        <ConfirmInput text="I checked the bank and verified that this transfer did not move." />
        <FundField name="reason" label="Bank check and resolution" />
      </FundForm>}
    </>}
  </SectionCard>;
}

function ConfirmInput({ text }: { text: string }) {
  return <label className="claim-checkbox"><input type="checkbox" required /> {text}</label>;
}
