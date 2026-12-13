import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { InviteSource } from "../../convex/lib/fundInviteAccess";
import { formatConstitutionDate, type ConstitutionDocument, type ConstitutionSource } from "../../convex/constitutionValidators";
import { constitutionBody } from "../../convex/constitutionRules";
import { ConstitutionMarkdown, ConstitutionRuleReference } from "./ConstitutionReading";
import { PdfPreview } from "./PdfPreview";
import { Card, PageHeader, SectionCard } from "./ui";

function useScheduledRefresh(wait: number | null | undefined, refreshKey: number, setRefreshKey: Dispatch<SetStateAction<number>>) {
  useEffect(() => {
    if (wait == null) return;
    const id = window.setTimeout(() => setRefreshKey((key) => key + 1), Math.min(wait + 250, 2_147_483_647));
    return () => window.clearTimeout(id);
  }, [refreshKey, setRefreshKey, wait]);
}

function useCurrentConstitution(source: ConstitutionSource, enabled = true) {
  const [refreshKey, setRefreshKey] = useState(0);
  const current = useQuery(api.fundConstitution.current, enabled ? { source, refreshKey } : "skip");
  useScheduledRefresh(current?.refreshAfterMs, refreshKey, setRefreshKey);
  return { current, refresh: () => setRefreshKey((key) => key + 1) };
}

export function useMemberConstitutionStatus(fundId: Id<"funds">) {
  const [refreshKey, setRefreshKey] = useState(0);
  const status = useQuery(api.fundConstitution.memberStatus, { fundId, refreshKey });
  useScheduledRefresh(status?.refreshAfterMs, refreshKey, setRefreshKey);
  return status;
}

export function ConstitutionNotice({ fundId, fundName, onReview }: { fundId: Id<"funds">; fundName: string; onReview: () => void }) {
  const status = useMemberConstitutionStatus(fundId);
  if (!status?.needsAgreement) return null;
  return (
    <aside className="constitution-reminder" aria-label={`Updated rules for ${fundName}`}>
      <p><strong>{fundName}</strong> has updated its rules. Read version {status.version} before agreeing.</p>
      <button type="button" className="btn-secondary" onClick={onReview}>Review updated rules</button>
    </aside>
  );
}

function ConstitutionText({ source, document }: { source: ConstitutionSource; document: ConstitutionDocument }) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const download = useAction(api.fundConstitutionPdf.download);
  const loadPdf = useCallback(() => download({ source, versionId: document.id }), [document.id, download, source]);
  // An older backend returns only the rule summary until its functions are updated.
  const rules = document.rules?.tiers ? document.rules : undefined;
  return (
    <article className="constitution-document" aria-label={`Fund rules for ${document.fundName}`}>
      <header>
        <h2>{document.fundName}</h2>
        <p>Version {document.version} · Effective {formatConstitutionDate(document.effectiveAt)}</p>
      </header>
      <Card className="constitution-section">
        <h3>In brief</h3>
        <ConstitutionMarkdown text={document.summary} />
      </Card>
      <Card className="constitution-section">
        <details className="fund-document-disclosure" open={source.kind !== "member" || undefined}>
          <summary>Read the full rules (constitution)</summary>
          <ConstitutionMarkdown text={constitutionBody(document.text, rules)} />
        </details>
        <button type="button" className="btn-secondary" aria-expanded={previewOpen}
          aria-controls={previewOpen ? "constitution-pdf-preview" : undefined} onClick={() => setPreviewOpen(!previewOpen)}>
          {previewOpen ? "Close PDF preview" : "Preview PDF"}
        </button>
      </Card>
      {previewOpen && <PdfPreview id="constitution-pdf-preview" loadPdf={loadPdf} />}
      {rules && <ConstitutionRuleReference rules={rules} />}
    </article>
  );
}

export function ConstitutionReview({ invitationSource, onFund, onVerifyAgain, onUnavailable }: {
  invitationSource: InviteSource;
  onFund: (fundId: Id<"funds">) => void;
  onVerifyAgain: () => void;
  onUnavailable: () => void;
}) {
  const source = useMemo(() => ({ kind: "invitation", ...invitationSource } as const), [invitationSource]);
  const { current, refresh } = useCurrentConstitution(source);
  const accept = useMutation(api.fundConstitution.accept);
  const account = useQuery(api.auth.loggedInUser);
  const [typedName, setName] = useState<string>();
  const name = typedName ?? account?.name ?? "";
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const latestReviewed = useRef<Id<"constitutionVersions"> | undefined>(undefined);
  const currentId = current?.document?.id;
  useEffect(() => {
    if (!currentId) return;
    if (latestReviewed.current && latestReviewed.current !== currentId) {
      setNotice("The fund rules have changed. Review the current version before agreeing.");
    }
    latestReviewed.current = currentId;
  }, [currentId]);

  async function submit(versionId: Id<"constitutionVersions">, agreed: boolean) {
    setPending(true);
    setError("");
    try {
      const result = await accept({ ...invitationSource, versionId, fullName: name, agreed });
      switch (result.kind) {
        case "joined":
          onFund(result.fundId);
          break;
        case "reviewCurrent":
          setNotice("The fund rules have changed. Review the current version before agreeing.");
          refresh();
          break;
        case "verifyAgain":
          onVerifyAgain();
          break;
        case "unavailable":
          onUnavailable();
      }
    } catch (err) {
      setError(err instanceof ConvexError && typeof err.data === "string" ? err.data : "Couldn’t record your agreement. Try again.");
    } finally {
      setPending(false);
    }
  }

  if (current === undefined) return <p role="status">Loading the fund rules…</p>;
  if (current === null) return (
    <>
      <p>Verify your email again to read the fund rules.</p>
      <button type="button" className="btn-secondary" onClick={onVerifyAgain}>Verify email again</button>
    </>
  );
  const { document } = current;
  if (!document) return <p role="status">Email verified. The fund administrator will let you know when the fund rules are available.</p>;
  return (
    <>
      {notice && <p className="constitution-notice" role="status">{notice}</p>}
      <ConstitutionText key={`document-${document.id}`} source={source} document={document} />
      <AgreementForm key={`agreement-${document.id}`} version={document.version} name={name} setName={setName}
        nameLabel="Your name" nameNote="Saved on your account and shown to members of this fund." maxLength={80}
        error={error} pending={pending} label="Agree and join" onSubmit={(agreed) => void submit(document.id, agreed)} />
    </>
  );
}

function AgreementForm({ version, name, setName, error, pending, label, onSubmit, nameLabel = "Full name", nameNote, maxLength = 160 }: {
  version: number; name: string; setName: (name: string) => void; error: string; pending: boolean; label: string;
  onSubmit: (agreed: boolean) => void; nameLabel?: string; nameNote?: string; maxLength?: number;
}) {
  return (
    <SectionCard title="Accept this version">
      <form className="fund-form" onSubmit={(event) => {
        event.preventDefault();
        onSubmit(new FormData(event.currentTarget).get("agreed") === "on");
      }}>
        <label>{nameLabel}
          <input className="form-input" name="fullName" autoComplete="name" value={name}
            required maxLength={maxLength} onChange={(event) => setName(event.target.value)} />
        </label>
        {nameNote && <p>{nameNote}</p>}
        <label className="constitution-agreement">
          <input type="checkbox" name="agreed" required />
          <span>I have read the full fund rules and agree to version {version}.</span>
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" className="btn-primary" disabled={pending}>{pending ? "Recording agreement…" : label}</button>
      </form>
    </SectionCard>
  );
}

export function MemberReactivation({ requestedFundId, onFund, onBack }: {
  requestedFundId: string; onFund: (id: Id<"funds">) => void; onBack: () => void;
}) {
  const fundId = useQuery(api.fundMembership.reactivationTarget, { id: requestedFundId });
  return <section className="app-container page-stack" aria-labelledby="reactivate-heading">
    <PageHeader id="reactivate-heading" title="Restore fund membership"
      action={<button className="btn-secondary" type="button" onClick={onBack}>Open Budget Allocations</button>} />
    {fundId === undefined ? <p role="status">Checking the request…</p> : fundId ?
      <ReactivationAgreement fundId={fundId} onFund={onFund} /> : <p>This link is unavailable for your account.</p>}
  </section>;
}

function ReactivationAgreement({ fundId, onFund }: { fundId: Id<"funds">; onFund: (id: Id<"funds">) => void }) {
  const source = useMemo(() => ({ kind: "reactivation", fundId } as const), [fundId]);
  const { current, refresh } = useCurrentConstitution(source);
  const accept = useMutation(api.fundConstitution.reactivate);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (current === undefined) return <p role="status">Loading the fund rules…</p>;
  const document = current?.document;
  if (!document) return <p>To rejoin, you need the fund’s current rules and approval from an administrator.</p>;
  return <>
    <ConstitutionText key={document.id} source={source} document={document} />
    <AgreementForm key={`reactivation-${document.id}`} version={document.version} name={name} setName={setName} pending={pending} error={error}
      label="Agree and restore membership" onSubmit={(agreed) => {
        setPending(true); setError("");
        void accept({ fundId, versionId: document.id, fullName: name, agreed }).then((result) => {
          if (result === "active") onFund(fundId);
          else {
            setError(result === "reviewCurrent" ? "The fund rules have changed. Review the current version before agreeing." : "This approval is unavailable.");
            refresh();
          }
        }).catch((reason: unknown) => setError(reason instanceof ConvexError && typeof reason.data === "string" ? reason.data : "Unable to restore membership."))
          .finally(() => setPending(false));
      }} />
  </>;
}

export function MemberConstitution({ fundId, versionId, onHome }: { fundId: Id<"funds">; versionId?: string; onHome: () => void }) {
  const source = useMemo(() => ({ kind: "member", fundId } as const), [fundId]);
  const { current } = useCurrentConstitution(source, versionId === undefined);
  const historical = useQuery(api.fundConstitution.readVersion, versionId ? { fundId, versionId } : "skip");
  const loading = versionId ? historical === undefined : current === undefined;
  const document = versionId ? historical : current?.document;
  return (
    <section className="page-stack member-constitution" aria-labelledby="constitution-page-heading">
      <PageHeader id="constitution-page-heading" title="Fund rules" action={<button type="button" className="btn-secondary" onClick={onHome}>Back to documents</button>} />
      {loading ? <p role="status">Loading the fund rules…</p> : !document
        ? <p>The fund rules are unavailable.</p>
        : <ConstitutionText key={document.id} source={source} document={document} />}
    </section>
  );
}

export function MemberConstitutionReview({ fundId, onBack, onAccepted }: {
  fundId: Id<"funds">; onBack: () => void; onAccepted: () => void;
}) {
  const source = useMemo(() => ({ kind: "member", fundId } as const), [fundId]);
  const { current, refresh } = useCurrentConstitution(source);
  const status = useMemberConstitutionStatus(fundId);
  const agree = useMutation(api.fundConstitution.acceptVersion);
  const [typedName, setName] = useState<string>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const name = typedName ?? status?.suggestedName ?? "";

  async function submit(versionId: Id<"constitutionVersions">, agreed: boolean) {
    setError("");
    setPending(true);
    try {
      const result = await agree({ fundId, versionId, fullName: name, agreed });
      if (result.kind === "accepted") onAccepted();
      else if (result.kind === "reviewCurrent") {
        setError("The fund rules have changed. Review the current version before agreeing.");
        refresh();
      } else {
        setError("The fund rules are unavailable for your account.");
      }
    } catch (err) {
      setError(err instanceof ConvexError && typeof err.data === "string" ? err.data : "Couldn’t record your agreement. Try again.");
    } finally {
      setPending(false);
    }
  }

  const document = current?.document;
  return (
    <section className="page-stack member-constitution" aria-labelledby="constitution-review-heading">
      <PageHeader id="constitution-review-heading" title="Review the fund rules" action={<button type="button" className="btn-secondary" onClick={onBack}>Back to fund home</button>} />
      {current === undefined || status === undefined ? <p role="status">Loading the fund rules…</p> : !document || !status ? (
        <p>The fund rules are unavailable.</p>
      ) : (
        <>
          <ConstitutionText key={`review-${document.id}`} source={source} document={document} />
          {status.needsAgreement ? (
            <AgreementForm key={`consent-${document.id}`} version={document.version} name={name} setName={setName}
              error={error} pending={pending} label="Agree to this version" onSubmit={(agreed) => void submit(document.id, agreed)} />
          ) : <p role="status">Your agreement is up to date.</p>}
        </>
      )}
    </section>
  );
}
