import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "delete expired guest users",
  { hourUTC: 3, minuteUTC: 17 },
  internal.cleanup.deleteExpiredGuests,
);

crons.interval("deliver fund agreements", { minutes: 1 }, internal.fundAgreementQueue.dispatch, {});
// London midnight is 23:00 UTC in summer and 00:00 UTC in winter.
crons.cron("schedule London monthly contributions", "0 23,0 * * *", internal.fundContributionScheduler.dispatch, {});
crons.cron("close monthly fund reports", "30 1 * * *", internal.fundReports.generate, {});
crons.interval("deliver monthly fund reports", { minutes: 2 }, internal.fundReports.dispatch, {});

export default crons;
