import { PageHeader, SectionCard } from "./ui";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { amount, field, FundField, FundForm, pounds } from "./FundForm";

type FundRef = { fundId: Id<"funds"> };
type Receipt = FunctionReturnType<typeof api.fundLedger.receipts>["page"][number];
type Obligation = FunctionReturnType<typeof api.fundContributions.list>["page"][number];

function Allocations({ obligations }: { obligations: Obligation[] }) {
  const available = obligations.filter((item) => item.amountPence > item.paidPence);
  return available.length ? <fieldset className="fund-form">
    <legend>Allocate to monthly obligations</legend>
    {available.map((item) => <FundField key={item.id} name={item.id} label={`${item.month} · ${pounds(item.amountPence - item.paidPence)} outstanding`}
      type="decimal" optional />)}
  </fieldset> : <p>No outstanding obligations in this list.</p>;
}

function readAllocations(data: FormData, obligations: Obligation[]) {
  return obligations.flatMap((item) => field(data, item.id) ? [{ obligationId: item.id, amountPence: amount(data, item.id) }] : []);
}

export function FundLedger({ fundId, onHome }: FundRef & { onHome: () => void }) {
  const home = useQuery(api.fundDashboard.home, { fundId });
  const check = useMutation(api.fundLedger.checkBank);
  return <section className="page-stack fund-contributions" aria-labelledby="ledger-heading">
    <PageHeader id="ledger-heading" title="Fund ledger" description="Match the recorded balance to a bank statement and record deposits the bank has received."
      action={<button type="button" className="btn-secondary" onClick={onHome}>Back to fund home</button>} />
    {home === undefined ? <p role="status">Opening ledger…</p> : !home?.canManageLedger ? <p>Ledger unavailable.</p> : <>
      <SectionCard title={home.cashPence === null ? "Record opening balance" : "Check bank balance"} bodyClassName="fund-card-body">
        <p>Use the closing balance from your bank statement. A matching check keeps payout decisions based on reconciled cash.</p>
        {home.cashPence !== null && <p>Recorded cash {pounds(home.cashPence)}</p>}
        <p>{home.bankCheckNeeded ? "Bank check needed" : `Last matched ${home.lastMatchedDay}`}</p>
        <FundForm label="Record bank check" submit={(data) => check({ fundId, day: field(data, "day"), bankPence: amount(data), reason: field(data, "reference") })}>
          <FundField name="day" label="Statement closing date" type="date" />
          <FundField name="pounds" label="Bank closing balance (£)" type="decimal" />
          <FundField name="reference" label="Statement reference or resolution note" />
        </FundForm>
      </SectionCard>
      <BankChecks fundId={fundId} />
      {home.cashPence !== null && <>
        <ReceiveContribution fundId={fundId} />
        <Receipts fundId={fundId} />
        <Adjustments fundId={fundId} />
      </>}
    </>}
  </section>;
}

function BankChecks({ fundId }: FundRef) {
  const checks = usePaginatedQuery(api.fundLedger.checks, { fundId }, { initialNumItems: 8 });
  return <SectionCard title="Bank check history" bodyClassName="fund-card-body">
    {!checks.results.length && <p>No checks recorded.</p>}
    <ul className="fund-admin-list">
      {checks.results.map((item) => <li key={item.id}>
        <strong>{item.day} · {item.differencePence === 0 ? "Matched" : `Discrepancy ${pounds(item.differencePence)}`}</strong>
        <p>Bank {pounds(item.bankPence)} · Ledger {pounds(item.ledgerPence)}</p><p>{item.reviewer} · {item.reason}</p>
      </li>)}
    </ul>
    {checks.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => checks.loadMore(8)}>Older bank checks</button>}
  </SectionCard>;
}

function ReceiveContribution({ fundId, replacement }: FundRef & { replacement?: Receipt }) {
  const members = usePaginatedQuery(api.fundContributions.members, { fundId }, { initialNumItems: 24 });
  const [membershipId, select] = useState<Id<"fundMemberships">>();
  const fields = <>
    <label>Member<select className="form-input" value={membershipId ?? ""} onChange={(event) => {
      select(members.results.find((item) => item.id === event.target.value)?.id);
    }}>
      <option value="">Choose a member</option>{members.results.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {members.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => members.loadMore(24)}>More members</button>}
    {membershipId && <RecordReceipt key={membershipId} fundId={fundId} membershipId={membershipId} replacement={replacement} />}
  </>;
  return replacement ? <details><summary>Post a linked replacement</summary>
    <p>Choose the member for the original payment of {pounds(replacement.amountPence)}.</p>
    {fields}
  </details> : <SectionCard title="Record money received" bodyClassName="fund-card-body">
    <p>Choose the member who paid, enter the deposit, then allocate it to the months it covers.</p>{fields}
  </SectionCard>;
}

function RecordReceipt({ fundId, membershipId, replacement }: FundRef & { membershipId: Id<"fundMemberships">; replacement?: Receipt }) {
  const record = useMutation(api.fundLedger.recordReceipt);
  const replace = useMutation(api.fundLedger.replaceReceipt);
  const obligations = usePaginatedQuery(api.fundContributions.list, { fundId, membershipId }, { initialNumItems: 12 });
  return <>
    <FundForm label={replacement ? "Post replacement" : "Post receipt"} submit={(data) => {
      const allocations = readAllocations(data, obligations.results);
      return replacement ? replace({ fundId, membershipId, receiptId: replacement.id, allocations })
        : record({ fundId, membershipId, day: field(data, "day"), amountPence: amount(data), reference: field(data, "reference"), allocations });
    }}>
      {!replacement && <>
        <FundField name="day" label="Date received" type="date" />
        <FundField name="pounds" label="Amount received (£)" type="decimal" />
        <FundField name="reference" label="Unique bank reference" />
      </>}
      <Allocations obligations={obligations.results} />
    </FundForm>
    {obligations.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => obligations.loadMore(12)}>Older obligations</button>}
  </>;
}

function Receipts({ fundId }: FundRef) {
  const receipts = usePaginatedQuery(api.fundLedger.receipts, { fundId }, { initialNumItems: 10 });
  const [open, setOpen] = useState<Id<"fundReceipts"> | null>(null);
  return <SectionCard title="Contribution receipts" bodyClassName="fund-card-body">
    {!receipts.results.length && <p>No receipts posted.</p>}
    <ul className="fund-admin-list">{receipts.results.map((receipt) => <li key={receipt.id}>
      <strong>{receipt.name} · {pounds(receipt.amountPence)}</strong>
      <p>{receipt.day} · {receipt.reference}</p>
      <p>{receipt.replaced ? "Reversed and replaced" : receipt.reversed ? "Reversed" : `${pounds(receipt.unappliedPence)} unallocated`}</p>
      {receipt.reversed && !receipt.replaced && <ReceiveContribution fundId={fundId} replacement={receipt} />}
      {!receipt.reversed && <button type="button" className="btn-secondary" aria-expanded={open === receipt.id}
        onClick={() => setOpen(open === receipt.id ? null : receipt.id)}>Manage receipt</button>}
      {open === receipt.id && !receipt.reversed && <ReceiptActions fundId={fundId} receipt={receipt} />}
    </li>)}</ul>
    {receipts.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => receipts.loadMore(10)}>Older receipts</button>}
  </SectionCard>;
}

function ReceiptActions({ fundId, receipt }: FundRef & { receipt: Receipt }) {
  const obligations = usePaginatedQuery(api.fundContributions.list, { fundId, membershipId: receipt.membershipId }, { initialNumItems: 12 });
  const allocate = useMutation(api.fundLedger.allocate);
  const classify = useMutation(api.fundLedger.classifyRemainder);
  const reverse = useMutation(api.fundLedger.reverseReceipt);
  const ref = { fundId, receiptId: receipt.id, expectedUnappliedPence: receipt.unappliedPence };
  return <>
    {receipt.unappliedPence > 0 && <>
      <FundForm label="Save allocations" submit={(data) => allocate({ ...ref, allocations: readAllocations(data, obligations.results) })}>
        <Allocations obligations={obligations.results} />
      </FundForm>
      {obligations.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => obligations.loadMore(12)}>Older obligations</button>}
      <FundForm label="Classify remainder" submit={(data) => classify({ ...ref, reason: field(data, "reason") })}>
        <FundField name="reason" label="Reason for classifying the unallocated amount" />
      </FundForm>
    </>}
    <details><summary>Reverse receipt</summary>
      <FundForm label="Post reversal" submit={(data) => reverse({ fundId, receiptId: receipt.id, day: field(data, "day"), reason: field(data, "reason") })}>
        <FundField name="day" label="Reversal bank date" type="date" /><FundField name="reason" label="Reason for reversal" />
      </FundForm>
    </details>
  </>;
}

function Adjustments({ fundId }: FundRef) {
  const entries = usePaginatedQuery(api.fundLedger.entries, { fundId }, { initialNumItems: 12 });
  const adjust = useMutation(api.fundLedger.adjust);
  return <SectionCard title="Ledger history" bodyClassName="fund-card-body">
    <ul className="fund-admin-list">{entries.results.map((entry) => <li key={entry.id}>
      <strong>{entry.day} · {entry.kind} · {pounds(entry.cashPence)}</strong><p>{entry.reference}</p>
      {entry.reason && <p>{entry.reason}</p>}
      {entry.kind !== "receipt" && <details><summary>Post a linked adjustment</summary>
        <FundForm label="Post adjustment" submit={(data) => adjust({ fundId, entryId: entry.id, day: field(data, "day"),
          cashPence: amount(data), reason: field(data, "reason"), reference: field(data, "reference") })}>
          <FundField name="day" label="Adjustment date" type="date" />
          <FundField name="pounds" label="Signed adjustment (£)" type="decimal" />
          <FundField name="reference" label="Unique adjustment reference" />
          <FundField name="reason" label="Reason for adjustment" />
        </FundForm>
      </details>}
    </li>)}</ul>
    {entries.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => entries.loadMore(12)}>Older entries</button>}
  </SectionCard>;
}
