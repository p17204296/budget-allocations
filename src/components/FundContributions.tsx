import { PageHeader, SectionCard } from "./ui";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { SaveForm } from "./SaveForm";

type FundRef = { fundId: Id<"funds"> };
type MemberRef = FundRef & { membershipId: Id<"fundMemberships"> };

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const pounds = (pence: number) => gbp.format(pence / 100);
const monthLabel = (month: string) => monthFormat.format(new Date(`${month}-01T12:00:00Z`));

export function FundContributions({ fundId }: FundRef) {
  const summary = useQuery(api.fundContributions.summary, { fundId });
  const start = useMutation(api.fundContributions.start);
  return (
    <section className="page-stack fund-contributions" aria-labelledby="fund-contributions-title">
      <PageHeader id="fund-contributions-title" title="Contributions" />
      {!summary ? <p role="status">Opening contributions…</p> : (
        <>
          <SectionCard title="Contribution schedule" bodyClassName="fund-card-body">
            {summary.firstMonth ? (
              <>
                <p>First month {monthLabel(summary.firstMonth)}</p>
                <p>Scheduled contributions to date <strong>{pounds(summary.scheduledPence)}</strong></p>
                {summary.nextMonth && <p>Next month to schedule {monthLabel(summary.nextMonth)}</p>}
              </>
            ) : <p>The fund hasn’t started scheduling contributions.</p>}
            {summary.canManage && !summary.firstMonth && (
              <ContributionForm title="Start contribution schedule" label="Start schedule" success="Schedule saved." submit={async (data) => {
                await start({ fundId, firstMonth: textField(data, "firstMonth"), approvalReference: textField(data, "reference") });
              }}>
                <label>First contribution month<input className="form-input" name="firstMonth" type="month" required /></label>
                <ReferenceInput />
              </ContributionForm>
            )}
          </SectionCard>
          <SectionCard title="My contributions" id="my-contribution-heading" bodyClassName="fund-card-body">
            <ContributionRecords fundId={fundId} />
          </SectionCard>
          {summary.canManage && summary.firstMonth && <TreasurerContributions fundId={fundId} />}
        </>
      )}
    </section>
  );
}

function ContributionRecords({ fundId, membershipId }: FundRef & { membershipId?: Id<"fundMemberships"> }) {
  const { results, status, loadMore } = usePaginatedQuery(api.fundContributions.list, { fundId, membershipId }, { initialNumItems: 12 });
  return (
    <>
      {status === "LoadingFirstPage" ? <p role="status">Loading obligations…</p> : !results.length ? <p>No scheduled obligations yet.</p> : (
        <ul className="fund-admin-list">
          {results.map((item) => <li key={item.id}>
            <strong>{monthLabel(item.month)}</strong>
            <p>{item.amountPence === 0 ? "No amount due" : item.paidPence >= item.amountPence ? `Paid ${pounds(item.paidPence)}`
              : item.paidPence > 0 ? `Part paid · ${pounds(item.amountPence - item.paidPence)} outstanding` : `Due ${pounds(item.amountPence)}`} · {formatConstitutionDate(item.dueAt)}</p>
            {item.revision > 0 && <p>Corrected from {pounds(item.originalPence)} originally scheduled.</p>}
          </li>)}
        </ul>
      )}
      {status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => loadMore(12)}>Older contributions</button>}
    </>
  );
}

function TreasurerContributions({ fundId }: FundRef) {
  const members = usePaginatedQuery(api.fundContributions.members, { fundId }, { initialNumItems: 16 });
  const [selected, setSelected] = useState<Id<"fundMemberships">>();
  const member = members.results.find((item) => item.id === selected);
  return (
    <SectionCard title="Manage member contributions" id="manage-contribution-heading" bodyClassName="fund-card-body">
      <label>Fund member
        <select className="form-input" value={selected ?? ""} onChange={(event) => {
          const id = event.target.value;
          setSelected(members.results.find((item) => item.id === id)?.id);
        }}>
          <option value="">Select a member</option>
          {members.results.map((item) => <option key={item.id} value={item.id}>{item.name}{item.status === "active" ? "" : ` (${item.status})`}</option>)}
        </select>
      </label>
      {members.status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => members.loadMore(16)}>More members</button>}
      {member && <MemberContributions key={member.id} fundId={fundId} membershipId={member.id} />}
    </SectionCard>
  );
}

function MemberContributions(args: MemberRef) {
  const changeSchedule = useMutation(api.fundContributions.changeSchedule);
  const changes = usePaginatedQuery(api.fundContributions.scheduleChanges, args, { initialNumItems: 8 });
  return (
    <>
      <h3>Scheduled obligations</h3>
      <ContributionRecords {...args} />
      <h3>Change future participation</h3>
      <ContributionForm title="Contribution schedule change" label="Save schedule change" success="Schedule change saved." submit={async (data) => {
        await changeSchedule({ ...args, month: textField(data, "month"), included: textField(data, "participation") === "include",
          approvalReference: textField(data, "reference") });
      }}>
        <label>Effective month<input className="form-input" type="month" name="month" required /></label>
        <label>Participation<select className="form-input" name="participation">
          <option value="include">Include from this month</option>
          <option value="exclude">Stop from this month</option>
        </select></label>
        <ReferenceInput />
      </ContributionForm>
      {changes.results.length > 0 && <ul className="fund-admin-list">
        {changes.results.map((item) => <li key={item.id}>
          <strong>{monthLabel(item.month)} · {item.included ? "Include" : "Stop"}</strong><p>{item.approvalReference}</p>
        </li>)}
      </ul>}
      {changes.status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => changes.loadMore(8)}>Older schedule changes</button>}
      <CorrectContribution {...args} />
      <CorrectionHistory {...args} />
    </>
  );
}

function CorrectContribution(args: MemberRef) {
  const [month, setMonth] = useState("");
  const saved = useQuery(api.fundContributions.obligation, /^\d{4}-\d{2}$/.test(month) ? { ...args, month } : "skip");
  return (
    <>
      <h3>Correct a scheduled month</h3>
      <label>Month to correct<input className="form-input" type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label>
      {month && saved === undefined && <p role="status">Checking obligation…</p>}
      {month && saved !== undefined && <CorrectionForm key={month} {...args} month={month} saved={saved} />}
    </>
  );
}

function CorrectionForm({ month, saved, ...args }: MemberRef & { month: string; saved: { amountPence: number; revision: number } | null }) {
  const correct = useMutation(api.fundContributions.correct);
  const [expected, setExpected] = useState(saved);
  const stale = saved?.revision !== expected?.revision;
  return (
    <ContributionForm title="Contribution correction" label="Save correction" success="Correction recorded." disabled={stale}
      submit={async (data) => {
        const amount = textField(data, "amount");
        const [whole, fraction = ""] = amount.split(".");
        const amountPence = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
        await correct({ ...args, month, expectedRevision: expected?.revision ?? null, amountPence, reason: textField(data, "reference") });
        setExpected({ amountPence, revision: (expected?.revision ?? 0) + 1 });
      }}>
      <p>{saved ? `Current scheduled amount ${pounds(saved.amountPence)}` : "No obligation recorded for this month."}</p>
      {stale && <button className="btn-secondary" type="button" onClick={() => setExpected(saved)}>Use latest scheduled amount</button>}
      <label>Corrected amount (£)<input className="form-input" name="amount" pattern="[0-9]+(\.[0-9]{1,2})?" inputMode="decimal" required /></label>
      <ReferenceInput label="Reason and approval reference" />
    </ContributionForm>
  );
}

function CorrectionHistory(args: MemberRef) {
  const changes = usePaginatedQuery(api.fundContributions.corrections, args, { initialNumItems: 8 });
  if (!changes.results.length) return null;
  return (
    <>
      <h3>Correction history</h3>
      <ul className="fund-admin-list">
        {changes.results.map((item) => <li key={item.id}>
          <strong>{monthLabel(item.month)} · {pounds(item.beforePence)} to {pounds(item.afterPence)}</strong>
          <p>{item.reason}</p><p>{item.reviewer} · {formatConstitutionDate(item.reviewedAt)}</p>
        </li>)}
      </ul>
      {changes.status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => changes.loadMore(8)}>Older corrections</button>}
    </>
  );
}

function textField(data: FormData, field: string) {
  const value = data.get(field);
  return typeof value === "string" ? value : "";
}

function ReferenceInput({ label = "Family approval reference" }: { label?: string }) {
  return <label>{label}<input className="form-input" name="reference" required minLength={3} maxLength={300} /></label>;
}

function ContributionForm({ title, label, success, children, submit, disabled }: {
  title: string; label: string; success: string; children: ReactNode; submit: (data: FormData) => Promise<void>; disabled?: boolean;
}) {
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");
  return (
    <SaveForm className="fund-form" saveTitle={title} saveLabel={label} saving={state === "saving"} inert={state === "saving"} onSubmit={(event) => {
      event.preventDefault();
      if (disabled || state === "saving") return;
      const form = event.currentTarget;
      setState("saving");
      setError("");
      void submit(new FormData(form)).then(() => {
        form.reset();
        setState("saved");
      }).catch((reason: unknown) => {
        setError(reason instanceof ConvexError && typeof reason.data === "string" ? reason.data : "Couldn’t save. Try again.");
        setState("idle");
      });
    }}>
      {children}
      <button type="submit" className="btn-primary" disabled={disabled || state === "saving"}>{state === "saving" ? "Saving…" : label}</button>
      {error && <p role="alert">{error}</p>}
      {state === "saved" && <p role="status">{success}</p>}
    </SaveForm>
  );
}
