import { lazy, Suspense } from "react";
import type { ConstitutionRules } from "../../convex/constitutionRules";
import { pounds } from "./FundForm";
import { Card } from "./ui";

const FundRulesMarkdown = lazy(() => import("./FundRulesMarkdown"));

export function ConstitutionMarkdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<p role="status">Formatting fund rules…</p>}>
      <FundRulesMarkdown text={text} />
    </Suspense>
  );
}

export function ConstitutionRulesAtAGlance({ rules }: {
  rules: Pick<ConstitutionRules, "monthlyContributionPence" | "waitingMonths" | "costSharePercent" | "allowLoans">;
}) {
  return (
    <Card className="constitution-section">
      <h3>Rules at a glance</h3>
      <dl className="fund-rule-lines">
        <div><dt>Monthly contribution</dt><dd>{pounds(rules.monthlyContributionPence)}</dd></div>
        <div><dt>Initial saving period</dt><dd>{rules.waitingMonths} months</dd></div>
        <div><dt>Most the fund can cover of a cost</dt><dd>{rules.costSharePercent}%</dd></div>
      </dl>
      <p>{rules.allowLoans ? "Members can vote to offer a gift, an interest-free loan, or a mix of both." : "Members can vote to offer a gift that the recipient keeps."}</p>
    </Card>
  );
}
