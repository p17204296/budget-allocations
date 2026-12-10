import { pounds } from "./FundForm";

export function FundSupportBreakdown({ totalPence, loanPence = 0 }: { totalPence: number; loanPence?: number }) {
  const giftPence = totalPence - loanPence;
  const label = loanPence === 0 ? "Full gift" : giftPence === 0 ? "Interest-free loan" : "Part gift, part interest-free loan";
  return <div className="fund-support-breakdown">
    <strong>{label}</strong>
    <dl className="fund-rule-lines">
      <div><dt>Money the recipient keeps</dt><dd>{pounds(giftPence)}</dd></div>
      <div><dt>Money the recipient pays back</dt><dd>{pounds(loanPence)}</dd></div>
    </dl>
  </div>;
}
