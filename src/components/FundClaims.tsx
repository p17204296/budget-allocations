import { useAction, useMutation, usePaginatedQuery, useQuery, type PaginationStatus } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useCallback, useDeferredValue, useEffect, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { claimCategories, claimEvidenceLimit, type ClaimDetails, type ClaimStage } from "../../convex/claimValidators";
import { PdfPreview } from "./PdfPreview";
import { SaveForm } from "./SaveForm";
import { useManualFormPending } from "./FloatingSave";
import { useMemberConstitutionStatus } from "./FundConstitution";
import { ConfirmDialog, PageHeader, SectionCard } from "./ui";
import { claimStatusLabels as statusLabel, FundDecision, TreasurerLimitPreview } from "./FundDecisions";
import { FundClaimGuidance } from "./FundClaimGuidance";
import { FundClaimTimeline } from "./FundClaimTimeline";
import { FundForm, pounds } from "./FundForm";
import { FundMeetingMember } from "./FundMeetingMember";

type Claim = NonNullable<FunctionReturnType<typeof api.fundClaims.read>>;
type ClaimRef = { fundId: Id<"funds">; id: Id<"fundClaims"> };
const categoryEntries = Object.entries(claimCategories);
const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}

export function FundClaims({ fundId, claimId, onList, onOpen, onReviewRules, onFundSettings }: {
  fundId: Id<"funds">; claimId?: string; onList: () => void;
  onOpen: (id: Id<"fundClaims">) => void; onReviewRules: () => void; onFundSettings: () => void;
}) {
  const claim = useQuery(api.fundClaims.read, claimId ? { fundId, id: claimId } : "skip");
  const canManage = useQuery(api.fundMembership.canManage, claimId ? "skip" : { fundId });
  return (
    <section className="page-stack fund-claims" aria-labelledby="fund-claims-heading">
      <PageHeader id="fund-claims-heading" title={claimId ? claim?.status === "draft" && claim.canEditOnBehalf ? "Prepare a claim for a member"
        : claim?.status === "draft" && claim.owner ? "Prepare your claim" : "Claim details" : "Claims"}
        description={claim ? <ClaimRequester {...claim} /> : !claimId && "Request help with an expense, follow a claim, or review a proposal for the fund."}
        action={claimId ? <button className="btn-secondary" type="button" onClick={onList}>Back to claims</button>
          : <StartClaimButton fundId={fundId} onOpen={onOpen} />} />
      {!claimId ? <>
        {canManage && <StartMeetingClaim fundId={fundId} onOpen={onOpen} />}
        <ClaimLists fundId={fundId} onOpen={onOpen} canManage={Boolean(canManage)} />
      </> : claim === undefined ? <p role="status">Opening claim…</p>
        : claim === null ? <SharedClaim fundId={fundId} claimId={claimId} onReviewRules={onReviewRules} onFundSettings={onFundSettings} />
        : <>
          <FundClaimTimeline status={claim.status} progress={claim.progress} owner={claim.owner} meetingRecorder={claim.meetingAdmin}
            helpRequested={claim.status === "draft" && claim.sharedWithTreasurers} onReviewRules={onReviewRules} onFundSettings={onFundSettings} />
          {(claim.status === "voting" || claim.status === "approved") && <FundDecision key={`decision-${claim.id}`} fundId={fundId} claimId={claimId} claim={claim} />}
          <ClaimDetail key={claim.id} fundId={fundId} claim={claim} onReviewRules={onReviewRules} />
          {claim.status !== "voting" && claim.status !== "approved" && <FundDecision key={`decision-${claim.id}`} fundId={fundId} claimId={claimId} claim={claim} />}
        </>}
    </section>
  );
}

function StartClaimButton({ fundId, onOpen }: { fundId: Id<"funds">; onOpen: (id: Id<"fundClaims">) => void }) {
  const openDraft = useMutation(api.fundClaims.openDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <>
      <button type="button" className="btn-primary" disabled={busy} onClick={() => {
        setBusy(true);
        setError("");
        void openDraft({ fundId }).then(onOpen).catch((reason: unknown) => {
          setError(errorMessage(reason, "Couldn’t open a draft. Try again."));
        }).finally(() => setBusy(false));
      }}><span>{busy ? "Opening draft…" : "Start or continue a claim"}</span></button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function StartMeetingClaim({ fundId, onOpen }: { fundId: Id<"funds">; onOpen: (id: Id<"fundClaims">) => void }) {
  const open = useMutation(api.fundClaims.openOnBehalf);
  const [member, setMember] = useState<Id<"fundMemberships">>();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <SectionCard title="Family meeting" bodyClassName="fund-card-body">
    <p>Open a submitted claim below to record a family decision or payment checks. You can also start a new claim for a member.</p>
    {!expanded ? <button type="button" className="btn-secondary" onClick={() => setExpanded(true)}>Start a claim on behalf of a member</button>
      : <form className="fund-form" onSubmit={(event) => {
        event.preventDefault();
        if (!member || busy) return;
        setBusy(true);
        setError("");
        const confirmedPermission = new FormData(event.currentTarget).get("permission") === "on";
        void open({ fundId, membershipId: member, confirmedPermission }).then(onOpen)
          .catch((reason: unknown) => setError(errorMessage(reason, "Couldn’t start the claim."))).finally(() => setBusy(false));
      }}>
        <FundMeetingMember fundId={fundId} label="Who is the claim for?" value={member} onChange={setMember} excludeSelf />
        <label className="claim-checkbox"><input type="checkbox" name="permission" required /> The member asked me to record this claim for them.</label>
        <div className="fund-admin-actions">
          <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Opening…" : "Open meeting claim"}</button>
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => setExpanded(false)}>Cancel</button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>}
  </SectionCard>;
}

type ClaimScope = "mine" | "review" | "shared" | "meeting" | "meetingDrafts";

function ClaimLists({ fundId, onOpen, canManage }: { fundId: Id<"funds">; onOpen: (id: Id<"fundClaims">) => void; canManage: boolean }) {
  const canReview = useQuery(api.fundClaims.canReview, { fundId });
  const [scope, setScope] = useState<ClaimScope | null>(null);
  const [stage, setStage] = useState<ClaimStage>("active");
  const scopes: ClaimScope[] = [];
  if (canReview) scopes.push("review");
  if (canManage) scopes.push("meeting", "meetingDrafts");
  scopes.push("mine", "shared");
  const view = scope && scopes.includes(scope) ? scope : canReview ? "review" : canManage ? "meeting" : "mine";
  const names = { mine: "My claims", review: "Treasurer review", shared: "Shared with the fund", meeting: "For family meetings", meetingDrafts: "Meeting drafts" };
  const filters: { value: ClaimStage; label: string }[] = [
    { value: "active", label: "Active" },
    { value: "awaitingPayment", label: "Awaiting payment" },
    { value: "approved", label: "Approved" },
    { value: "closed", label: "Declined or withdrawn" },
    { value: "all", label: "All" },
  ];
  const guidance = {
    mine: "Follow your request from draft to payment. A treasurer checks the details before members receive a proposal.",
    review: "Check the evidence and limits in the fund rules, then put an eligible amount to members for a vote.",
    shared: "See proposals shared with members, cast any vote you’re eligible for, and look up past decisions.",
    meeting: "Open a submitted claim to record what the family decided and what the treasurers did.",
    meetingDrafts: "Continue claims an administrator started for a member.",
  };
  return <>
    <div className="fund-claim-filters">
      <div className="fund-filter-row" role="group" aria-label="Claim view">
        {scopes.map((option) => <button key={option} type="button" aria-pressed={view === option}
          onClick={() => { setScope(option); setStage("active"); }}>{names[option]}</button>)}
      </div>
      <p>{guidance[view]}</p>
      {view !== "meetingDrafts" && <div className="fund-filter-row" role="group" aria-label="Claim status">
        {filters.map(({ value, label }) => <button key={value} type="button" aria-pressed={stage === value}
          onClick={() => setStage(value)}>{label}</button>)}
      </div>}
    </div>
    {view === "shared" ? <SharedClaimList fundId={fundId} stage={stage} onOpen={onOpen} />
      : <ClaimList fundId={fundId} view={view} stage={stage} onOpen={onOpen} />}
    <details className="fund-inline-guide">
      <summary>How a claim moves through the fund</summary>
      <ol>
        <li><strong>Request support.</strong> Describe the expense, check the limits and attach an estimate, invoice or receipt.</li>
        <li><strong>Review the request.</strong> A treasurer checks the facts and can ask you for more information.</li>
        <li><strong>Vote on the proposal.</strong> Members see a summary, proposed amount and the effect on the fund.</li>
        <li><strong>Record payment.</strong> If the vote passes, treasurers set aside and verify the payment before it shows as paid.</li>
      </ol>
    </details>
  </>;
}

type ClaimListProps = { fundId: Id<"funds">; stage: ClaimStage; onOpen: (id: Id<"fundClaims">) => void };

function SharedClaimList({ fundId, stage, onOpen }: ClaimListProps) {
  const { results, status, loadMore } = usePaginatedQuery(api.fundDashboard.claims, { fundId, stage }, { initialNumItems: 12 });
  return <ClaimResults count={results.length} status={status} loadMore={loadMore} stage={stage}>
    {results.map((item) => <ClaimRow key={item.id} status={item.status} title={item.summary}
      owner={item.owner} claimant={item.claimant}
      amount={item.paidPence ?? item.approvedPence ?? item.requestedPence}
      amountLabel={item.paidPence !== undefined ? "Paid" : item.approvedPence !== undefined ? "Approved" : "Requested"}
      description={item.category && claimCategories[item.category]} onOpen={() => onOpen(item.id)}
      action={item.status === "voting" ? "Review proposal" : "View claim"} />)}
  </ClaimResults>;
}

function SharedClaim({ fundId, claimId, onReviewRules, onFundSettings }: {
  fundId: Id<"funds">; claimId: string; onReviewRules: () => void; onFundSettings: () => void;
}) {
  const claim = useQuery(api.fundDashboard.claim, { fundId, id: claimId });
  if (claim === undefined) return <p role="status">Opening claim…</p>;
  if (!claim) return <p>Claim unavailable.</p>;
  return <>
    <SectionCard title={claim.summary} bodyClassName="fund-card-body">
      <ClaimRequester {...claim} />
      {claim.paidPence !== undefined && <p>{money.format(claim.paidPence / 100)} paid</p>}
    </SectionCard>
    <FundClaimTimeline status={claim.status} progress={claim.progress} owner={claim.owner} onReviewRules={onReviewRules} onFundSettings={onFundSettings} />
    <FundDecision fundId={fundId} claimId={claimId} sharedId={claim.id} />
  </>;
}

function ClaimList({ fundId, stage, view, onOpen }: ClaimListProps & { view: Exclude<ClaimScope, "shared"> }) {
  const { results, status, loadMore } = usePaginatedQuery(api.fundClaims.list, { fundId, view, stage }, { initialNumItems: 12 });
  return <ClaimResults count={results.length} status={status} loadMore={loadMore} stage={stage}>
    {results.map((claim) => <ClaimRow key={claim.id} status={claim.status}
      owner={claim.owner} claimant={claim.claimant}
      title={claim.category ? claimCategories[claim.category] : "Expense details to complete"}
      description={claim.preview && `${claim.preview}${claim.preview.length === 120 ? "…" : ""}`}
      amount={claim.requestedPence} amountLabel="Requested" onOpen={() => onOpen(claim.id)}
      action={view === "review" ? "Review claim" : claim.status === "draft" ? "Continue draft" : "View claim"}
      statusText={claim.status === "draft" && claim.sharedWithTreasurers ? "Help requested" : undefined} />)}
  </ClaimResults>;
}

function ClaimResults({ count, status, loadMore, stage, children }: {
  count: number; status: PaginationStatus; loadMore: (count: number) => void; stage: ClaimStage; children: ReactNode;
}) {
  useEffect(() => {
    if (!count && status === "CanLoadMore") loadMore(12);
  }, [count, status, loadMore]);
  const labels = { active: "Active claims", awaitingPayment: "Claims awaiting payment", approved: "Approved claims", closed: "Declined or withdrawn claims", all: "All claims" };
  return <section className="fund-claim-results" aria-label={labels[stage]}>
    {count ? <ul className="fund-claim-rows" role="list">{children}</ul>
      : status === "Exhausted" ? <p>No {labels[stage].toLowerCase().replace(/^all /, "")} to show.</p>
      : <p role="status">Looking for matching claims…</p>}
    {count > 0 && status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => loadMore(12)}>More claims</button>}
  </section>;
}

export function ClaimRequester({ owner, claimant }: { owner: boolean; claimant?: string }) {
  return <p className="fund-claim-requester" data-owner={owner}>{owner ? "Your claim" : claimant ? `Requested by ${claimant}` : "Requester’s name is private"}</p>;
}

function ClaimRow({ status, title, description, amount, amountLabel, action, onOpen, statusText, owner, claimant }: {
  status: Claim["status"]; title: string; description?: string; amount?: number; amountLabel: string;
  action: string; onOpen: () => void; statusText?: string; owner: boolean; claimant?: string;
}) {
  return <li className="fund-claim-row" data-status={status}>
    <div className="fund-claim-row-detail">
      <span className="fund-status-pill" data-status={status}>{statusText ?? statusLabel[status]}</span>
      <h3>{title}</h3>
      <ClaimRequester owner={owner} claimant={claimant} />
      {description && <p>{description}</p>}
    </div>
    {amount !== undefined && <div className="fund-claim-row-amount"><span>{amountLabel}</span><strong>{pounds(amount)}</strong></div>}
    <button type="button" className="btn-secondary" onClick={onOpen}>{action}</button>
  </li>;
}

function ClaimDetail({ fundId, claim, onReviewRules }: { fundId: Id<"funds">; claim: Claim; onReviewRules: () => void }) {
  const ref = { fundId, id: claim.id };
  const withdraw = useMutation(api.fundClaims.withdraw);
  const setNameSharing = useMutation(api.fundClaims.setNameSharing);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [withdrawError, setWithdrawError] = useState("");
  const [sendingMessage, setSendingMessage] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const editing = (claim.owner || claim.canEditOnBehalf) && (claim.status === "draft" || claim.status === "needsInformation");
  return (
    <>
      {!claim.owner && claim.submittedAt && <TreasurerLimitPreview fundId={fundId} id={claim.id} status={claim.status} />}
      {editing ? <ClaimDraft claim={claim} fundId={fundId} locked={submitting || (claim.status === "needsInformation" && sendingMessage)} /> : <ClaimSummary details={claim.details} />}
      <div inert={submitting}><ClaimEvidence claim={claim} fundId={fundId} /></div>
      {editing && claim.status === "draft" && <SubmitClaim claim={claim} fundId={fundId} onReviewRules={onReviewRules} busy={submitting} onBusyChange={setSubmitting} />}
      <ClaimMessages claim={claim} fundId={fundId} busy={sendingMessage} onBusyChange={setSendingMessage} />
      {claim.owner && claim.submittedAt && <details className="fund-inline-guide">
        <summary>Who can see my name?</summary>
        <p>{claim.shareRequesterName ? "Active members can see your name alongside any proposal shared for this claim."
          : "Your name is visible to fund administrators and treasurers. You can share it with members who can see the proposal."}</p>
        <FundForm label={claim.shareRequesterName ? "Hide my name from members" : "Share my name with members"}
          submit={() => setNameSharing({ ...ref, shareRequesterName: !claim.shareRequesterName })} />
      </details>}
      {claim.owner && !["withdrawn", "declined", "paid"].includes(claim.status) && (
        <button className="btn-secondary" type="button" onClick={() => setConfirmWithdraw(true)}>Withdraw claim</button>
      )}
      {withdrawError && <p role="alert">{withdrawError}</p>}
      <ConfirmDialog open={confirmWithdraw} title="Withdraw this claim?" description="The claim will stay in your history as withdrawn."
        confirmLabel="Withdraw claim" onCancel={() => setConfirmWithdraw(false)} onConfirm={async () => {
          setWithdrawError("");
          try { await withdraw(ref); } catch (reason) { setWithdrawError(errorMessage(reason, "Couldn’t withdraw the claim.")); }
          setConfirmWithdraw(false);
        }} />
    </>
  );
}

function amountPence(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !value) return undefined;
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error("Enter pounds and up to two decimal places.");
  const [pounds, pence = ""] = value.split(".");
  const amount = Number(pounds) * 100 + Number(pence.padEnd(2, "0"));
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error("Enter a positive amount.");
  return amount;
}

function previewPence(value: string) {
  try { return amountPence(value); }
  catch { return undefined; }
}

function ClaimDraft({ claim, fundId, locked }: { claim: Claim; fundId: Id<"funds">; locked: boolean }) {
  const save = useMutation(api.fundClaims.saveDraft);
  const [initial, setInitial] = useState({ revision: claim.revision, details: claim.details });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [category, setCategory] = useState(claim.details.category ?? "");
  const [cost, setCost] = useState(claim.details.totalPence === undefined ? "" : (claim.details.totalPence / 100).toFixed(2));
  const [request, setRequest] = useState(claim.details.requestedPence === undefined ? "" : (claim.details.requestedPence / 100).toFixed(2));
  const costPence = previewPence(cost);
  const deferredCostPence = useDeferredValue(costPence);
  const limits = useQuery(api.fundClaims.preview, isClaimCategory(category) && deferredCostPence !== undefined
    ? { fundId, id: claim.id, category, totalPence: deferredCostPence } : "skip");
  const requestedPence = previewPence(request);

  async function saveDetails(form: HTMLFormElement) {
    const data = new FormData(form);
    const category = data.get("category");
    const date = data.get("date");
    const description = data.get("description");
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const details = {
        category: typeof category === "string" && isClaimCategory(category) ? category : undefined,
        expenseDate: typeof date === "string" && date ? date : undefined,
        description: typeof description === "string" ? description.trim() : "",
        totalPence: amountPence(data.get("total")), requestedPence: amountPence(data.get("requested")),
      } satisfies ClaimDetails;
      await save({ fundId, id: claim.id, revision: initial.revision, details });
      setInitial({ revision: initial.revision + 1, details });
      setMessage("Draft saved.");
    } catch (reason) {
      setError(errorMessage(reason, "Check the expense date and amounts, then try saving again."));
    } finally { setBusy(false); }
  }

  const { details } = initial;
  return (
    <div className="fund-draft-layout">
    <SectionCard title="Expense details" id="claim-expense" subtitle="Step 1 of 3">
      <SaveForm key={initial.revision} className="fund-form" saveTitle="Claim draft" saveLabel="Save draft" saving={busy} inert={locked || busy}
        onSubmit={(event) => { event.preventDefault(); void saveDetails(event.currentTarget); }}>
        <label>Expense category<select className="form-input" name="category" value={category} onChange={(event) => {
          const value = event.target.value;
          setCategory(isClaimCategory(value) ? value : "");
        }}>
          <option value="">Choose a category</option>
          {categoryEntries.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <details className="fund-inline-help"><summary>What expenses can I claim?</summary>
          <p>Urgent repairs, medical or dental costs, funerals and insurance excess are normally eligible. Job loss, urgent travel and essential appliances require an exception vote.</p>
          <p>Holidays, parties, routine servicing, fines, business investments, ordinary bills and debt repayments are excluded.</p>
        </details>
        <label>Expense date<input className="form-input" type="date" name="date" defaultValue={details.expenseDate} /></label>
        <label>Brief explanation<textarea className="form-input" rows={3} maxLength={2000} name="description"
          placeholder="What happened, and what would the fund help you cover?" defaultValue={details.description} /></label>
        <div className="fund-expense-amounts">
        <label>Total cost (£)<input className="form-input" name="total" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?"
          value={cost} onChange={(event) => setCost(event.target.value)} /></label>
        <label>Amount requested (£)<input className="form-input" name="requested" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?"
          value={request} onChange={(event) => setRequest(event.target.value)} /></label>
        </div>
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save draft"}</button>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
      </SaveForm>
    </SectionCard>
    <SectionCard title="Check your request" bodyClassName="fund-card-body">
      {!category || costPence === undefined ? <p>Choose an expense category and enter the total cost to see what you can request and how it would affect the fund.</p>
        : deferredCostPence !== costPence || limits === undefined ? <p role="status">Checking the current limits…</p>
        : limits === null ? <p>The fund needs current rules before the app can estimate support.</p>
        : <FundClaimGuidance limits={limits} requested={requestedPence} draft
          onUseMaximum={locked || busy ? undefined : () => setRequest((limits.maximum / 100).toFixed(2))} />}
      {request && requestedPence === undefined && <p>Enter your request in pounds and pence.</p>}
    </SectionCard>
    </div>
  );
}

function isClaimCategory(category: string): category is keyof typeof claimCategories {
  return Object.prototype.hasOwnProperty.call(claimCategories, category);
}

function ClaimSummary({ details }: { details: ClaimDetails }) {
  return (
    <SectionCard title="Expense details" bodyClassName="fund-card-body">
      <strong>{details.category ? claimCategories[details.category] : "Uncategorised claim"}</strong>
      {details.expenseDate && <p>Expense date <time dateTime={details.expenseDate}>{details.expenseDate}</time></p>}
      {details.description && <p className="claim-description">{details.description}</p>}
      {details.totalPence !== undefined && <p>Total cost {money.format(details.totalPence / 100)}</p>}
      {details.requestedPence !== undefined && <p>Amount requested {money.format(details.requestedPence / 100)}</p>}
    </SectionCard>
  );
}

function SubmitClaim({ claim, fundId, onReviewRules, busy, onBusyChange }: {
  claim: Claim; fundId: Id<"funds">; onReviewRules: () => void; busy: boolean; onBusyChange: (busy: boolean) => void;
}) {
  const consent = useMemberConstitutionStatus(fundId);
  const dirty = useManualFormPending();
  const submit = useMutation(api.fundClaims.submit);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const { category, expenseDate, description, totalPence, requestedPence } = claim.details;
  const detailsReady = Boolean(category && expenseDate && description && totalPence && requestedPence &&
    requestedPence <= totalPence);
  const evidenceReady = claim.evidence.some((file) => file.purpose === undefined);

  return (
    <SectionCard title="Submit for review" subtitle="Step 3 of 3" bodyClassName="fund-card-body fund-form">
      {!detailsReady && <p>Complete and save the expense details. The amount requested must be within the total expense.</p>}
      {!evidenceReady && <p>Add an estimate, invoice or receipt in Supporting evidence.</p>}
      <p>{claim.canEditOnBehalf
        ? "Confirm the member has reviewed what you’re submitting. Their claim details and receipts are available to them, the treasurers and fund administrators."
        : "You, the fund administrators and the treasurers can open the full description and evidence. If a proposal is shared for a vote, active fund members will see your name and a short summary. Assigned voters can see evidence prepared for them."}</p>
      <p>Remove account numbers and any personal information the treasurer doesn’t need.</p>
      {!claim.canEditOnBehalf && consent?.needsAgreement && <button type="button" className="btn-secondary" onClick={onReviewRules}>Review and agree to the fund rules</button>}
      {claim.canEditOnBehalf && <p>The member needs to have agreed to the current fund rules in their own account.</p>}
      {!claim.canEditOnBehalf && consent && !consent.activeId && <p>The fund must publish its rules before you can submit a claim.</p>}
      {dirty && <p>Save your changes before submitting.</p>}
      <label className="claim-checkbox"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        {claim.canEditOnBehalf ? "The member has agreed to these claim details and who can see them." : "I’ve reviewed what I’m sharing and who can see it."}</label>
      <button type="button" className="btn-primary" disabled={(!claim.canEditOnBehalf && (!consent?.activeId || consent.needsAgreement)) || !detailsReady || !evidenceReady || !confirmed || dirty || busy}
        onClick={() => {
          onBusyChange(true);
          setError("");
          void submit({ id: claim.id, fundId, revision: claim.revision, confirmedSharing: confirmed, shareRequesterName: claim.owner }).catch((reason: unknown) => {
            setError(errorMessage(reason, "Couldn’t submit your claim. Try again."));
          }).finally(() => onBusyChange(false));
        }}>{busy ? "Submitting…" : claim.canEditOnBehalf ? "Submit on behalf of member" : "Submit claim"}</button>
      {error && <p role="alert">{error}</p>}
    </SectionCard>
  );
}

function ClaimEvidence({ claim, fundId }: { claim: Claim; fundId: Id<"funds"> }) {
  const upload = useAction(api.fundClaimFiles.upload);
  const remove = useMutation(api.fundClaims.removeEvidence);
  const transfers = usePaginatedQuery(api.fundClaims.transferEvidence, claim.submittedAt ? { fundId, id: claim.id } : "skip", { initialNumItems: 5 });
  const files = [...claim.evidence, ...transfers.results.map((file) => ({ ...file, purpose: "transfer" as const }))];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Id<"fundClaimEvidence"> | null>(null);
  const expenseCount = claim.evidence.filter((file) => file.purpose === undefined).length;
  const canAttach = (claim.owner || claim.canEditOnBehalf) && (claim.status === "draft" || claim.status === "needsInformation") && expenseCount < claimEvidenceLimit;
  const canRemove = (claim.owner || claim.canEditOnBehalf) && claim.status === "draft";

  async function attach(form: HTMLFormElement) {
    const file = new FormData(form).get("evidence");
    setError("");
    if (!(file instanceof File) || file.size === 0 || file.size > claim.evidenceMaxMb * 1024 * 1024) {
      setError(`Choose a PDF, JPEG or PNG of up to ${claim.evidenceMaxMb} MB.`);
      return;
    }
    setBusy(true);
    try {
      await upload({ fundId, id: claim.id, filename: file.name, bytes: await file.arrayBuffer() });
      form.reset();
    } catch (reason) {
      setError(errorMessage(reason, "Upload interrupted. Choose Upload evidence to try again."));
    } finally { setBusy(false); }
  }

  return (
    <SectionCard title="Supporting evidence" subtitle={(claim.owner || claim.canEditOnBehalf) && claim.status === "draft" ? "Step 2 of 3" : undefined} bodyClassName="fund-card-body">
      {canAttach && (
        <form className="fund-form" onSubmit={(event) => { event.preventDefault(); void attach(event.currentTarget); }}>
          <label>Estimate, invoice or receipt<input type="file" name="evidence" accept=".pdf,.jpeg,.jpg,.png" required
            aria-describedby="claim-evidence-limit" /></label>
          <p id="claim-evidence-limit">Up to {claimEvidenceLimit} PDF, JPEG or PNG files, {claim.evidenceMaxMb} MB each. Remove unnecessary personal information before uploading.</p>
          <button type="submit" className="btn-secondary" disabled={busy}>{busy ? "Uploading…" : "Upload evidence"}</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {!files.length ? <p>No files attached.</p> : (
        <ul className="fund-admin-list">
          {files.map((file) => (
            <li key={file.id}>
              <strong>{file.filename}</strong>
              <p>{file.purpose === "transfer" ? "Bank transfer proof" : file.purpose === "voter" ? "Redacted voter copy" : "Expense evidence"}</p>
              <div className="fund-admin-actions">
                <button type="button" className="btn-secondary" aria-expanded={open === file.id} aria-label={`${open === file.id ? "Close preview of" : "Preview"} ${file.filename}`}
                  onClick={() => setOpen(open === file.id ? null : file.id)}>{open === file.id ? "Close preview" : "Preview"}</button>
                {canRemove && <button type="button" className="btn-secondary" aria-label={`Remove ${file.filename}`} onClick={() => {
                  setError("");
                  void remove({ fundId, id: claim.id, evidenceId: file.id }).catch((reason: unknown) => {
                    setError(errorMessage(reason, "Couldn’t remove the file."));
                  });
                }}>Remove</button>}
              </div>
              {open === file.id && <EvidencePreview fundId={fundId} id={claim.id} file={file} />}
            </li>
          ))}
        </ul>
      )}
      {transfers.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => transfers.loadMore(5)}>Older transfer proof</button>}
    </SectionCard>
  );
}

function EvidencePreview({ file, fundId, id }: ClaimRef & { file: Claim["evidence"][number] }) {
  const download = useAction(api.fundClaimFiles.download);
  const load = useCallback(() => download({ fundId, id, evidenceId: file.id }), [download, file.id, fundId, id]);
  if (file.mimeType === "application/pdf") return <PdfPreview id={`claim-evidence-${file.id}`} loadPdf={load} />;
  return <EvidenceImage load={load} />;
}

function EvidenceImage({ load }: { load: () => Promise<{ filename: string; mimeType: string; base64: string }> }) {
  const [image, setImage] = useState<{ url: string; filename: string }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    void load().then((result) => {
      if (!active) return;
      const bytes = Uint8Array.from(atob(result.base64), (character) => character.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: result.mimeType }));
      setImage({ url, filename: result.filename });
    }).catch((reason: unknown) => {
      if (active) setError(errorMessage(reason, "Couldn’t open the image. Try again."));
    });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [load]);
  if (error) return <p role="alert">{error}</p>;
  if (!image) return <p role="status">Loading image…</p>;
  return <div className="claim-evidence-image">
    <img src={image.url} alt={image.filename} />
    <a className="btn-secondary" href={image.url} download={image.filename}>Download image</a>
  </div>;
}

const messageLabel = { help: "Help requested", request: "Information requested", reply: "Reply" };

function ClaimMessages({ fundId, claim, busy, onBusyChange }: { fundId: Id<"funds">; claim: Claim; busy: boolean; onBusyChange: (busy: boolean) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(api.fundClaims.messages, { fundId, id: claim.id }, { initialNumItems: 8 });
  const send = useMutation(api.fundClaims.sendMessage);
  const pendingEdits = useManualFormPending();
  const [error, setError] = useState("");
  const needsSave = (claim.owner || claim.canEditOnBehalf) && claim.status === "needsInformation" && pendingEdits;
  const privateDraft = claim.status === "draft" && !claim.sharedWithTreasurers;
  const action = claim.owner && privateDraft ? { kind: "help", label: "Ask a treasurer for help" } as const
    : !claim.owner && claim.status === "submitted" ? { kind: "request", label: "Request more information" } as const
    : ((claim.owner || claim.canEditOnBehalf) && claim.status === "needsInformation") || (claim.status === "draft" && claim.sharedWithTreasurers)
      ? { kind: "reply", label: "Send reply" } as const : null;

  if (!action && !results.length) return null;
  return (
    <SectionCard title={privateDraft ? "Private help" : "Claim messages"} id="claim-messages" bodyClassName="fund-card-body">
      {action && (
        <form className="fund-form" onSubmit={(event) => {
          event.preventDefault();
          if (busy || needsSave) return;
          const form = event.currentTarget;
          const text = new FormData(form).get("message");
          if (typeof text !== "string") return;
          setError("");
          onBusyChange(true);
          void send({ fundId, id: claim.id, kind: action.kind, text }).then(() => form.reset()).catch((reason: unknown) => {
            setError(errorMessage(reason, "Couldn’t send the message. Try again."));
          }).finally(() => onBusyChange(false));
        }}>
          {privateDraft && <p>Asking for help shares this draft and its evidence with active treasurers.</p>}
          {needsSave && <p>Save your expense changes before sending your reply.</p>}
          <label>{action.kind === "request" ? "What information is needed?" : "Message"}<textarea className="form-input" name="message" maxLength={1500} required /></label>
          <button type="submit" className="btn-secondary" disabled={busy || needsSave}>{busy ? "Sending…" : action.label}</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {results.length > 0 && <ul className="fund-admin-list">{results.map((message) =>
        <li key={message.id}><strong>{messageLabel[message.kind]}</strong><p className="claim-description">{message.text}</p></li>,
      )}</ul>}
      {status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => loadMore(8)}>Older messages</button>}
    </SectionCard>
  );
}
