import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { claimCategories, claimEvidenceLimit, type ClaimDetails } from "../../convex/claimValidators";
import { PdfPreview } from "./PdfPreview";
import { SaveForm } from "./SaveForm";
import { useManualFormPending } from "./FloatingSave";
import { useMemberConstitutionStatus } from "./FundConstitution";
import { ConfirmDialog, PageHeader, SectionCard } from "./ui";
import { claimStatusLabels as statusLabel, FundDecision } from "./FundDecisions";

type Claim = NonNullable<FunctionReturnType<typeof api.fundClaims.read>>;
type ClaimRef = { fundId: Id<"funds">; id: Id<"fundClaims"> };
const categoryEntries = Object.entries(claimCategories);
const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}

export function FundClaims({ fundId, claimId, onList, onOpen, onReviewRules }: {
  fundId: Id<"funds">; claimId?: string; onList: () => void;
  onOpen: (id: Id<"fundClaims">) => void; onReviewRules: () => void;
}) {
  const claim = useQuery(api.fundClaims.read, claimId ? { fundId, id: claimId } : "skip");
  return (
    <section className="page-stack fund-claims" aria-labelledby="fund-claims-heading">
      <PageHeader id="fund-claims-heading" title={claimId ? "Claim details" : "Claims"}
        action={claimId ? <button className="btn-secondary" type="button" onClick={onList}>Back to claims</button>
          : <StartClaimButton fundId={fundId} onOpen={onOpen} />} />
      {!claimId ? <ClaimLists fundId={fundId} onOpen={onOpen} /> : claim === undefined ? <p role="status">Opening claim…</p>
        : claim === null ? <SharedClaim fundId={fundId} claimId={claimId} />
        : <><ClaimDetail key={claim.id} fundId={fundId} claim={claim} onReviewRules={onReviewRules} />
          <FundDecision key={`decision-${claim.id}`} fundId={fundId} claimId={claimId} claim={claim} /></>}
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
      }}>Start or continue a claim</button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function ClaimLists({ fundId, onOpen }: { fundId: Id<"funds">; onOpen: (id: Id<"fundClaims">) => void }) {
  const canReview = useQuery(api.fundClaims.canReview, { fundId });
  return <>
    <ClaimList fundId={fundId} view="mine" onOpen={onOpen} />
    <SharedClaimList fundId={fundId} onOpen={onOpen} />
    {canReview && <ClaimList fundId={fundId} view="review" onOpen={onOpen} />}
  </>;
}

function SharedClaimList({ fundId, onOpen }: { fundId: Id<"funds">; onOpen: (id: Id<"fundClaims">) => void }) {
  const history = usePaginatedQuery(api.fundDashboard.claims, { fundId }, { initialNumItems: 12 });
  return <SectionCard title="Shared claim history" bodyClassName="fund-card-body">
    {!history.results.length && <p>No proposals have been shared.</p>}
    <ul className="fund-admin-list">{history.results.map((item) => <li key={item.id}>
      <strong>{item.summary}</strong>
      <p>{statusLabel[item.status]}{item.category ? ` · ${claimCategories[item.category]}` : ""}</p>
      <p>{item.requestedPence === undefined ? "" : `Requested ${money.format(item.requestedPence / 100)}. `}
        {item.paidPence !== undefined ? `Paid ${money.format(item.paidPence / 100)} on ${item.paidDay}.` :
          item.approvedPence !== undefined ? `Approved ${money.format(item.approvedPence / 100)}.` : ""}</p>
      <button type="button" className="btn-secondary" onClick={() => onOpen(item.id)}>Open shared claim</button>
    </li>)}</ul>
    {history.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => history.loadMore(12)}>Earlier claims</button>}
  </SectionCard>;
}

function SharedClaim({ fundId, claimId }: { fundId: Id<"funds">; claimId: string }) {
  const claim = useQuery(api.fundDashboard.claim, { fundId, id: claimId });
  if (claim === undefined) return <p role="status">Opening claim…</p>;
  if (!claim) return <p>Claim unavailable.</p>;
  return <>
    <p>{statusLabel[claim.status]}{claim.paidPence === undefined ? "" : ` · ${money.format(claim.paidPence / 100)} on ${claim.day}`}</p>
    <p>{claim.summary}</p>
    <FundDecision fundId={fundId} claimId={claimId} sharedId={claim.id} />
  </>;
}

function ClaimList({ fundId, view, onOpen }: { fundId: Id<"funds">; view: "mine" | "review"; onOpen: (id: Id<"fundClaims">) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(api.fundClaims.list, { fundId, view }, { initialNumItems: 12 });
  return (
    <SectionCard title={view === "mine" ? "My claims" : "Shared with treasurers"} id={`claim-list-${view}`} bodyClassName="fund-card-body">
      {status === "LoadingFirstPage" ? <p role="status">Loading claims…</p> : !results.length ? <p>No claims here yet.</p> : (
        <ul className="fund-admin-list">
          {results.map((claim) => (
            <li key={claim.id}>
              <strong>{claim.category ? claimCategories[claim.category] : "Uncategorised claim"}</strong>
              <p>{statusLabel[claim.status]}{claim.status === "draft" && claim.sharedWithTreasurers ? " · Help requested" : ""}
                {claim.requestedPence ? ` · ${money.format(claim.requestedPence / 100)} requested` : ""}</p>
              {claim.preview && <p>{claim.preview}{claim.preview.length === 120 ? "…" : ""}</p>}
              <button type="button" className="btn-secondary" onClick={() => onOpen(claim.id)}>Open claim</button>
            </li>
          ))}
        </ul>
      )}
      {status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => loadMore(12)}>More claims</button>}
    </SectionCard>
  );
}

function ClaimDetail({ fundId, claim, onReviewRules }: { fundId: Id<"funds">; claim: Claim; onReviewRules: () => void }) {
  const ref = { fundId, id: claim.id };
  const withdraw = useMutation(api.fundClaims.withdraw);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [withdrawError, setWithdrawError] = useState("");
  const [sendingMessage, setSendingMessage] = useState(false);
  const editing = claim.owner && (claim.status === "draft" || claim.status === "needsInformation");
  return (
    <>
      <p role="status">{statusLabel[claim.status]}</p>
      {claim.claimant && <p>Claim from {claim.claimant}</p>}
      {editing ? <ClaimDraft claim={claim} fundId={fundId} locked={claim.status === "needsInformation" && sendingMessage} /> : <ClaimSummary details={claim.details} />}
      <ClaimEvidence claim={claim} fundId={fundId} />
      {editing && claim.status === "draft" && <SubmitClaim claim={claim} fundId={fundId} onReviewRules={onReviewRules} />}
      <ClaimMessages claim={claim} fundId={fundId} busy={sendingMessage} onBusyChange={setSendingMessage} />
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

function ClaimDraft({ claim, fundId, locked }: { claim: Claim; fundId: Id<"funds">; locked: boolean }) {
  const save = useMutation(api.fundClaims.saveDraft);
  const [initial, setInitial] = useState({ revision: claim.revision, details: claim.details });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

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
    <SectionCard title="Expense details">
      <SaveForm key={initial.revision} className="fund-form" saveTitle="Claim draft" saveLabel="Save draft" saving={busy} inert={locked || busy}
        onSubmit={(event) => { event.preventDefault(); void saveDetails(event.currentTarget); }}>
        <p>Urgent repairs, medical or dental expenses, funeral costs and insurance excess are usually eligible. Job loss, urgent travel and essential appliances are considered case by case.</p>
        <p>Holidays, parties, routine servicing, fines, business investments, ordinary bills and debt repayments are excluded.</p>
        <label>Expense category<select className="form-input" name="category" defaultValue={details.category ?? ""}>
          <option value="">Choose a category</option>
          {categoryEntries.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Expense date<input className="form-input" type="date" name="date" defaultValue={details.expenseDate} /></label>
        <label>Brief explanation<textarea className="form-input" rows={4} maxLength={2000} name="description" defaultValue={details.description} /></label>
        <label>Total cost (£)<input className="form-input" name="total" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?"
          defaultValue={details.totalPence === undefined ? "" : (details.totalPence / 100).toFixed(2)} /></label>
        <label>Amount requested (£)<input className="form-input" name="requested" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?"
          defaultValue={details.requestedPence === undefined ? "" : (details.requestedPence / 100).toFixed(2)} /></label>
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save draft"}</button>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
      </SaveForm>
    </SectionCard>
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

function SubmitClaim({ claim, fundId, onReviewRules }: { claim: Claim; fundId: Id<"funds">; onReviewRules: () => void }) {
  const consent = useMemberConstitutionStatus(fundId);
  const dirty = useManualFormPending();
  const submit = useMutation(api.fundClaims.submit);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <SectionCard title="Submit for review" bodyClassName="fund-card-body fund-form">
      <p>Only you and active treasurers can open the description and evidence at this stage. Remove account numbers and any personal information the treasurers don’t need.</p>
      {consent?.needsAgreement && <button type="button" className="btn-secondary" onClick={onReviewRules}>Review and agree to the constitution</button>}
      {consent && !consent.activeId && <p>The fund must publish a constitution before you can submit a claim.</p>}
      {dirty && <p>Save your changes before submitting.</p>}
      <label className="claim-checkbox"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I’ve reviewed my evidence and understand who can see it.</label>
      <button type="button" className="btn-primary" disabled={!consent?.activeId || consent.needsAgreement || !confirmed || dirty || busy}
        onClick={() => {
          setBusy(true);
          setError("");
          void submit({ id: claim.id, fundId, revision: claim.revision, confirmedSharing: confirmed }).catch((reason: unknown) => {
            setError(errorMessage(reason, "Couldn’t submit your claim. Try again."));
          }).finally(() => setBusy(false));
        }}>{busy ? "Submitting…" : "Submit claim"}</button>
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
  const canAttach = claim.owner && (claim.status === "draft" || claim.status === "needsInformation") && expenseCount < claimEvidenceLimit;
  const canRemove = claim.owner && claim.status === "draft";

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
    <SectionCard title="Supporting evidence" bodyClassName="fund-card-body">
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
  const needsSave = claim.owner && claim.status === "needsInformation" && pendingEdits;
  const privateDraft = claim.status === "draft" && !claim.sharedWithTreasurers;
  const action = claim.owner && privateDraft ? { kind: "help", label: "Ask a treasurer for help" } as const
    : !claim.owner && claim.status === "submitted" ? { kind: "request", label: "Request more information" } as const
    : (claim.owner && claim.status === "needsInformation") || (claim.status === "draft" && claim.sharedWithTreasurers)
      ? { kind: "reply", label: "Send reply" } as const : null;

  if (!action && !results.length) return null;
  return (
    <SectionCard title={privateDraft ? "Private help" : "Claim messages"} bodyClassName="fund-card-body">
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
