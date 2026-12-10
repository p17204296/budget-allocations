import type { ClaimProgress, ClaimStatus } from "../../convex/claimValidators";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { FundClaimNextStep } from "./FundClaimNextStep";
import { Icon, SectionCard } from "./ui";

const progressId = "claim-progress";
const meetingActionLabels = {
  opened: "opened the claim", submitted: "submitted the claim", decision: "recorded the family’s approval",
  preparation: "prepared the payment", approval: "recorded the payment approval", transfer: "recorded the bank transfer", paid: "confirmed the payment",
} satisfies Record<NonNullable<ClaimProgress["meetingActivity"]>[number]["action"], string>;

export function focusClaimProgress() {
  const progress = document.getElementById(progressId);
  progress?.focus({ preventScroll: true });
  progress?.scrollIntoView({ block: "start" });
}

const stages = ["draft", "review", "vote", "payment", "paid"] as const;
type Stage = typeof stages[number];
type Step = { stage: Stage | "closed"; label: string; date?: number; dateLabel?: string; note?: string };

const currentStage = {
  draft: "draft", submitted: "review", needsInformation: "review", voting: "vote",
  approved: "payment", paymentHold: "payment", paid: "paid", withdrawn: "closed", declined: "closed",
} satisfies Record<ClaimStatus, Step["stage"]>;

const paymentSteps = {
  reserved: "A treasurer needs to prepare the bank transfer.",
  prepared: "A second treasurer needs to approve the bank transfer.",
  authorised: "The treasurer who prepared the payment can send it from the bank.",
  sent: "The money was sent. A second treasurer needs to check the bank evidence.",
  uncertain: "A treasurer needs to check whether the money left the bank.",
  paid: "The treasurers confirmed the bank payment.",
  released: "The claim has gone back for review.",
} satisfies Record<NonNullable<ClaimProgress["paymentState"]>, string>;

function paymentLabel(status: ClaimStatus, progress: ClaimProgress) {
  if (paymentOnHold(status, progress)) return "Payment on hold";
  if (status !== "approved") return "Bank payment";
  switch (progress.nextStep?.kind) {
    case "preparePayment": return "Payment approved";
    case "approveTransfer": return "Transfer needs approval";
    case "recordTransfer": return "Ready to send from the bank";
    case "confirmPayment": return "Transfer recorded";
    default: return "Bank payment";
  }
}

function paymentOnHold(status: ClaimStatus, progress: ClaimProgress) {
  const action = progress.nextStep?.kind;
  return status === "paymentHold" || progress.paymentState === "uncertain" || action === "checkBank" || action === "recoverTransfer" || action === "confirmPaymentOnHold";
}

function stepsFor(status: ClaimStatus, progress: ClaimProgress, owner: boolean, helpRequested: boolean): Step[] {
  const { submittedAt, sharedAt, withdrawnAt, voteOnHold, votePassed, paymentState, paymentReservedAt, paidDay } = progress;
  const reviewing = status === "submitted" || status === "needsInformation";
  const passed = !reviewing && (votePassed || status === "paid" || status === "approved" || status === "paymentHold");
  const steps: Record<Stage, Step> = {
    draft: {
      stage: "draft", label: helpRequested ? "Draft · help requested" : "Draft",
      note: owner ? "Check what the fund could cover, attach your evidence, then submit your claim." : "The member is preparing the claim and has asked for help.",
    },
    review: {
      stage: "review", label: status === "needsInformation" ? "More information needed" : "Treasurer review", date: submittedAt, dateLabel: "Submitted",
      note: status === "needsInformation"
        ? owner ? "Update your claim and reply to the treasurer’s message." : "The member needs to reply before the review can continue."
        : sharedAt ? "The claim is back with the treasurers for another review." : "A treasurer checks the request and evidence before putting it to a vote.",
    },
    vote: {
      stage: "vote", label: voteOnHold ? "Vote on hold" : passed ? "Vote passed" : "Family vote",
      date: reviewing ? undefined : sharedAt, dateLabel: "First shared",
      note: voteOnHold ? "A treasurer needs to review the proposal before voting can continue." : "Eligible members can vote on the proposal.",
    },
    payment: {
      stage: "payment", label: paymentLabel(status, progress),
      date: paymentReservedAt, dateLabel: "Approved for payment",
      note: status === "paymentHold" ? "The vote passed. The treasurers need to resolve the hold before sending money."
        : paymentState ? paymentSteps[paymentState] : "The treasurers are arranging and checking the bank payment.",
    },
    paid: { stage: "paid", label: "Paid", date: paidDay ? Date.parse(`${paidDay}T12:00:00Z`) : undefined, dateLabel: "Sent", note: "The bank payment has been confirmed." },
  };
  if (status === "declined") return [steps.draft, steps.review, steps.vote, {
    stage: "closed", label: "Declined", note: "The proposal closed without approval.",
  }];
  if (status === "withdrawn") {
    const reached = votePassed || paymentReservedAt ? "payment" : sharedAt ? "vote" : submittedAt ? "review" : "draft";
    return [...stages.slice(0, stages.indexOf(reached) + 1).map((stage) => steps[stage]), {
      stage: "closed", label: "Withdrawn", date: withdrawnAt, note: owner ? "You withdrew this claim." : "The member withdrew this claim.",
    }];
  }
  return stages.map((stage) => steps[stage]);
}

export function FundClaimTimeline({ status, progress, owner, helpRequested = false, meetingRecorder = false, onReviewRules, onFundSettings }: {
  status: ClaimStatus; progress: ClaimProgress; owner: boolean; helpRequested?: boolean;
  meetingRecorder?: boolean;
  onReviewRules: () => void; onFundSettings: () => void;
}) {
  const steps = stepsFor(status, progress, owner, helpRequested);
  const active = steps.findIndex(({ stage }) => stage === currentStage[status]);
  const onHold = paymentOnHold(status, progress) || (status === "voting" && progress.voteOnHold);
  const tone = status === "declined" || status === "withdrawn" ? "closed" : status === "needsInformation" || onHold ? "waiting" : "normal";
  return <SectionCard title="Claim timeline" id="fund-claim-timeline" bodyClassName="fund-card-body">
    <p className="sr-only" role="status">Claim stage {steps[active]?.label}</p>
    <ol id={progressId} tabIndex={-1} className="fund-claim-timeline" role="list" data-tone={tone}>
      {steps.map(({ stage, label, note, date, dateLabel }, index) => {
        const state = index === active ? "current" : status === "withdrawn" && index === active - 1 ? "stopped"
          : index < active ? "complete" : "upcoming";
        return <li key={stage} data-state={state} aria-current={state === "current" ? "step" : undefined}>
          <span className="fund-timeline-dot" aria-hidden="true">{state === "complete" && <Icon name="check" />}</span>
          <div className="fund-timeline-content">
            <div className="fund-timeline-row">
              <strong>{label}</strong>
              {state === "current" && <span className="fund-timeline-current">{stage === "closed" || stage === "paid" ? "Outcome" : "Current step"}</span>}
              {state !== "upcoming" && date !== undefined && Number.isFinite(date) && <span className="fund-timeline-date">
                {dateLabel && `${dateLabel} `}<time dateTime={new Date(date).toISOString()}>{formatConstitutionDate(date)}</time>
              </span>}
              {state !== "current" && <span className="sr-only">{state === "complete" ? "Completed" : state === "stopped" ? "Reached before withdrawal" : "Upcoming"}</span>}
            </div>
            {state === "current" && (progress.nextStep
              ? <FundClaimNextStep step={progress.nextStep} paymentReviewMode={progress.paymentReviewMode} meetingRecorder={meetingRecorder}
                onReviewRules={onReviewRules} onFundSettings={onFundSettings} /> : <p>{note}</p>)}
          </div>
        </li>;
      })}
    </ol>
    {progress.meetingActivity?.length ? <details className="fund-document-disclosure" open={status === "paid" || progress.meetingActivity.length === 1 || undefined}>
      <summary>Recorded on behalf of others</summary>
      <ul className="fund-admin-list">
        {progress.meetingActivity.map(({ action, recorder, subject, archivedId, earlierAttempt }) => <li key={archivedId ?? action}>
          {earlierAttempt !== undefined && <p>Earlier transfer attempt {earlierAttempt}</p>}
          <p><strong>{recorder}</strong> {meetingActionLabels[action]} on behalf of <strong>{subject}</strong>.</p>
        </li>)}
      </ul>
    </details> : null}
  </SectionCard>;
}
