import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { SignOutButton } from "../SignOutButton";
import { ConstitutionReview } from "./FundConstitution";

export function FundInvitation({ token, regular, onBudget, onFund }: {
  token: string | null | undefined;
  regular: boolean;
  onBudget: () => void;
  onFund: (fundId: Id<"funds">) => void;
}) {
  const status = useQuery(api.fundInvitations.status, regular && token ? { token } : "skip");
  const request = useAction(api.fundInviteEmail.requestCode);
  const verify = useMutation(api.fundInvitations.verifyCode);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [verifyAgain, setVerifyAgain] = useState(false);
  const [code, setCode] = useState("");
  const hasCode = status?.kind === "eligible" && status.hasCode;

  async function sendCode(invite: string) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await request({ token: invite });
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
      {token === undefined || (regular && token && status === undefined) ? (
        <p role="status">Checking your invitation…</p>
      ) : !token || unavailable || status?.kind === "unavailable" ? (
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
        <ConstitutionReview token={token} onFund={onFund} onUnavailable={() => setUnavailable(true)}
          onVerifyAgain={() => { setCode(""); setMessage(""); setError(""); setVerifyAgain(true); }} />
      ) : status?.kind === "eligible" || verifyAgain ? (
        <div className="fund-form">
          <p>{verifyAgain ? "Request a new code to verify your email again." : "Verify your email to continue."}</p>
          {hasCode && (
            <form className="fund-form" onSubmit={(event) => {
              event.preventDefault();
              setBusy(true);
              setError("");
              setMessage("");
              void verify({ token, code }).then((result) => {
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
          <button type="button" className="btn-secondary" disabled={busy} onClick={() => void sendCode(token)}>
            {hasCode ? "Request another code" : "Email me a code"}
          </button>
          {message && <p role="status">{message}</p>}
          {error && <p role="alert">{error}</p>}
        </div>
      ) : null}
    </section>
  );
}
