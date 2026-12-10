import { SectionCard } from "./ui";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { toast } from "sonner";
import { useState, type FormEvent } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { FundAgreementList } from "./FundDocuments";
import { field, FundField, FundForm } from "./FundForm";
import { SaveForm } from "./SaveForm";

type Member = FunctionReturnType<typeof api.fundMembership.list>["page"][number];
type Change = FunctionArgs<typeof api.fundMembership.change>["change"];

function errorMessage(error: unknown) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : "The change couldn’t be completed. Try again.";
}

export function FundAdministration({ fundId }: { fundId: Id<"funds"> }) {
  const invitations = usePaginatedQuery(api.fundInvitations.list, { fundId }, { initialNumItems: 12 });
  const members = usePaginatedQuery(api.fundMembership.list, { fundId }, { initialNumItems: 12 });
  const send = useAction(api.fundInviteEmail.send);
  const revoke = useMutation(api.fundInvitations.revoke);
  const change = useMutation(api.fundMembership.change);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteMessage, setInviteMessage] = useState("");
  const [selected, setSelected] = useState<Id<"fundMemberships"> | null>(null);

  async function updateInvitation(action: () => Promise<null>, success: string) {
    setBusy(true);
    setInviteError("");
    setInviteMessage("");
    try {
      await action();
      setInviteMessage(success);
    } catch (error) {
      setInviteError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fund-administration">
      <PaymentChecks fundId={fundId} canEdit />
      <VotingPrivacy fundId={fundId} canEdit />
      <PaymentVisibility fundId={fundId} />
      <SectionCard title="Invitations" id="fund-invitations-heading" bodyClassName="fund-card-body">
        <SaveForm className="fund-form" saveTitle="Invitation" saveLabel="Send invitation" saving={busy} inert={busy} onSubmit={(event) => {
          event.preventDefault();
          void updateInvitation(async () => {
            await send({ fundId, recipient: { email } });
            setEmail("");
            return null;
          }, "Invitation sent.");
        }}>
          <label htmlFor="fund-invitation-email">Email address</label>
          <input id="fund-invitation-email" className="form-input" type="email" maxLength={254} required
            value={email} onChange={(event) => setEmail(event.target.value)} />
          <button type="submit" className="btn-primary" disabled={busy}>Send invitation</button>
        </SaveForm>
        {inviteMessage && <p role="status">{inviteMessage}</p>}
        {inviteError && <p role="alert">{inviteError}</p>}
        {invitations.status === "LoadingFirstPage" ? <p role="status">Loading invitations…</p> : invitations.results.length === 0 && <p>No invitations yet.</p>}
        <ul className="fund-admin-list">
          {invitations.results.map((invite) => {
            const status = invite.used ? "Used" : invite.declined ? "Declined" : invite.revoked ? "Revoked" : invite.expiresAt <= Date.now() ? "Expired" :
              invite.delivery === "failed" ? "Delivery failed" : invite.delivery === "sending" ? "Sending" : "Sent";
            return (
              <li key={invite.id}>
                <strong>{invite.email}</strong>
                <p>{status}</p>
                {!invite.revoked && !invite.used && !invite.declined && (
                  <div className="fund-admin-actions">
                    <button className="btn-secondary" type="button" disabled={busy} aria-label={`Replace invitation to ${invite.email}`}
                      onClick={() => void updateInvitation(() => send({ fundId, recipient: { replace: invite.id } }), "Replacement invitation sent.")}>Replace</button>
                    <button className="btn-secondary" type="button" disabled={busy} aria-label={`Revoke invitation to ${invite.email}`}
                      onClick={() => void updateInvitation(() => revoke({ fundId, id: invite.id }), "Invitation revoked.")}>Revoke</button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {invitations.status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => invitations.loadMore(12)}>More invitations</button>}
      </SectionCard>
      <SectionCard title="Members" id="fund-members-heading" bodyClassName="fund-card-body">
        {members.status === "LoadingFirstPage" && <p role="status">Loading members…</p>}
        <ul className="fund-admin-list">
          {members.results.map((member) => (
            <li key={member.id}>
              <strong>{member.name || member.email || "Member"}</strong>
              <p>{member.status === "active" ? "Active" : member.status === "suspended" ? "Suspended" : "Former member"}</p>
              {member.status === "active" && <p>{member.roles.map((role) => role === "administrator" ? "Administrator" : "Treasurer").join(", ") || "Member"}</p>}
              {member.status !== "active" && <ReactivationControls fundId={fundId} membershipId={member.id} pending={member.reactivationPending} />}
              {member.status !== "former" && (
                selected === member.id
                  ? <MemberChangeForm member={member} onCancel={() => setSelected(null)} onSave={async (next, reason) => {
                    await change({ fundId, membershipId: member.id, reason, change: next });
                    setSelected(null);
                  }} />
                  : <button type="button" className="btn-secondary" onClick={() => setSelected(member.id)}>Manage member</button>
              )}
            </li>
          ))}
        </ul>
        {members.status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => members.loadMore(12)}>More members</button>}
      </SectionCard>
      <FundAgreementList fundId={fundId} view="admin" />
    </div>
  );
}

function PaymentVisibility({ fundId }: { fundId: Id<"funds"> }) {
  const settings = useQuery(api.fundContributions.summary, { fundId });
  const setVisibility = useMutation(api.fundContributions.setPaymentVisibility);
  return <SectionCard title="Who can see member payments?" bodyClassName="fund-card-body">
    <p>Every member can see their own payments. Choose who can see the monthly list of members, what they’ve paid and what’s still due.</p>
    {settings && <FundForm key={settings.paymentVisibility} label="Save payment visibility" submit={async (data) => {
      const visibility = field(data, "visibility");
      if (visibility === "treasurers" || visibility === "members") {
        await setVisibility({ fundId, visibility });
        toast.success("Payment visibility saved.");
      }
    }}>
      <label>Monthly payment list<select className="form-input" name="visibility" defaultValue={settings.paymentVisibility}>
        <option value="treasurers">Treasurers only</option>
        <option value="members">All active fund members</option>
      </select></label>
      <p>Treasurers still record payments and check them against the bank statement.</p>
    </FundForm>}
  </SectionCard>;
}

export function PaymentChecks({ fundId, canEdit = false }: { fundId: Id<"funds">; canEdit?: boolean }) {
  const mode = useQuery(api.fundPayouts.settings, { fundId });
  const save = useMutation(api.fundPayouts.setReviewMode);
  return <SectionCard title="Payment checks" id="fund-payment-checks" bodyClassName="fund-card-body">
    {mode && <p>{mode === "oneTreasurer"
      ? "One treasurer can prepare the payment, send it from the bank, and confirm it with proof."
      : "A second treasurer must approve the transfer and check the bank evidence before the claim is marked paid."}</p>}
    {mode && canEdit && <FundForm key={mode} label="Save payment checks" submit={async (data) => {
      const selected = field(data, "paymentChecks");
      if (selected === "oneTreasurer" || selected === "twoTreasurers") {
        await save({ fundId, mode: selected });
        toast.success("Payment checks saved.");
      }
    }}>
      <label>How many treasurers check each payment?
        <select className="form-input" name="paymentChecks" defaultValue={mode}>
          <option value="twoTreasurers">Two treasurers</option>
          <option value="oneTreasurer">One treasurer</option>
        </select>
      </label>
      <p>Payments keep the setting in place when a treasurer first prepares them. A treasurer’s own claim always needs someone else to handle the payment.</p>
    </FundForm>}
    {mode === undefined && <p role="status">Loading payment checks…</p>}
  </SectionCard>;
}

export function VotingPrivacy({ fundId, canEdit = false }: { fundId: Id<"funds">; canEdit?: boolean }) {
  const visibility = useQuery(api.fundVotes.settings, { fundId });
  const setVisibility = useMutation(api.fundVotes.setVisibility);
  return <SectionCard title="Voting privacy" bodyClassName="fund-card-body">
    <p>{canEdit ? "Choose how results are shared on future votes. " : ""}Open and past votes keep the privacy setting they started with.</p>
    {visibility && canEdit && <FundForm key={visibility} label="Save voting privacy" submit={async (data) => {
      const selected = field(data, "visibility");
      if (selected === "anonymous" || selected === "named") {
        await setVisibility({ fundId, visibility: selected });
        toast.success("Voting privacy saved.");
      }
    }}>
      <label>New votes<select className="form-input" name="visibility" defaultValue={visibility}>
        <option value="anonymous">Anonymous</option>
        <option value="named">Show voter names</option>
      </select></label>
      <p>Anonymous votes show totals only. For named votes, voter names show before the vote closes and individual choices show afterwards. When the requester keeps their name private, only the requester, fund administrators and treasurers can see voter names.</p>
    </FundForm>}
    {visibility && !canEdit && <p>New votes {visibility === "anonymous" ? "are anonymous." : "use named ballots. Private claims limit who can see voter names."}</p>}
    {visibility === undefined && <p role="status">Loading voting privacy…</p>}
  </SectionCard>;
}

function ReactivationControls({ fundId, membershipId, pending }: { fundId: Id<"funds">; membershipId: Id<"fundMemberships">; pending: boolean }) {
  const approve = useMutation(api.fundMembership.approveReactivation);
  return <details><summary>{pending ? "Reactivation awaiting agreement" : "Approve reactivation"}</summary>
    {pending && <p>Share the <a href={`/fund/${fundId}/reactivate`}>account-bound reactivation link</a> with this member. The approval expires in seven days.</p>}
    <FundForm label={pending ? "Revoke reactivation approval" : "Approve reactivation"}
      submit={(data) => approve({ fundId, membershipId, reason: field(data, "reason"), revoke: pending })}>
      <FundField name="reason" label="Family approval reference or reason" />
    </FundForm>
  </details>;
}

function MemberChangeForm({ member, onCancel, onSave }: {
  member: Member;
  onCancel: () => void;
  onSave: (change: Change, reason: string) => Promise<void>;
}) {
  const [action, setAction] = useState<Change["kind"]>(member.status === "active" ? "roles" : "remove");
  const [roles, setRoles] = useState(member.roles);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    const reason = new FormData(event.currentTarget).get("reason");
    try {
      await onSave(action === "roles" ? { kind: "roles", roles } : { kind: action }, typeof reason === "string" ? reason : "");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <SaveForm className="fund-form" saveTitle="Membership changes"
      saveLabel={action === "roles" ? "Save roles" : action === "suspend" ? "Suspend access" : "Remove access"}
      saving={pending} inert={pending} onSubmit={(event) => void submit(event)}>
      <label>Membership action
        <select className="form-input" value={action} onChange={(event) => {
          const value = event.target.value;
          if (value === "roles" || value === "suspend" || value === "remove") setAction(value);
        }}>
          {member.status === "active" && <><option value="roles">Change roles</option><option value="suspend">Suspend access</option></>}
          <option value="remove">Remove access</option>
        </select>
      </label>
      {action === "roles" && <fieldset className="fund-admin-roles">
        <legend>Fund roles</legend>
        {(["administrator", "treasurer"] as const).map((role) => (
          <label key={role}>
            <input type="checkbox" checked={roles.includes(role)} disabled={member.isCurrentUser && !member.roles.includes(role)}
              onChange={(event) => setRoles(event.target.checked ? [...roles, role] : roles.filter((item) => item !== role))} />
            {role === "administrator" ? "Administrator" : "Treasurer"}
          </label>
        ))}
      </fieldset>}
      <label>Reason or approval reference
        <input className="form-input" name="reason" minLength={3} maxLength={300} required />
      </label>
      <div className="fund-admin-actions">
        <button className="btn-secondary" type="button" disabled={pending} onClick={onCancel}>Cancel</button>
        <button className={action === "roles" ? "btn-primary" : "btn-danger"} type="submit" disabled={pending}>
          {action === "roles" ? "Save roles" : action === "suspend" ? "Suspend access" : "Remove access"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </SaveForm>
  );
}
