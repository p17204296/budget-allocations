import { PageHeader, SectionCard } from "./ui";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { calendarOffset, londonMonth } from "../../convex/lib/londonCalendar";
import { SaveForm } from "./SaveForm";

type FundRef = { fundId: Id<"funds"> };
type MemberRef = FundRef & { membershipId: Id<"fundMemberships"> };

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const monthFormat = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const pounds = (pence: number) => gbp.format(pence / 100);
const monthLabel = (month: string) => monthFormat.format(new Date(`${month}-01T12:00:00Z`));

export function FundContributions({ fundId, onLedger }: FundRef & { onLedger: () => void }) {
  const summary = useQuery(api.fundContributions.summary, { fundId });
  const start = useMutation(api.fundContributions.start);
  return (
    <section className="page-stack fund-contributions" aria-labelledby="fund-contributions-title">
      <PageHeader id="fund-contributions-title" title="Contributions"
        description={summary?.canViewRoster ? "See who has paid in, who still has money due, and your own payments."
          : "See what you owe and what you’ve paid into the fund."}
        action={summary?.canManage && <button type="button" className="btn-primary" onClick={onLedger}>Open fund ledger</button>} />
      {!summary ? <p role="status">Opening contributions…</p> : (
        <>
          {summary.canManage && summary.firstMonth && <MonthlyContributionRoster fundId={fundId} firstMonth={summary.firstMonth} />}
          <MyContributions fundId={fundId} />
          {!summary.canManage && summary.canViewRoster && summary.firstMonth && <MonthlyContributionRoster fundId={fundId} firstMonth={summary.firstMonth} />}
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
          {summary.canManage && summary.firstMonth && <TreasurerContributions fundId={fundId} />}
        </>
      )}
    </section>
  );
}

function MyContributions({ fundId }: FundRef) {
  const [onlyUnpaid, setOnlyUnpaid] = useState(false);
  const unpaid = usePaginatedQuery(api.fundDashboard.outstanding, onlyUnpaid ? { fundId } : "skip", { initialNumItems: 12 });
  useEffect(() => {
    if (onlyUnpaid && !unpaid.results.length && unpaid.status === "CanLoadMore") unpaid.loadMore(12);
  }, [onlyUnpaid, unpaid]);
  return <SectionCard title="My contributions" id="my-contribution-heading" bodyClassName="fund-card-body">
    <div className="fund-filter-row" role="group" aria-label="My contributions filter">
      <button type="button" aria-pressed={!onlyUnpaid} onClick={() => setOnlyUnpaid(false)}>All months</button>
      <button type="button" aria-pressed={onlyUnpaid} onClick={() => setOnlyUnpaid(true)}>Still to pay</button>
    </div>
    {onlyUnpaid ? <>
      {unpaid.results.length > 0 ? <dl className="fund-rule-lines">
        {unpaid.results.map(({ month, pence }) => <div key={month}><dt>{monthLabel(month)}</dt><dd>{pounds(pence)} left to pay</dd></div>)}
      </dl> : unpaid.status === "Exhausted" ? <p>You’re caught up with your contributions.</p> : <p role="status">Looking for unpaid months…</p>}
      {unpaid.results.length > 0 && unpaid.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => unpaid.loadMore(12)}>Show older months</button>}
    </> : <ContributionRecords fundId={fundId} />}
  </SectionCard>;
}

function MonthlyContributionRoster({ fundId, firstMonth }: FundRef & { firstMonth: string }) {
  const [month, setMonth] = useState(() => {
    const current = londonMonth(Date.now());
    return current < firstMonth ? firstMonth : current;
  });
  const [payment, setPayment] = useState<"all" | "outstanding" | "paid">("all");
  const validMonth = /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) && month >= firstMonth;
  const { results, status, loadMore } = usePaginatedQuery(api.fundContributions.monthRoster,
    validMonth ? { fundId, month, payment } : "skip", { initialNumItems: 16 });
  useEffect(() => {
    if (!results.length && status === "CanLoadMore") loadMore(16);
  }, [results.length, status, loadMore]);
  function stepMonth(offset: number) {
    if (validMonth) setMonth(calendarOffset(`${month}-01`, offset).slice(0, 7));
  }
  return <SectionCard title="Who has paid this month?" bodyClassName="fund-card-body">
    <div className="fund-contribution-controls">
      <div className="fund-month-controls">
        <label>Contribution month<input className="form-input" type="month" min={firstMonth} value={month}
          onInput={(event) => setMonth(event.currentTarget.value)} /></label>
        <button className="btn-secondary" type="button" disabled={!validMonth || month <= firstMonth} onClick={() => stepMonth(-1)}>Previous month</button>
        <button className="btn-secondary" type="button" disabled={!validMonth || month >= "9999-12"}
          onClick={() => stepMonth(1)}>Next month</button>
      </div>
      <div className="fund-filter-row" role="group" aria-label="Payment status">
        {([["all", "All"], ["outstanding", "Outstanding"], ["paid", "Paid"]] as const).map(([value, label]) =>
          <button key={value} type="button" aria-pressed={payment === value} onClick={() => setPayment(value)}>{label}</button>)}
      </div>
    </div>
    <p>Payments appear here once a treasurer records the money against that month.</p>
    {!validMonth ? <p>Choose a month to see its contributions.</p> : results.length ? (
      <div className="fund-payment-table">
        <table>
          <caption className="sr-only">Member contributions for {monthLabel(month)}</caption>
          <thead><tr><th scope="col">Member</th><th scope="col">Paid</th><th scope="col">Outstanding</th></tr></thead>
          <tbody>{results.map(({ id, name, duePence, paidPence }) => {
            const remaining = Math.max(0, duePence - paidPence);
            const label = duePence === 0 ? "Nothing due" : remaining === 0 ? "Paid" : paidPence ? "Part paid" : "Unpaid";
            return <tr key={id}>
              <th scope="row"><span>{name}</span><span className="fund-status-pill" data-status={remaining ? "needsInformation" : "paid"}>{label}</span></th>
              <td>{pounds(paidPence)}</td><td>{pounds(remaining)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    ) : status === "Exhausted" ? <p>No {payment === "all" ? "scheduled" : payment} contributions for {monthLabel(month)}.</p>
      : <p role="status">Looking for payments…</p>}
    {results.length > 0 && status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => loadMore(16)}>More members</button>}
  </SectionCard>;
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
