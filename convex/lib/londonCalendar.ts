import { ConvexError } from "convex/values";

const london = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function londonDay(time: number) {
  const parts = london.formatToParts(time);
  const get = (name: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === name)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function londonMonth(time: number) {
  return londonDay(time).slice(0, 7);
}

export function londonMidnight(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ConvexError("Enter an effective date.");
  const midnight = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) {
    throw new ConvexError("Enter a valid effective date.");
  }
  const parts = london.formatToParts(midnight);
  const get = (name: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === name)?.value);
  const londonAsUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return midnight - (londonAsUtc - midnight);
}

export function validateContributionMonth(month: string) {
  if (!/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new ConvexError("Choose a valid contribution month.");
  return month;
}

export function monthAfter(month: string) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
}

export function calendarOffset(day: string, offset: number) {
  const [year, month, date] = day.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + offset, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(date, last));
  return first.toISOString().slice(0, 10);
}
