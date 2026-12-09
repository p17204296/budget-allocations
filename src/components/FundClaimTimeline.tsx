import type { ClaimProgress, ClaimStatus } from "../../convex/claimValidators";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { Icon, SectionCard } from "./ui";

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
      stage: "payment", label: status === "paymentHold" || paymentState === "uncertain" ? "Payment on hold" : "Bank payment",
      date: paymentReservedAt, dateLabel: "Approved for payment",
      note: status === "paymentHold" ? "The vote passed. The treasurers need to resolve the hold before sending money."
        : paymentState ? paymentSteps[paymentState] : "The treasurers are arranging and checking the bank payment.",
    },
    paid: { stage: "paid", label: "Paid", date: paidDay ? Date.parse(`${paidDay}T12:00:00Z`) : undefined, dateLabel: "Sent", note: "The treasurers confirmed the bank payment." },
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

export function FundClaimTimeline({ status, progress, owner, helpRequested = false }: {
  status: ClaimStatus; progress: ClaimProgress; owner: boolean; helpRequested?: boolean;
}) {
  const steps = stepsFor(status, progress, owner, helpRequested);
  const active = steps.findIndex(({ stage }) => stage === currentStage[status]);
  const onHold = status === "paymentHold" || progress.paymentState === "uncertain" || (status === "voting" && progress.voteOnHold);
  const tone = status === "declined" || status === "withdrawn" ? "closed" : status === "needsInformation" || onHold ? "waiting" : "normal";
  return <SectionCard title="Claim timeline" id="fund-claim-timeline" bodyClassName="fund-card-body">
    <ol className="fund-claim-timeline" role="list" data-tone={tone}>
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
            {state === "current" && <p>{note}</p>}
          </div>
        </li>;
      })}
    </ol>
  </SectionCard>;
}
