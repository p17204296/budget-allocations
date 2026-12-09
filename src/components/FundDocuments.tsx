import { PageHeader, SectionCard } from "./ui";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useCallback, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { PdfPreview } from "./PdfPreview";
import { useMemberConstitutionStatus } from "./FundConstitution";
import { fundDocumentMaxMb } from "../../convex/lib/claimEvidenceLimit";
import { field, FundForm, fundError } from "./FundForm";

type Agreement = FunctionReturnType<typeof api.fundAgreements.list>["page"][number];

const deliveryLabel = {
  pending: "Email queued",
  sending: "Sending email",
  sent: "Email sent",
  delayed: "Delivery delayed",
  delivered: "Email delivered",
  failed: "Email failed",
  bounced: "Email bounced",
  suppressed: "Email withheld",
  reviewNeeded: "Delivery needs review",
} satisfies Record<NonNullable<Agreement["delivery"]>["status"], string>;

export function FundDocuments({ fundId, onConstitution, onReviewRules, onVersion }: {
  fundId: Id<"funds">;
  onConstitution: () => void;
  onReviewRules: () => void;
  onVersion: (id: Id<"constitutionVersions">) => void;
}) {
  const current = useMemberConstitutionStatus(fundId);
  const versions = usePaginatedQuery(api.fundConstitution.history, {
    fundId, activeId: current?.activeId ?? undefined,
  }, { initialNumItems: 12 });
  return (
    <section className="page-stack" aria-labelledby="fund-documents-heading">
      <PageHeader id="fund-documents-heading" title="Documents" description="Find the fund rules, family files and copies of what you’ve agreed to." />
      <div className="fund-document-list">
        <SectionCard title="Fund rules" id="fund-constitution-link" bodyClassName="fund-card-body">
          <p>See how much members put in, what the fund can help pay for, and how the family makes decisions.</p>
          {current?.activeId && <div className="fund-admin-actions">
            <button type="button" className={current.needsAgreement ? "btn-secondary" : "btn-primary"} onClick={onConstitution}>Read the fund rules</button>
            {current.needsAgreement && <button type="button" className="btn-primary" onClick={onReviewRules}>Review and agree to the rules</button>}
          </div>}
          {versions.status === "LoadingFirstPage" ? <p role="status">Loading the rules…</p>
            : versions.results.length === 0 ? <p>The fund hasn’t published its rules yet.</p> : (
              <details className="fund-document-disclosure">
                <summary>Versions and changes</summary>
                <ul className="fund-admin-list">
                  {versions.results.map((version) => (
                    <li key={version.id}>
                      <strong>Version {version.version}{version.id === current?.activeId ? " · Current" : ""}</strong>
                      <p>Effective {formatConstitutionDate(version.effectiveAt)}</p>
                      {version.changes && <p>{version.changes}</p>}
                      {version.id !== current?.activeId && (
                        <button type="button" className="btn-secondary" onClick={() => onVersion(version.id)}>Read version {version.version}</button>
                      )}
                    </li>
                  ))}
                </ul>
                {versions.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => versions.loadMore(12)}>More versions</button>}
              </details>
            )}
        </SectionCard>
        <SharedFundDocuments fundId={fundId} />
        <FundAgreementList fundId={fundId} view="mine" />
      </div>
    </section>
  );
}

function SharedFundDocuments({ fundId }: { fundId: Id<"funds"> }) {
  const canManage = useQuery(api.fundMembership.canManage, { fundId });
  const documents = usePaginatedQuery(api.fundDocuments.list, { fundId }, { initialNumItems: 12 });
  const upload = useAction(api.fundDocumentFiles.upload);
  const [open, setOpen] = useState<Id<"fundDocuments"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function uploadDocument(form: HTMLFormElement) {
    const data = new FormData(form);
    const file = data.get("pdf");
    const title = data.get("title");
    setError("");
    setMessage("");
    if (!(file instanceof File) || !file.size || file.size > fundDocumentMaxMb * 1024 * 1024 || typeof title !== "string") {
      setError(`Choose a PDF of up to ${fundDocumentMaxMb} MB and give it a title.`);
      return;
    }
    setBusy(true);
    try {
      await upload({ fundId, title, filename: file.name, pdf: await file.arrayBuffer() });
      form.reset();
      setMessage("Shared document added.");
    } catch (err) {
      setError(err instanceof ConvexError && typeof err.data === "string" ? err.data : "Couldn’t upload the document. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title="Shared documents" id="shared-documents-heading" bodyClassName="fund-card-body">
      <p>Files the fund administrators have shared with the family.</p>
      {canManage && (
        <details className="fund-document-disclosure">
          <summary>Share a PDF with the fund</summary>
          <form className="fund-form" onSubmit={(event) => {
            event.preventDefault();
            void uploadDocument(event.currentTarget);
          }}>
            <label>Document title<input className="form-input" required maxLength={150} name="title" /></label>
            <label>PDF file
              <input type="file" name="pdf" accept="application/pdf,.pdf" aria-describedby="fund-document-limit" required />
            </label>
            <p id="fund-document-limit">Up to {fundDocumentMaxMb} MB. Active fund members can open shared documents.</p>
            <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Uploading…" : "Add shared document"}</button>
          </form>
        </details>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {documents.status === "LoadingFirstPage" ? <p role="status">Loading shared documents…</p>
        : documents.results.length === 0 ? <p>No shared documents yet.</p> : (
          <ul className="fund-admin-list">
            {documents.results.map((document) => <SharedDocument key={document.id} fundId={fundId} id={document.id}
              title={document.title} uploadedAt={document.uploadedAt} open={open === document.id}
              onToggle={() => setOpen(open === document.id ? null : document.id)} />)}
          </ul>
        )}
      {documents.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => documents.loadMore(12)}>More shared documents</button>}
    </SectionCard>
  );
}

function SharedDocument({ fundId, id, title, uploadedAt, open, onToggle }: {
  fundId: Id<"funds">; id: Id<"fundDocuments">; title: string; uploadedAt: number; open: boolean; onToggle: () => void;
}) {
  const download = useAction(api.fundDocumentFiles.download);
  const loadPdf = useCallback(() => download({ fundId, id }), [download, fundId, id]);
  const previewId = `shared-fund-document-${id}`;
  return (
    <li>
      <strong>{title}</strong>
      <p>Added {formatConstitutionDate(uploadedAt)}</p>
      <button type="button" className="btn-secondary" aria-expanded={open} aria-controls={open ? previewId : undefined}
        aria-label={`${open ? "Close preview of" : "Preview"} ${title}`} onClick={onToggle}>{open ? "Close preview" : "Preview PDF"}</button>
      {open && <PdfPreview id={previewId} loadPdf={loadPdf} />}
    </li>
  );
}

export function FundAgreementList({ fundId, view }: { fundId: Id<"funds">; view: "mine" | "admin" }) {
  const { results, status, loadMore } = usePaginatedQuery(api.fundAgreements.list, { fundId, view }, { initialNumItems: 12 });
  const [open, setOpen] = useState<Id<"constitutionAcceptances"> | null>(null);
  return (
    <SectionCard title={view === "mine" ? "Your signed agreements" : "Member agreements"} id="fund-agreements-heading" bodyClassName="fund-card-body" className="fund-agreement-list">
      {status === "LoadingFirstPage" ? <p role="status">Loading agreements…</p> :
        results.length === 0 ? <p>{view === "mine" ? "Copies of the rules you’ve agreed to will appear here." : "No agreements have been recorded."}</p> : (
          <ul className="fund-admin-list">
            {results.map((agreement) => (
              <AgreementRow key={agreement.id} fundId={fundId} agreement={agreement}
                open={open === agreement.id && agreement.canPreview} onToggle={() => setOpen(open === agreement.id ? null : agreement.id)} />
            ))}
          </ul>
        )}
      {status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => loadMore(12)}>More agreements</button>}
    </SectionCard>
  );
}

function AgreementRow({ fundId, agreement, open, onToggle }: {
  fundId: Id<"funds">;
  agreement: Agreement;
  open: boolean;
  onToggle: () => void;
}) {
  const download = useAction(api.fundConstitutionPdf.downloadAgreement);
  const request = useMutation(api.fundAgreements.requeue);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const loadPdf = useCallback(() => download({ fundId, acceptanceId: agreement.id }), [download, fundId, agreement.id]);
  const previewId = `agreement-preview-${agreement.id}`;
  const email = agreement.delivery;

  async function requeue(job: NonNullable<Agreement["delivery"]>) {
    if (!job.action) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request({ fundId, acceptanceId: agreement.id, previousJobId: job.id, action: job.action });
      setMessage("Email queued.");
    } catch (err) {
      setError(err instanceof ConvexError && typeof err.data === "string" ? err.data : "Couldn’t queue the email. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <li>
      <strong>{agreement.fullName}</strong>
      <p>Version {agreement.version} · Accepted {formatConstitutionDate(agreement.acceptedAt)}</p>
      {email && <p>{deliveryLabel[email.status]}</p>}
      <div className="fund-admin-actions">
        {agreement.canPreview && (
          <button className="btn-secondary" type="button" aria-expanded={open} aria-controls={open ? previewId : undefined}
            aria-label={`${open ? "Close PDF preview" : "Preview PDF"} for ${agreement.fullName}, version ${agreement.version}`} onClick={onToggle}>
            {open ? "Close PDF preview" : "Preview PDF"}
          </button>
        )}
        {email?.action && (
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void requeue(email)}>
            {email.action === "retry" ? "Retry email" : "Send another copy"}
          </button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {agreement.canVerifyDelivery && <AgreementEmailVerification fundId={fundId} acceptanceId={agreement.id} />}
      {open && <PdfPreview id={previewId} loadPdf={loadPdf} />}
    </li>
  );
}

function AgreementEmailVerification(args: { fundId: Id<"funds">; acceptanceId: Id<"constitutionAcceptances"> }) {
  const requestCode = useAction(api.fundInviteEmail.requestAgreementCode);
  const verifyCode = useMutation(api.fundAgreements.verifyDeliveryCode);
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState("");
  return <details>
    <summary>Verify email for this agreement</summary>
    <p>We’ll send a code to your account’s email address. After you verify it, we’ll queue a copy of the signed agreement.</p>
    <button type="button" className="btn-secondary" disabled={busy} onClick={() => {
      setBusy(true);
      setError("");
      void requestCode(args).then(() => setRequested(true)).catch((reason: unknown) => setError(fundError(reason))).finally(() => setBusy(false));
    }}>{busy ? "Sending…" : "Send verification code"}</button>
    {error && <p role="alert">{error}</p>}
    {requested && <p role="status">Verification code sent.</p>}
    <FundForm label="Verify email and queue agreement" submit={async (data) => {
      if (!await verifyCode({ ...args, code: field(data, "code") })) throw new Error("The code is invalid or expired. Request a new code if needed.");
    }}>
      <label>Verification code<input name="code" className="form-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" maxLength={8} required /></label>
    </FundForm>
  </details>;
}
