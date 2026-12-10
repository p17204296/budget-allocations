import type { Infer } from "convex/values";
import type { decisionLimits } from "../../convex/fundDecisionValidators";
import { voteRequirement } from "../../convex/constitutionRules";
import { pounds } from "./FundForm";
import { Icon } from "./ui";

type Limits = Infer<typeof decisionLimits>;

export function FundImpact({ available, amount, reserve, recorded, snapshot = false }: {
  available: number; amount: number; reserve: number; recorded?: number; snapshot?: boolean;
}) {
  return <div className="fund-impact">
    <h3>{snapshot ? "What the fund would have left at the start of voting" : "What the fund would have left"}</h3>
    <dl>
      <div><dt>Money before this payment</dt><dd>{pounds(available)}</dd></div>
      <div><dt>Amount going to this claim</dt><dd>{pounds(amount)}</dd></div>
      <div><dt>Money left after this payment</dt><dd>{pounds(available - amount)}</dd></div>
    </dl>
    {recorded !== undefined && <p>Recorded cash would move from {pounds(recorded)} to {pounds(recorded - amount)}.</p>}
    <p>These figures already exclude money promised to other claims. At least {pounds(reserve)} must stay in the fund for future needs.</p>
  </div>;
}

export function FundClaimGuidance({ limits, requested, draft = false, onUseMaximum }: {
  limits: Limits; requested?: number; draft?: boolean; onUseMaximum?: () => void;
}) {
  const exceptionMaximum = limits.exceptionMaximum ?? 0;
  const blocked = limits.reasons.length > 0 && exceptionMaximum === 0;
  const above = requested !== undefined && requested > limits.maximum;
  const requirement = limits.exception ? "unanimous" : requested && !above && limits.votingThresholds
    ? voteRequirement(requested, false, limits.votingThresholds) : null;
  const heading = blocked ? "The current rules put this claim on hold"
    : above ? "Request exceeds the current limit"
    : requirement === "unanimous" ? "Within limits · unanimous vote required"
    : requested ? "Request fits the current limits" : "Your current request limit";
  const tone = blocked || above ? "warning" : requirement === "unanimous" ? "exception" : "ready";
  return <div className="fund-rule-check" data-tone={tone}>
    <div className="fund-rule-result">
      <Icon name={tone === "ready" ? "check" : "shield"} />
      <div>
        <p>Fund rules · Version {limits.version}</p>
        <h3>{heading}</h3>
      </div>
    </div>
    <dl className="fund-rule-totals">
      <div><dt>Usual limit for this claim</dt><dd>{pounds(limits.maximum)}</dd></div>
      <div><dt>{draft ? "Your request" : "Member requested"}</dt><dd>{requested ? pounds(requested) : "Enter an amount"}</dd></div>
    </dl>
    {blocked && <ul className="fund-rule-reasons">{limits.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
    {!blocked && above && <p>{pounds(requested - limits.maximum)} above the limit. {draft ? "You can lower your request." : "You can propose a smaller payout."}</p>}
    {above && exceptionMaximum > limits.maximum && <p>The family can consider a one-off exception up to {pounds(exceptionMaximum)} if every eligible voter agrees.</p>}
    {onUseMaximum && limits.maximum > 0 && (!requested || above) &&
      <button className="btn-secondary" type="button" onClick={onUseMaximum}>Use {pounds(limits.maximum)}</button>}
    {!blocked && requirement && <p>{requirement === "unanimous" ? "Every eligible voter must vote yes."
      : requirement === "majority" ? "More than half of eligible voters must vote yes."
      : `At least ${limits.votingThresholds?.supermajorityPercent}% of eligible voters must vote yes.`}</p>}
    {requested !== undefined && limits.cashBeforeCommitments !== undefined &&
      <FundImpact available={limits.cashBeforeCommitments - (limits.otherCommitments ?? 0)} amount={requested}
        reserve={limits.minimumReserve} recorded={limits.cashBeforeCommitments} />}
    <details className="fund-rule-breakdown">
      <summary>How the fund rules set the limit</summary>
      <dl className="fund-rule-lines">
        <div><dt>Share of the expense{limits.expenseSharePercent === undefined ? "" : ` (${limits.expenseSharePercent}%)`}</dt><dd>{pounds(limits.costShare)}</dd></div>
        <div><dt>Remaining allowance for this event</dt><dd>{pounds(limits.eventRemaining)}</dd></div>
        <div><dt>{draft ? "Your remaining allowance" : "Member’s remaining allowance"}</dt><dd>{pounds(limits.memberRemaining)}</dd></div>
        <div><dt>Cash available after keeping money in the pot</dt><dd>{pounds(limits.cashAboveReserve)}</dd></div>
      </dl>
      <p>The smallest of these amounts sets the limit. Bank checks and other claims can change the figures before a vote.</p>
    </details>
  </div>;
}
