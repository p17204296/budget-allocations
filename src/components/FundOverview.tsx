import { useEffect, useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { londonDay } from "../../convex/lib/londonCalendar";
import { dashboardGreeting, type DashboardAccount } from "./DashboardIdentity";
import { FundRoleLabels } from "./FundRoles";
import { claimStatusLabels } from "./FundDecisions";
import { ClaimRequester } from "./FundClaims";
import { FundSupportBreakdown } from "./FundSupportBreakdown";
import { Card, EmptyState, Icon, PageHeader, SectionCard } from "./ui";
import { amount, field, FundField, FundForm, pounds } from "./FundForm";

type FundRef = { fundId: Id<"funds"> };
const contributionMonth = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
type Report = NonNullable<FunctionReturnType<typeof api.fundReports.read>>;

export function FundOverview({ fundId, name, account, onClaim, onPage, onRoles, onSetup }: FundRef & {
  account?: DashboardAccount;
  onRoles: () => void;
  onSetup?: () => void;
  name: string; onClaim: (id: Id<"fundClaims">) => void;
  onPage: (page: "claims" | "review" | "contributions" | "reports" | "ledger" | "audit" | "loans" | "documents") => void;
}) {
  const [refreshKey, setRefreshKey] = useState(0);
  const home = useQuery(api.fundDashboard.home, { fundId, refreshKey });
  const arrears = usePaginatedQuery(api.fundDashboard.outstanding, { fundId }, { initialNumItems: 24 });
  const pendingVotes = usePaginatedQuery(api.fundDashboard.pendingVotes, { fundId, refreshKey }, { initialNumItems: 8 });
  const outstanding = arrears.results.slice(0, 3);
  const vote = pendingVotes.results[0];
  const checkingAttention = (!outstanding.length && arrears.status !== "Exhausted") || (!vote && pendingVotes.status !== "Exhausted");
  const viewer = home?.viewer;
  const contributions = useQuery(api.fundContributions.summary, { fundId });
  const loanRules = useQuery(api.fundConstitution.rulesForDecisions, { fundId });
  const ownedLoans = usePaginatedQuery(api.fundLoans.list, { fundId }, { initialNumItems: 1 });
  useEffect(() => {
    const timer = window.setInterval(() => setRefreshKey((key) => key + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (arrears.results.length < 3 && arrears.status === "CanLoadMore") arrears.loadMore(24);
  }, [arrears]);
  useEffect(() => {
    if (!vote && pendingVotes.status === "CanLoadMore") pendingVotes.loadMore(8);
  }, [pendingVotes, vote]);
  return <section className="page-stack" aria-labelledby="fund-home-title">
    <PageHeader id="fund-home-title" title={name} description={<>
      <p className="dashboard-greeting">{dashboardGreeting(account)}</p>
      {viewer && <FundRoleLabels roles={viewer.roles} />}
      <button type="button" className="fund-role-guide" title="Learn what each fund role can do and see who holds it" onClick={onRoles}>
        <Icon name="people" />Roles and members
      </button>
    </>} />
    {onSetup && loanRules === null && <SectionCard title="Set up your fund" bodyClassName="fund-card-body">
      <p>Publish the fund rules so your family can read and agree to them when they join.</p>
      <button type="button" className="btn-primary" onClick={onSetup}>Manage fund rules</button>
    </SectionCard>}
    {home === undefined ? <div className="planner-skeleton" role="status" aria-label="Opening fund balances"><div /><div /></div> : home && (<>
      <SectionCard title="Your next steps" className="fund-home-next" bodyClassName="fund-card-body">
        <div className="fund-home-actions">
          {home.needsAgreement && <button type="button" className="btn-primary" onClick={() => onPage("review")}>Review and agree to the rules</button>}
          {vote && !home.needsAgreement && <button type="button" className="btn-primary" onClick={() => onClaim(vote)}>Review a claim to vote on</button>}
          <button type="button" className={vote || home.needsAgreement ? "btn-secondary" : "btn-primary"} onClick={() => onPage("claims")}>
            {home.canManageLedger ? "Review claims" : "Request help or view claims"}
          </button>
        </div>
        <div className="fund-home-due">
          {home.next && !outstanding.length ? <p>Your next contribution is <strong>{pounds(home.next.pence)}</strong> on {formatConstitutionDate(home.next.at)}.</p>
            : !outstanding.length && !vote && !home.needsAgreement && <p>{checkingAttention ? "Checking for updates…" : "You’re up to date."}</p>}
        </div>
      </SectionCard>
      {outstanding.length > 0 && <SectionCard title="Contributions you still owe" className="fund-home-arrears" bodyClassName="fund-card-body">
        <dl className="fund-rule-lines">
          {outstanding.map(({ month, pence }) => <div key={month}>
            <dt>{contributionMonth.format(new Date(`${month}-01T12:00:00Z`))}</dt><dd>{pounds(pence)} left to pay</dd>
          </div>)}
        </dl>
        <button type="button" className="btn-secondary" onClick={() => onPage("contributions")}>See all my contributions</button>
      </SectionCard>}
      <div className="fund-home-grid">
        <div className="budget-groups">
          <section className="fund-balance-overview" aria-labelledby="fund-balances-heading">
            <div className="fund-balance-heading">
              <h2 id="fund-balances-heading">Money in the fund</h2>
              <Icon name="wallet" />
            </div>
            <p className="fund-balance-label">Available to help members</p>
            <p className="fund-balance-value">{home.cashAboveReservePence == null ? "—" : pounds(home.cashAboveReservePence)}</p>
            <p>{home.bankCheckNeeded ? "A treasurer needs to check the bank balance before the fund can send more money."
              : "This is what’s left after keeping money in the pot and setting money aside for approved claims. Each claim still has its own limit."}</p>
            <dl className="fund-balance-figures">
              <div><dt>Recorded bank balance</dt><dd>{home.cashPence === null ? "—" : pounds(home.cashPence)}</dd></div>
              <div><dt>Promised to approved claims</dt><dd>{pounds(home.reservedPence)}</dd></div>
              <div><dt>Amount to keep in the pot</dt><dd>{home.protectedReservePence == null ? "—" : pounds(home.protectedReservePence)}</dd></div>
            </dl>
            <details>
              <summary>Savings goal and bank checks</summary>
              <dl className="fund-balance-extra">
                <div><dt>Expected balance if scheduled payments are made</dt><dd>{home.forecastPence === null ? "Awaiting opening balance" : pounds(home.forecastPence)}</dd></div>
                <div><dt>Last matched bank check</dt><dd>{home.lastMatchedDay ?? "No matched check yet"}</dd></div>
              </dl>
              {home.cashPence !== null && <div className="allocation-meter">
                <div className="meter-track" role="progressbar" aria-label="Progress toward savings goal"
                  aria-valuenow={Math.min(home.goalPence, Math.max(0, home.cashPence))} aria-valuemax={home.goalPence}>
                  <span className="meter-saving" style={{ width: `${Math.min(100, Math.max(0, home.cashPence) / home.goalPence * 100)}%` }} />
                </div>
                <div className="meter-label"><span>{pounds(home.cashPence)} saved</span><span>{pounds(home.goalPence)} goal</span></div>
              </div>}
            </details>
          </section>
          <SectionCard title="Contributions this month" bodyClassName="fund-card-body">
            <dl className="fund-rule-lines">
              <div><dt>Due this month</dt><dd>{pounds(home.monthDuePence)}</dd></div>
              <div><dt>Money received this month</dt><dd>{pounds(home.monthReceivedPence)}</dd></div>
            </dl>
            <button type="button" className="btn-secondary" onClick={() => onPage("contributions")}>
              {contributions?.canViewRoster ? "See who has paid" : "See my contributions"}
            </button>
          </SectionCard>
        </div>
        <div className="budget-groups">
          <SectionCard title="Recent claim activity" bodyClassName="fund-card-body">
            {!home.latest.length && <p>Member proposals and closed claims will appear here.</p>}
            {home.latest.length > 0 && <ul className="manager-list">{home.latest.map((item) => <li className="money-row" key={item.id}>
              <div className="money-row-main">
                <span className="item-mark savings" />
                <div className="min-w-0"><h3>{item.summary}</h3><ClaimRequester {...item} /><p>{claimStatusLabels[item.status]}
                  {item.paidPence !== undefined ? ` · ${pounds(item.paidPence)} on ${item.day}` : ""}</p></div>
              </div>
              <button type="button" className="btn-secondary" onClick={() => onClaim(item.id)}>Open claim</button>
            </li>)}</ul>}
          </SectionCard>
          <SectionCard title="Take care of the fund" bodyClassName="fund-card-body">
            <div className="fund-home-actions">
              <button type="button" className="btn-secondary" onClick={() => onPage("documents")}>Fund rules and documents</button>
              {(loanRules?.allowLoans || ownedLoans.results.length > 0) && <button type="button" className="btn-secondary" onClick={() => onPage("loans")}>Loans and repayments</button>}
              <button type="button" className="btn-secondary" onClick={() => onPage("reports")}>Monthly reports</button>
              {home.canManageLedger && <>
                <button type="button" className="btn-secondary" onClick={() => onPage("ledger")}>Record money in or check the bank balance</button>
                <button type="button" className="btn-secondary" onClick={() => onPage("audit")}>Fund activity log</button>
              </>}
            </div>
          </SectionCard>
        </div>
      </div>
    </>)}
  </section>;
}

export function FundReports({ fundId, month, onHome, onOpen }: FundRef & { month?: string; onHome: () => void; onOpen: (month: string) => void }) {
  const archive = usePaginatedQuery(api.fundReports.list, month ? "skip" : { fundId }, { initialNumItems: 12 });
  const report = useQuery(api.fundReports.read, month ? { fundId, month } : "skip");
  const viewer = useQuery(api.fundDashboard.home, { fundId });
  return <section className="page-stack fund-contributions" aria-labelledby="reports-heading">
    <PageHeader id="reports-heading" title="Monthly reports" action={<button type="button" className="btn-secondary" onClick={onHome}>Back to fund home</button>} />
    {month ? report === undefined ? <p role="status">Opening report…</p> : report ?
      <><MonthlyReport report={report} />{viewer?.canManageLedger && <ReportDeliveries fundId={fundId} reportId={report.id} />}</>
      : <p>Report unavailable.</p>
      : <>
        {archive.status === "LoadingFirstPage" ? <p role="status">Loading reports…</p> : !archive.results.length &&
          <EmptyState title="No reports yet" description="Monthly reports appear here after the fund closes the month." />}
        <ul className="fund-admin-list">{archive.results.map((item) => <li key={item.id}>
          <button type="button" className="btn-secondary" onClick={() => onOpen(item.month)}>{item.month} report</button>
        </li>)}</ul>
        {archive.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => archive.loadMore(12)}>Earlier reports</button>}
      </>}
  </section>;
}

function MonthlyReport({ report }: { report: Report }) {
  return <SectionCard title={report.month} bodyClassName="fund-card-body">
    <dl className="fund-facts">
      <div><dt>Scheduled contributions</dt><dd>{pounds(report.duePence)}</dd></div>
      <div><dt>Contributions received</dt><dd>{pounds(report.receivedPence)}</dd></div>
      <div><dt>Payouts</dt><dd>{pounds(report.payoutPence)}</dd></div>
      <div><dt>Closing recorded cash</dt><dd>{pounds(report.closingPence)}</dd></div>
      <div><dt>Set aside at close</dt><dd>{pounds(report.reservedPence)}</dd></div>
      <div><dt>Last bank check date</dt><dd>{report.bankCheckDay ?? "No check recorded"}</dd></div>
    </dl>
  </SectionCard>;
}

function ReportDeliveries(args: FundRef & { reportId: Id<"fundMonthlyReports"> }) {
  const deliveries = usePaginatedQuery(api.fundReports.deliveries, args, { initialNumItems: 12 });
  const retry = useMutation(api.fundReports.retry);
  return <SectionCard title="Report email delivery" bodyClassName="fund-card-body">
    {!deliveries.results.length && <p>No delivery records.</p>}
    <ul className="fund-admin-list">{deliveries.results.map((job) => <li key={job.id}>
      <strong>{job.name}</strong><p>{titleCase(job.status)} · {job.attempts} send attempts</p>
      {job.canRetry && <FundForm label="Retry report email" submit={() => retry({ fundId: args.fundId, id: job.id })} />}
    </li>)}</ul>
    {deliveries.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => deliveries.loadMore(12)}>More deliveries</button>}
  </SectionCard>;
}

function titleCase(value: string) {
  const spaced = value.replace(/([A-Z])/g, " $1").toLowerCase();
  return spaced.slice(0, 1).toUpperCase() + spaced.slice(1);
}

export function FundAudit({ fundId, onHome }: FundRef & { onHome: () => void }) {
  const events = usePaginatedQuery(api.fundDashboard.audit, { fundId }, { initialNumItems: 20 });
  return <section className="page-stack fund-contributions" aria-labelledby="audit-heading">
    <PageHeader id="audit-heading" title="Audit history" action={<button type="button" className="btn-secondary" onClick={onHome}>Back to fund home</button>} />
    {!events.results.length && <p>{events.status === "LoadingFirstPage" ? "Opening audit history…" : "No audit records available."}</p>}
    {events.results.length > 0 && <Card><ul className="surface-body fund-admin-list">{events.results.map((item) => <li key={item.id}>
      <strong>{titleCase(item.action)}</strong><p>{item.actor} · {formatConstitutionDate(item.at)}</p>
      <p>Record {item.resource}</p>{item.note && <p>{item.note}</p>}
    </li>)}</ul></Card>}
    {events.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => events.loadMore(20)}>Older events</button>}
  </section>;
}

export function FundLoans({ fundId, onHome }: FundRef & { onHome: () => void }) {
  const [day, setDay] = useState(() => londonDay(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setDay(londonDay(Date.now())), 60_000);
    return () => clearInterval(timer);
  }, []);
  const loans = usePaginatedQuery(api.fundLoans.list, { fundId, refreshDay: day }, { initialNumItems: 12 });
  return <section className="page-stack fund-contributions" aria-labelledby="loans-heading">
    <PageHeader id="loans-heading" title="Loans and repayments"
      description="A gift is money a member keeps. An interest-free loan is money they pay back. This page tracks the money to pay back." action={<button type="button" className="btn-secondary" onClick={onHome}>Back to fund home</button>} />
    {!loans.results.length && <p>{loans.status === "LoadingFirstPage" ? "Loading loans…" : "There are no loans to show. You’ll find gifts in the original claims."}</p>}
    {loans.results.map((loan) => <Loan key={loan.id} fundId={fundId} loan={loan} />)}
    {loans.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => loans.loadMore(12)}>More loans</button>}
  </section>;
}

type LoanItem = FunctionReturnType<typeof api.fundLoans.list>["page"][number];
function Loan({ fundId, loan }: FundRef & { loan: LoanItem }) {
  const history = usePaginatedQuery(api.fundLoans.history, { fundId, loanId: loan.id }, { initialNumItems: 8 });
  const record = useMutation(api.fundLoans.record);
  return <SectionCard title={loan.borrower} bodyClassName="fund-card-body">
    <p className="fund-loan-remaining"><strong>{pounds(loan.outstandingPence)}</strong> left to pay back</p>
    <FundSupportBreakdown totalPence={loan.supportPence} loanPence={loan.principalPence} />
    <p>{loan.terms}</p>
    {loan.installments.length > 0 && <details><summary>Repayment schedule</summary>
      <ul className="fund-admin-list">{loan.installments.map((item) => <li key={item.day}>
        <strong>{item.day} · {item.status}</strong><p>{pounds(item.amountPence)} scheduled · {pounds(item.remainingPence)} remaining</p>
      </li>)}</ul>
    </details>}
    {loan.canRecord && loan.outstandingPence > 0 && <FundForm label="Record a repayment or an agreed reduction" submit={(data) => record({ fundId, loanId: loan.id,
      day: field(data, "day"), amountPence: amount(data), kind: field(data, "kind") === "writeOff" ? "writeOff" : "repayment",
      reference: field(data, "reference"), expectedPence: loan.outstandingPence })}>
      <label>What happened?<select className="form-input" name="kind"><option value="repayment">Bank repayment</option><option value="writeOff">Family agreed to reduce the debt</option></select></label>
      <FundField name="day" label="Date" type="date" /><FundField name="pounds" label="Amount (£)" type="decimal" />
      <FundField name="reference" label="Bank reference or family approval" />
    </FundForm>}
    <ul className="fund-admin-list">{history.results.map((item) => <li key={item.id}>
      <strong>{item.day} · {item.kind === "repayment" ? "Repaid" : "Debt reduced by"} {pounds(item.amountPence)}</strong><p>{item.reason}</p>
    </li>)}</ul>
    {history.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => history.loadMore(8)}>Earlier activity</button>}
  </SectionCard>;
}
