import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { londonDay } from "./londonCalendar";

type Period = Pick<Doc<"fundCashPeriods">, "cashPence" | "receivedPence" | "payoutPence" | "reservedPence">;
type Entry = Omit<Doc<"fundLedgerEntries">, "_id" | "_creationTime">;
const zero = { cashPence: 0, receivedPence: 0, payoutPence: 0, reservedPence: 0 };
const dayMs = 86_400_000;

export function pence(amount: number, minimum = 0) {
  if (!Number.isSafeInteger(amount) || amount < minimum) throw new ConvexError("Enter a valid amount in pounds and pence.");
  return amount;
}

export function label(input: string, min = 3) {
  const value = input.trim();
  if (value.length < min || value.length > 300 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new ConvexError("Enter a reference or reason within 300 characters.");
  }
  return value;
}

export function bankDay(day: string, now: number) {
  const time = Date.parse(day);
  if (!/^[2-9]\d{3}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(time) ||
      new Date(time).toISOString().slice(0, 10) !== day || day > londonDay(now)) throw new ConvexError("Choose a valid bank date up to today.");
  return day;
}

export function getAccount(ctx: QueryCtx, fundId: Id<"funds">) {
  return ctx.db.query("fundLedgerAccounts").withIndex("by_fund", (q) => q.eq("fundId", fundId)).unique();
}

export async function requireAccount(ctx: QueryCtx, fundId: Id<"funds">) {
  const account = await getAccount(ctx, fundId);
  if (!account) throw new ConvexError("Record the opening bank balance first.");
  return account;
}

export function needsBankCheck(account: Doc<"fundLedgerAccounts">, ageDays: number, now: number) {
  return account.bankCheckNeeded || !account.lastMatchedDay ||
    Date.parse(londonDay(now)) - Date.parse(account.lastMatchedDay) > ageDays * dayMs;
}

export async function requiredBankCheckDay(ctx: QueryCtx, account: Doc<"fundLedgerAccounts">) {
  if (!account.bankCheckNeeded || account.bankCheckRequiredThrough) return account.bankCheckRequiredThrough;
  const latest = await ctx.db.query("fundLedgerEntries").withIndex("by_fund_and_day", (q) =>
    q.eq("fundId", account.fundId)).order("desc").first();
  return latest?.day;
}

export function audit(ctx: MutationCtx, fundId: Id<"funds">, actorId: Id<"users"> | undefined, action: string, resource: string, note?: string) {
  return ctx.db.insert("fundAuditEvents", { fundId, actorId, action, resource, note });
}

function combine(a: Period, b: Period): Period {
  const result = {
    cashPence: a.cashPence + b.cashPence, receivedPence: a.receivedPence + b.receivedPence,
    payoutPence: a.payoutPence + b.payoutPence, reservedPence: a.reservedPence + b.reservedPence,
  };
  if (!Object.values(result).every(Number.isSafeInteger)) throw new ConvexError("The fund total is outside the supported range.");
  return result;
}

export function cashPeriod(ctx: QueryCtx, fundId: Id<"funds">, level: Doc<"fundCashPeriods">["level"], key: string) {
  return ctx.db.query("fundCashPeriods").withIndex("by_fund_level_and_key", (q) =>
    q.eq("fundId", fundId).eq("level", level).eq("key", key)).unique();
}

async function addPeriod(ctx: MutationCtx, fundId: Id<"funds">, day: string, delta: Period) {
  const levels = { year: day.slice(0, 4), month: day.slice(0, 7), day };
  for (const level of ["year", "month", "day"] as const) {
    const key = levels[level];
    const current = await cashPeriod(ctx, fundId, level, key);
    const totals = combine(current ?? zero, delta);
    if (current) await ctx.db.patch("fundCashPeriods", current._id, totals);
    else await ctx.db.insert("fundCashPeriods", { fundId, level, key, ...totals });
  }
}

export function bankReferenceKey(reference: string) {
  return reference.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

export async function bankReferenceAvailable(ctx: QueryCtx, fundId: Id<"funds">, reference: string) {
  const key = bankReferenceKey(reference);
  const [entry, payout] = await Promise.all([
    ctx.db.query("fundLedgerEntries").withIndex("by_fund_and_reference", (q) => q.eq("fundId", fundId).eq("referenceKey", key)).first(),
    ctx.db.query("fundPayouts").withIndex("by_fund_and_bank_reference", (q) => q.eq("fundId", fundId).eq("bankReferenceKey", key)).first(),
  ]);
  return entry || payout ? null : key;
}

export async function post(ctx: MutationCtx, account: Doc<"fundLedgerAccounts">, entry: Entry) {
  if (entry.fundId !== account.fundId || entry.day < account.openingDay) throw new ConvexError("The bank date must be on or after the opening date.");
  const cash = entry.cashPence;
  const received = entry.kind === "receipt" || entry.kind === "receiptReversal" ? cash : 0;
  const payout = entry.kind === "payout" || entry.kind === "payoutCorrection" ? -cash : 0;
  const totals = combine({ ...account, cashPence: account.balancePence }, {
    cashPence: cash, receivedPence: received, payoutPence: payout, reservedPence: 0,
  });
  const id = await ctx.db.insert("fundLedgerEntries", entry);
  await addPeriod(ctx, account.fundId, entry.day, { cashPence: cash, receivedPence: received, payoutPence: payout, reservedPence: 0 });
  const datedOnOrBeforeMatched = account.lastMatchedDay !== undefined && entry.day <= account.lastMatchedDay;
  await ctx.db.patch("fundLedgerAccounts", account._id, {
    balancePence: totals.cashPence, receivedPence: totals.receivedPence, payoutPence: totals.payoutPence,
    bankCheckNeeded: account.bankCheckNeeded || datedOnOrBeforeMatched,
    bankCheckRequiredThrough: !account.bankCheckNeeded && datedOnOrBeforeMatched ? account.lastMatchedDay : account.bankCheckRequiredThrough,
  });
  await audit(ctx, account.fundId, entry.actorId, entry.kind, id, entry.reason);
  return id;
}

export async function changeReserved(ctx: MutationCtx, account: Doc<"fundLedgerAccounts">, amount: number, now: number) {
  const reservedPence = pence(account.reservedPence + amount);
  await ctx.db.patch("fundLedgerAccounts", account._id, { reservedPence });
  await addPeriod(ctx, account.fundId, londonDay(now), { ...zero, reservedPence: amount });
}

export async function cashAt(ctx: QueryCtx, account: Doc<"fundLedgerAccounts">, day: string, now: number) {
  const year = day.slice(0, 4);
  const month = day.slice(0, 7);
  const fundId = account.fundId;
  const laterYears = Number(londonDay(now).slice(0, 4)) - Number(year);
  const [years, months, days] = await Promise.all([
    ctx.db.query("fundCashPeriods").withIndex("by_fund_level_and_key", (q) =>
      q.eq("fundId", fundId).eq("level", "year").gt("key", year)).take(Math.max(1, laterYears)),
    ctx.db.query("fundCashPeriods").withIndex("by_fund_level_and_key", (q) =>
      q.eq("fundId", fundId).eq("level", "month").gt("key", month).lte("key", year + "-12")).take(12),
    ctx.db.query("fundCashPeriods").withIndex("by_fund_level_and_key", (q) =>
      q.eq("fundId", fundId).eq("level", "day").gt("key", day).lte("key", month + "-31")).take(31),
  ]);
  const after = [...years, ...months, ...days].reduce(combine, zero);
  return { balancePence: account.balancePence - after.cashPence, reservedPence: account.reservedPence - after.reservedPence };
}
