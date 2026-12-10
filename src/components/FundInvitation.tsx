import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { InviteSource } from "../../convex/lib/fundInviteAccess";
import { SignOutButton } from "../SignOutButton";
import { ConstitutionReview } from "./FundConstitution";
import { ConfirmDialog } from "./ui";

export function FundInvitationNotice({ onReview }: { onReview: (invitationId: Id<"fundInvites">) => void }) {
  const [now, setNow] = useState(Date.now);
  const { results, status, loadMore } = usePaginatedQuery(api.fundInvitations.pending, {}, { initialNumItems: 8 });
  const active = results.filter(({ expiresAt }) => expiresAt > now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!active.length && status === "CanLoadMore") loadMore(8);
  }, [active.length, loadMore, status]);
  if (!active.length) return null;

  return <aside className="constitution-reminder" aria-label="Pending family fund invitations">
    <div>
      <strong>{active.length === 1 ? "You have a family fund invitation" : "You have family fund invitations"}</strong>
      <p>Review your invitation and verify your email to accept or decline.</p>
    </div>
    <div className="fund-admin-actions">
      {active.map(({ id }) => <a key={id} className="btn-secondary" href={`/fund/invite/${id}`} onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onReview(id);
      }}>Review invitation</a>)}
      {status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => loadMore(8)}>More invitations</button>}
    </div>
  </aside>;
}

export function FundInvitation({ source, regular, onBudget, onFund }: {
  source: InviteSource | null | undefined;
  regular: boolean;
  onBudget: () => void;
  onFund: (fundId: Id<"funds">) => void;
}) {
  const status = useQuery(api.fundInvitations.status, regular && source ? source : "skip");
  const request = useAction(api.fundInviteEmail.requestCode);
  const verify = useMutation(api.fundInvitations.verifyCode);
  const decline = useMutation(api.fundInvitations.decline);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [verifyAgain, setVerifyAgain] = useState(false);
  const [code, setCode] = useState("");
  const [confirmDecline, setConfirmDecline] = useState(false);
  const hasCode = status?.kind === "eligible" && status.hasCode;

  function requestVerificationAgain() {
    setCode("");
    setMessage("");
    setError("");
    setVerifyAgain(true);
  }

  async function sendCode(invite: InviteSource) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await request(invite);
      setMessage("Check your email for the verification code.");
    } catch (err) {
      setError(err instanceof ConvexError && typeof err.data === "string" ? err.data : "Couldn’t send a code. Try again shortly.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="workspace-entry fund-invitation" aria-labelledby="invitation-heading">
      <h1 id="invitation-heading">Family fund invitation</h1>
      {source === undefined || (regular && source && status === undefined) ? (
        <p role="status">Checking your invitation…</p>
      ) : !source || unavailable || status?.kind === "unavailable" ? (
        <>
          <p>This invitation is unavailable. Contact your fund administrator for help.</p>
          <button type="button" className="btn-secondary" onClick={onBudget}>Open Budget Allocations</button>
        </>
      ) : !regular || status?.kind === "wrongAccount" ? (
        <>
          <p>Sign in with the Budget Allocations account that uses the email address on the invitation.</p>
          <SignOutButton label="Switch account" className="btn-primary" />
        </>
      ) : status?.kind === "member" ? (
        <>
          <p>You already have access to this workspace.</p>
          <button type="button" className="btn-primary" onClick={() => onFund(status.fundId)}>Open the fund</button>
        </>
      ) : status?.kind === "verified" && !verifyAgain ? (
        <>
          <p>You’ve been invited to join <strong>{status.fundName}</strong>.</p>
          <div className="fund-admin-actions">
            <button type="button" className="btn-secondary" onClick={() => setConfirmDecline(true)}>Decline invitation</button>
            <button type="button" className="btn-secondary" onClick={onBudget}>Decide later</button>
          </div>
          <ConstitutionReview invitationSource={source} onFund={onFund} onUnavailable={() => setUnavailable(true)}
            onVerifyAgain={requestVerificationAgain} />
        </>
      ) : status?.kind === "eligible" || verifyAgain ? (
        <div className="fund-form">
          <p>{verifyAgain ? "Request a new code to verify your email again." : "Verify your email to continue."}</p>
          {hasCode && (
            <form className="fund-form" onSubmit={(event) => {
              event.preventDefault();
              setBusy(true);
              setError("");
              setMessage("");
              void verify({ ...source, code }).then((result) => {
                if (result === "unavailable") setUnavailable(true);
                if (result === "invalidCode") setError("That code is incorrect or expired. Try again or request a new code.");
                if (result === "verified") setVerifyAgain(false);
              }).catch(() => setError("Couldn’t check that code. Try again.")).finally(() => setBusy(false));
            }}>
              <label htmlFor="invitation-code">Verification code</label>
              <input id="invitation-code" className="auth-input-field" type="text" inputMode="numeric" autoComplete="one-time-code"
                pattern="[0-9]{8}" maxLength={8} value={code} onChange={(event) => setCode(event.target.value)} required />
              <button type="submit" className="btn-primary" disabled={busy}>Verify email</button>
            </form>
          )}
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void sendCode(source)}>
            {hasCode ? "Request another code" : "Email me a code"}
          </button>
          {message && <p role="status">{message}</p>}
          {error && <p role="alert">{error}</p>}
          <button type="button" className="btn-secondary" onClick={onBudget}>Back to Budget Allocations</button>
        </div>
      ) : null}
      <ConfirmDialog open={confirmDecline} title="Decline this invitation?"
        description="The invitation will close. A fund administrator can send you a new one if you change your mind."
        confirmLabel="Decline invitation" onCancel={() => setConfirmDecline(false)} onConfirm={async () => {
          if (!source) return;
          const result = await decline(source);
          setConfirmDecline(false);
          if (result === "verifyAgain") requestVerificationAgain();
          else if (result === "unavailable") setUnavailable(true);
          else {
            toast.success("Invitation declined.");
            onBudget();
          }
        }} />
    </section>
  );
}
