import { ConvexError, v, type Infer } from "convex/values";

export const constitutionRules = v.object({
  monthlyContributionPence: v.number(),
  savingsGoalPence: v.number(),
  waitingMonths: v.number(),
  costSharePercent: v.number(),
  rollingCapPence: v.number(),
  rollingMonths: v.number(),
  majorityThroughPence: v.number(),
  supermajorityThroughPence: v.number(),
  supermajorityPercent: v.number(),
  ballotDays: v.optional(v.number()),
  bankCheckDays: v.optional(v.number()),
  allowEarlyException: v.optional(v.boolean()),
  unanimousOverrides: v.optional(v.object({ costShare: v.boolean(), eventCap: v.boolean(), memberCap: v.boolean() })),
  allowLoans: v.optional(v.boolean()),
  tiers: v.array(v.object({ startsAtPence: v.number(), capPence: v.number(), reservePence: v.number() })),
});

export type ConstitutionRules = Infer<typeof constitutionRules>;

export function voteRequirement(amount: number, exception: boolean, rules: Pick<ConstitutionRules, "majorityThroughPence" | "supermajorityThroughPence">) {
  if (exception || amount > rules.supermajorityThroughPence) return "unanimous";
  return amount <= rules.majorityThroughPence ? "majority" : "supermajority";
}

export const proposedFundRules: ConstitutionRules = {
  monthlyContributionPence: 4000, savingsGoalPence: 500_000, waitingMonths: 3, costSharePercent: 75,
  rollingCapPence: 150_000, rollingMonths: 12, majorityThroughPence: 25_000, supermajorityThroughPence: 75_000,
  supermajorityPercent: 75,
  tiers: [
    { startsAtPence: 0, capPence: 15_000, reservePence: 50_000 },
    { startsAtPence: 100_000, capPence: 30_000, reservePence: 75_000 },
    { startsAtPence: 250_000, capPence: 75_000, reservePence: 150_000 },
    { startsAtPence: 500_000, capPence: 125_000, reservePence: 300_000 },
    { startsAtPence: 1_000_000, capPence: 200_000, reservePence: 500_000 },
  ],
};

export function validateConstitutionRules(rules: ConstitutionRules) {
  const { tiers, ballotDays, bankCheckDays, allowEarlyException, unanimousOverrides, allowLoans, ...fixed } = rules;
  const nonNegativeInteger = (amount: number) => Number.isSafeInteger(amount) && amount >= 0;
  if (!Object.values(fixed).every(nonNegativeInteger) || rules.savingsGoalPence === 0 || rules.rollingMonths === 0 ||
    rules.costSharePercent > 100 || rules.supermajorityPercent <= 50 || rules.supermajorityPercent > 100 ||
    rules.supermajorityThroughPence < rules.majorityThroughPence || rules.waitingMonths > 1200 || rules.rollingMonths > 1200 ||
    [ballotDays, bankCheckDays].some((days) => days !== undefined && (!Number.isSafeInteger(days) || days < 1 || days > 365))) {
    throw new ConvexError("Check the contribution, savings, claims and voting rules.");
  }
  let previousStart = -1;
  if (tiers[0]?.startsAtPence !== 0 || tiers.length > 30) throw new ConvexError("Start the reserve tiers at £0 and enter up to 30 tiers.");
  for (const tier of tiers) {
    if (!Object.values(tier).every(nonNegativeInteger) || tier.startsAtPence <= previousStart) {
      throw new ConvexError("Enter reserve tiers in order, with a different cash threshold for each tier.");
    }
    previousStart = tier.startsAtPence;
  }
}

const pounds = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

function money(pence: number) {
  return pounds.formatToParts(Math.floor(pence / 100))
    .map(({ type, value }) => type === "fraction" ? String(pence % 100).padStart(2, "0") : value).join("");
}

export function rulesText(rules: ConstitutionRules) {
  const overrides = unanimousOverrideOptions.filter(({ key }) => rules.unanimousOverrides?.[key]).map(({ label }) => label);
  return [
    "Rules used by the app",
    `Monthly contribution: ${money(rules.monthlyContributionPence)}. Savings goal: ${money(rules.savingsGoalPence)}.`,
    `Initial saving period: ${rules.waitingMonths} months. Maximum share of supported costs: ${rules.costSharePercent}%.`,
    `Per-member limit: ${money(rules.rollingCapPence)} over a rolling ${rules.rollingMonths} months.`,
    `Voting: Strict majority through ${money(rules.majorityThroughPence)}, at least ${rules.supermajorityPercent}% above that through ${money(rules.supermajorityThroughPence)}, and unanimity for larger amounts or exceptions.`,
    `Voting window: ${rules.ballotDays ?? 7} days. Maximum age of a bank check: ${rules.bankCheckDays ?? 30} London calendar days.`,
    `Before the initial saving period ends: ${rules.allowEarlyException ? "an early emergency requires unanimous approval" : "no payouts"}.`,
    `Limits the family may waive by unanimous vote: ${overrides.join(", ") || "none"}. The minimum cash reserve still applies.`,
    `Support type: ${rules.allowLoans ? "gifts, interest-free loans or a mix" : "gifts only"}.`,
    ...rules.tiers.map(({ startsAtPence, capPence, reservePence }) =>
      `From ${money(startsAtPence)} available cash: ${money(capPence)} maximum per event and ${money(reservePence)} minimum reserve.`),
  ].join("\n");
}

export const unanimousOverrideOptions = [
  { key: "costShare", label: "share of the expense" },
  { key: "eventCap", label: "limit for a single event" },
  { key: "memberCap", label: "member’s rolling limit" },
] as const;

export const spendingTierLabels = {
  title: "Spending tiers",
  availableCash: "Available cash from",
  eventLimit: "Maximum per event",
  cashToKeep: "Cash to keep",
  explanation: "The app uses the highest amount in the first column that the fund has available before paying. The cash to keep applies even to one-off exceptions.",
};

export function constitutionBody(text: string, rules?: ConstitutionRules) {
  if (!rules) return text;
  const appendix = `\n\n${rulesText(rules)}`;
  return text.endsWith(appendix) ? text.slice(0, -appendix.length) : text;
}

export function constitutionRuleReference(rules: ConstitutionRules) {
  const overrides = unanimousOverrideOptions.filter(({ key }) => rules.unanimousOverrides?.[key]).map(({ label }) => label);
  return {
    savings: [
      { label: "Monthly contribution", value: money(rules.monthlyContributionPence) },
      { label: "Savings goal", value: money(rules.savingsGoalPence) },
      { label: "Months to save before payouts", value: String(rules.waitingMonths) },
    ],
    support: [
      { label: "Most of an expense the fund can cover", value: `${rules.costSharePercent}%` },
      { label: "Limit per member", value: `${money(rules.rollingCapPence)} in the last ${rules.rollingMonths} months` },
      { label: "Ways to help", value: rules.allowLoans ? "Gifts, interest-free loans or both" : "Gifts only" },
    ],
    voting: [
      { amount: `Up to ${money(rules.majorityThroughPence)}`, approval: "More than half" },
      ...(rules.majorityThroughPence < rules.supermajorityThroughPence ? [{
        amount: `Over ${money(rules.majorityThroughPence)} up to ${money(rules.supermajorityThroughPence)}`,
        approval: `At least ${rules.supermajorityPercent}%`,
      }] : []),
      { amount: `Over ${money(rules.supermajorityThroughPence)}`, approval: "Everyone" },
    ],
    votingTime: `Eligible voters have ${rules.ballotDays ?? 7} days to vote. Every eligible voter must agree to a one-off exception.`,
    safeguards: [
      { label: "Bank check valid for", value: `${rules.bankCheckDays ?? 30} days (London time)` },
      { label: "Payouts during the saving period", value: rules.allowEarlyException ? "Emergencies only, if everyone eligible agrees" : "None" },
      { label: "Limits with one-off exceptions", value: overrides.length ? overrides.join(", ") : "None" },
    ],
    tierHeaders: [spendingTierLabels.availableCash, spendingTierLabels.eventLimit, spendingTierLabels.cashToKeep],
    tiers: rules.tiers.map(({ startsAtPence, capPence, reservePence }) => [money(startsAtPence), money(capPence), money(reservePence)]),
  };
}
