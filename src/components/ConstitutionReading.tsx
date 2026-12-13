import { lazy, Suspense } from "react";
import { constitutionRuleReference, type ConstitutionRules } from "../../convex/constitutionRules";
import { Card } from "./ui";

const FundRulesMarkdown = lazy(() => import("./FundRulesMarkdown"));

export function ConstitutionMarkdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<p role="status">Formatting fund rules…</p>}>
      <FundRulesMarkdown text={text} />
    </Suspense>
  );
}

function RuleFacts({ title, rows }: { title: string; rows: { label: string; value: string }[] }) {
  return (
    <section className="constitution-reference-group">
      <h4>{title}</h4>
      <dl>{rows.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    </section>
  );
}

export function ConstitutionRuleReference({ rules }: { rules: ConstitutionRules }) {
  const reference = constitutionRuleReference(rules);
  return (
    <Card className="constitution-section constitution-reference">
      <h3>Rules used by the app</h3>
      <div className="constitution-reference-grid">
        <RuleFacts title="Contributions and savings" rows={reference.savings} />
        <RuleFacts title="How much the fund can pay" rows={reference.support} />
        <section className="constitution-reference-group">
          <h4>How the family votes</h4>
          <dl>{reference.voting.map(({ amount, approval }) => <div key={amount}><dt>{amount}</dt><dd>{approval}</dd></div>)}</dl>
          <p>{reference.votingTime}</p>
        </section>
        <RuleFacts title="Checks and exceptions" rows={reference.safeguards} />
      </div>
      <section className="constitution-reference-tiers">
        <h4>Spending tiers</h4>
        <p>The app uses the highest tier reached by the cash available before a payout. The cash to keep still applies to one-off exceptions.</p>
        <div className="constitution-table" tabIndex={0} role="region" aria-label="Spending tiers">
          <table>
            <thead><tr>{reference.tierHeaders.map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
            <tbody>{reference.tiers.map(([startsAt, cap, reserve]) => (
              <tr key={startsAt}><th scope="row">{startsAt}</th><td>{cap}</td><td>{reserve}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>
    </Card>
  );
}
