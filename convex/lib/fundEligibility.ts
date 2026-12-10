import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { proposedFundRules, voteRequirement } from "../constitutionRules";
import { contributionProgram } from "./contributionSchedule";
import { getAccount, needsBankCheck } from "./fundLedger";
import { calendarOffset, londonDay, londonMonth } from "./londonCalendar";
import { currentConstitution } from "./publishConstitution";

const historyLimit = 1024;
const historyLimitError = "The fund needs a treasurer to review the payout history before proceeding.";

function shareOf(amount: number, percentage: number) {
  return Math.floor(amount / 100) * percentage + Math.floor((amount % 100) * percentage / 100);
}

export function yesThreshold(count: number, amount: number, exception: boolean, rules: typeof proposedFundRules) {
  const requirement = voteRequirement(amount, exception, rules);
  if (requirement === "unanimous") return count;
  return requirement === "majority" ? Math.floor(count / 2) + 1 : Math.ceil(count * rules.supermajorityPercent / 100);
}

export function spendingTier(availableCash: number, rules: typeof proposedFundRules) {
  return [...rules.tiers].reverse().find((item) => availableCash >= item.startsAtPence);
}

async function netPaidAmounts(ctx: QueryCtx, payouts: Doc<"fundPayouts">[]) {
  const settled = new Map(payouts.filter((row) => row.state === "paid").map((row) => [row._id, row]));
  let correctionCount = 0;
  const amounts = new Map<Id<"fundPayouts">, number>();
  for (const row of settled.values()) {
    let net = row.actualPence ?? row.amountPence;
    const corrections = ctx.db.query("fundLedgerEntries").withIndex("by_payout_and_kind", (q) =>
      q.eq("payoutId", row._id).eq("kind", "payoutCorrection"));
    for await (const correction of corrections) {
      if (++correctionCount > historyLimit) return null;
      net -= correction.cashPence;
    }
    amounts.set(row._id, Math.max(0, net));
  }
  return amounts;
}

export async function evaluateClaim(ctx: QueryCtx, claim: Doc<"fundClaims">, now: number, ownReservation?: Id<"fundPayouts">) {
  const { fundId, claimantId } = claim;
  const [version, account, program, currentPayout] = await Promise.all([
    currentConstitution(ctx, fundId, now), getAccount(ctx, fundId), contributionProgram(ctx, fundId),
    ownReservation ? ctx.db.get("fundPayouts", ownReservation) : null,
  ]);
  if (!version) return null;
  const rules = version.rules ?? proposedFundRules;
  const eventId = claim.eventId ?? claim._id;
  const paidFrom = calendarOffset(londonDay(now), -Math.min(rules.rollingMonths, 1200));
  const [event, paid, reserved] = await Promise.all([
    ctx.db.query("fundPayouts").withIndex("by_event", (q) => q.eq("eventId", eventId)).take(historyLimit + 1),
    ctx.db.query("fundPayouts").withIndex("by_claimant_and_settled_day", (q) =>
      q.eq("fundId", fundId).eq("claimantId", claimantId).gte("settledDay", paidFrom)).take(historyLimit + 1),
    ctx.db.query("fundPayouts").withIndex("by_claimant_and_active", (q) =>
      q.eq("fundId", fundId).eq("claimantId", claimantId).eq("active", true)).take(historyLimit + 1),
  ]);
  const eventPayouts = event.filter((row) => row.active || row.state === "paid");
  const netPaid = [event, paid, reserved].some((list) => list.length > historyLimit) ? null
    : await netPaidAmounts(ctx, [...eventPayouts, ...paid].filter((row) => row._id !== ownReservation));
  const sum = (list: Doc<"fundPayouts">[]) => list.reduce((total, row) =>
    total + (row._id === ownReservation ? 0 : netPaid?.get(row._id) ?? row.amountPence), 0);
  const keepOwn = currentPayout?.active && currentPayout.claimId === claim._id ? currentPayout.amountPence : 0;
  const availableCash = Math.max(0, (account?.balancePence ?? 0) - (account?.reservedPence ?? 0) + keepOwn);
  const tier = spendingTier(availableCash, rules);
  const minimumReserve = tier?.reservePence ?? 0;
  const cashAboveReserve = Math.max(0, availableCash - minimumReserve);
  const eventRemaining = netPaid ? Math.max(0, (tier?.capPence ?? 0) - sum(eventPayouts)) : 0;
  const memberRemaining = netPaid ? Math.max(0, rules.rollingCapPence - sum(paid) - sum(reserved)) : 0;
  const requested = claim.details.requestedPence ?? 0;
  const costShare = shareOf(claim.details.totalPence ?? 0, rules.costSharePercent);
  const category = claim.details.category;
  const early = !program || londonMonth(now) < calendarOffset(program.firstMonth + "-01", Math.min(rules.waitingMonths, 1200)).slice(0, 7);
  const exception = category === "jobLoss" || category === "urgentTravel" || category === "appliance" || category === "other" || early;
  const reasons: string[] = [];
  if (!netPaid) reasons.push(historyLimitError);
  if (!category || category === "excluded") reasons.push("This expense category is excluded.");
  if (early && (!program || !rules.allowEarlyException)) reasons.push("The initial saving period has not ended.");
  if (!account || needsBankCheck(account, rules.bankCheckDays ?? 30, now)) reasons.push("Bank check needed.");
  const maximum = reasons.length ? 0 : Math.min(requested, costShare, eventRemaining, memberRemaining, cashAboveReserve);
  const overrides = rules.unanimousOverrides;
  const exceptionMaximum = reasons.length ? 0 : Math.min(requested, claim.details.totalPence ?? 0, cashAboveReserve,
    overrides?.costShare ? requested : costShare, overrides?.eventCap ? requested : eventRemaining,
    overrides?.memberCap ? requested : memberRemaining);
  if (!reasons.length && maximum <= 0) reasons.push("There is no available payout within the fund limits.");
  const limits = {
    requested, costShare, eventRemaining, memberRemaining, availableCash, minimumReserve, cashAboveReserve,
    maximum, exceptionMaximum,
    version: version.version, exception, reasons,
    cashBeforeCommitments: account?.balancePence, otherCommitments: account ? account.reservedPence - keepOwn : undefined,
    expenseSharePercent: rules.costSharePercent,
    votingThresholds: {
      majorityThroughPence: rules.majorityThroughPence,
      supermajorityThroughPence: rules.supermajorityThroughPence,
      supermajorityPercent: rules.supermajorityPercent,
    },
  };
  return { limits, version, rules, account };
}
