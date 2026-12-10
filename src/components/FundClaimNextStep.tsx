import type { ClaimNextAction, ClaimNextStep } from "../../convex/claimValidators";
import type { PayoutReviewMode } from "../../convex/fundDecisionValidators";

function listNames(names: string[], conjunction: "and" | "or") {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} ${conjunction} ${names[names.length - 1]}`;
}
const actions = {
  submit: { role: "the requester", instruction: "check what the fund could cover, attach evidence and submit the claim", label: "Go to the claim form", target: "claim-expense" },
  reply: { role: "the requester", instruction: "update the claim and reply to the treasurer’s message", label: "Go to claim messages", target: "claim-messages" },
  review: { role: "a treasurer", instruction: "check the claim and open a vote or ask for more information", label: "Review the claim", target: "claim-review" },
  recordMeetingApproval: { role: "a fund administrator", instruction: "record the family’s in-person approval", label: "Record meeting approval", target: "claim-meeting-approval" },
  resolveVote: { role: "a treasurer", instruction: "review the hold and decide how the vote should proceed", label: "Review the vote on hold", target: "claim-vote" },
  retryPayment: { role: "a treasurer", instruction: "check why the payment is on hold and retry when the issue is resolved", label: "Review the payment hold", target: "claim-review" },
  preparePayment: { role: "a treasurer", instruction: "enter the receiving account name and send the payment for approval", label: "Prepare the payment", target: "claim-prepare-payment" },
  approveTransfer: { role: "a second treasurer", instruction: "check the account name and amount, then approve the transfer", label: "Review and approve transfer", target: "claim-approve-payment" },
  recordTransfer: { role: "the sending treasurer", instruction: "send the money from the bank, then record the transfer with a screenshot or receipt", label: "Record the bank transfer", target: "claim-record-payment" },
  recoverTransfer: { role: "a treasurer", instruction: "check whether the money left the bank and record the transfer with proof if it did", label: "Check and record the transfer", target: "claim-record-payment" },
  checkBank: { role: "a treasurer", instruction: "check whether the money left the bank, then report what needs checking", label: "Go to bank payment checks", target: "claim-check-payment" },
  confirmPayment: { role: "a second treasurer", instruction: "check the transfer evidence and mark the claim as paid", label: "Check and mark paid", target: "claim-confirm-payment" },
  confirmPaymentOnHold: { role: "a second treasurer", instruction: "check the bank and the transfer evidence, then mark the claim as paid if the money went out", label: "Check the transfer", target: "claim-confirm-payment" },
  resetPayment: { role: "a treasurer", instruction: "reset the preparation so another treasurer can take over", label: "Go to payment preparation", target: "claim-reset-payment" },
  assignTreasurer: { role: "a fund administrator", instruction: "review the treasurer roles and payment checks in Fund Settings", label: "Open Fund Settings" },
} satisfies Record<ClaimNextAction, { role: string; instruction: string; label: string; target?: string }>;

function meetingInstruction(kind: ClaimNextAction, names: string[]) {
  switch (kind) {
    case "preparePayment":
    case "approveTransfer": return "record who checked the recipient and amount before the transfer is sent";
    case "recordTransfer": return `record the transfer and attach bank proof after ${names[0] ?? "the sending treasurer"} sends the money`;
    case "confirmPayment":
    case "confirmPaymentOnHold": return "record which treasurer checked the completed transfer and confirm the payment";
  }
}

export function FundClaimNextStep({ step, paymentReviewMode, meetingRecorder, onReviewRules, onFundSettings }: {
  step: ClaimNextStep; paymentReviewMode?: PayoutReviewMode; meetingRecorder: boolean; onReviewRules: () => void; onFundSettings: () => void;
}) {
  if (step.kind === "finishVote") return <p>Voting has ended. The app is recording the outcome.</p>;
  if (step.kind === "vote") {
    const otherCount = Math.max(0, step.remaining - step.names.length);
    const pendingNames = otherCount ? [...step.names, `${otherCount} ${otherCount === 1 ? "other" : "others"}`] : step.names;
    return <div className="fund-timeline-next">
      <p>{step.names.length > 0 ? <><strong>Still to vote </strong>{listNames(pendingNames, "and")}.</>
        : <>{step.remaining} {step.remaining === 1 ? "eligible member still needs" : "eligible members still need"} to vote.</>}
        {" "}The proposal needs {step.yesRequired} yes {step.yesRequired === 1 ? "vote" : "votes"} to pass.</p>
      {step.reviewRules && <button className="btn-primary" type="button" onClick={onReviewRules}>Agree to the rules to vote</button>}
      {step.canVote && <a className="btn-primary" href="#claim-vote">Review proposal and vote</a>}
      {meetingRecorder && <a className="btn-secondary" href="#claim-meeting-approval">Record a family meeting decision</a>}
    </div>;
  }
  const action = actions[step.kind];
  const solo = paymentReviewMode === "oneTreasurer";
  const beforePayment = solo && step.kind === "preparePayment" ? "check and save the receiving bank account name before sending the transfer" : action.instruction;
  const instruction = meetingRecorder ? meetingInstruction(step.kind, step.names) ?? beforePayment : beforePayment;
  const role = solo && (step.kind === "confirmPayment" || step.kind === "confirmPaymentOnHold") ? "a treasurer" : action.role;
  const contacts = step.morePeople && step.names.length ? [...step.names, `another eligible ${step.kind === "assignTreasurer" ? "administrator" : "treasurer"}`] : step.names;
  const contact = contacts.length ? listNames(contacts, "or") : role;
  return <div className="fund-timeline-next">
    <p>{step.canAct ? <><strong>Your next step</strong> is to {instruction}.</>
      : <><strong>Waiting for {contact}</strong> to {instruction}.</>}</p>
    {step.canAct && ("target" in action ? <a className="btn-primary" href={`#${action.target}`}>{action.label}</a>
      : <button className="btn-primary" type="button" onClick={onFundSettings}>{action.label}</button>)}
  </div>;
}
