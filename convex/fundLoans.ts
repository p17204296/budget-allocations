import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { paginated } from "./fundValidators";
import { getCurrentFundMember, requireFundTreasurer } from "./lib/fundAccess";
import { audit, bankDay, bankReferenceAvailable, label, pence, post, requireAccount } from "./lib/fundLedger";
import { calendarOffset, londonDay } from "./lib/londonCalendar";

const fund = { fundId: v.id("funds") };
const loanRef = { ...fund, loanId: v.id("fundLoans") };
const movement = v.union(v.literal("repayment"), v.literal("writeOff"));
const empty = { page: [], continueCursor: "", isDone: true };

export const list = query({
  args: { ...fund, paginationOpts: paginationOptsValidator, refreshDay: v.optional(v.string()) },
  returns: paginated(v.object({ id: v.id("fundLoans"), terms: v.string(), principalPence: v.number(),
    supportPence: v.number(),
    outstandingPence: v.number(), borrower: v.string(), canRecord: v.boolean(), installments: v.array(v.object({
      day: v.string(), amountPence: v.number(), remainingPence: v.number(), status: v.string(),
    })) })),
  handler: async (ctx, { fundId, paginationOpts }) => {
    const member = await getCurrentFundMember(ctx, fundId);
    if (!member) return empty;
    const treasurer = member.roles.includes("treasurer");
    const selection = treasurer ? ctx.db.query("fundLoans").withIndex("by_fund", (q) => q.eq("fundId", fundId)) :
      ctx.db.query("fundLoans").withIndex("by_fund_and_borrower", (q) => q.eq("fundId", fundId).eq("borrowerId", member.userId));
    const page = await selection.order("desc").paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(async (loan) => {
      const [borrower, payout] = await Promise.all([ctx.db.get("users", loan.borrowerId), ctx.db.get("fundPayouts", loan.payoutId)]);
      const supportPence = payout?.fundId === fundId && payout.state === "paid" ? payout.actualPence ?? payout.amountPence : loan.principalPence;
      const count = loan.plan ? Math.min(loan.principalPence, loan.plan.installments) : 0;
      let applied = loan.principalPence - loan.outstandingPence;
      const today = londonDay(Date.now());
      const installments = loan.plan && count ? Array.from({ length: count }, (_, index) => {
        const day = calendarOffset(loan.plan?.firstDueDay ?? today, index);
        const amountPence = Math.floor(loan.principalPence / count) + Number(index < loan.principalPence % count);
        const covered = Math.min(applied, amountPence);
        applied -= covered;
        const remainingPence = amountPence - covered;
        return { day, amountPence, remainingPence, status: remainingPence === 0 ? "Covered" : day < today ? "Late" : covered ? "Part covered" : "Scheduled" };
      }) : [];
      return { id: loan._id, terms: loan.terms, principalPence: loan.principalPence, outstandingPence: loan.outstandingPence, supportPence,
        borrower: borrower?.name || borrower?.email || "Fund member", canRecord: treasurer && member.userId !== loan.borrowerId, installments };
    })) };
  },
});

export const history = query({
  args: { ...loanRef, paginationOpts: paginationOptsValidator },
  returns: paginated(v.object({ id: v.id("fundLoanEvents"), day: v.string(), amountPence: v.number(), kind: movement, reason: v.string() })),
  handler: async (ctx, { fundId, loanId, paginationOpts }) => {
    const [member, loan] = await Promise.all([getCurrentFundMember(ctx, fundId), ctx.db.get("fundLoans", loanId)]);
    if (!member || loan?.fundId !== fundId || (loan.borrowerId !== member.userId && !member.roles.includes("treasurer"))) return empty;
    const page = await ctx.db.query("fundLoanEvents").withIndex("by_loan", (q) => q.eq("loanId", loanId)).order("desc").paginate(paginationOpts);
    return { ...page, page: page.page.map(({ _id: id, day, amountPence, kind, reason }) => ({ id, day, amountPence, kind, reason })) };
  },
});

export const record = mutation({
  args: { ...loanRef, day: v.string(), amountPence: v.number(), kind: movement, reference: v.string(), expectedPence: v.number() },
  returns: v.null(),
  handler: async (ctx, { fundId, loanId, day, amountPence, kind, reference, expectedPence }) => {
    const [actor, loan] = await Promise.all([requireFundTreasurer(ctx, fundId), ctx.db.get("fundLoans", loanId)]);
    if (loan?.fundId !== fundId || loan.borrowerId === actor.userId) throw new ConvexError("An independent treasurer must record this loan movement.");
    const payout = await ctx.db.get("fundPayouts", loan.payoutId);
    if (!payout?.settledDay || bankDay(day, Date.now()) < payout.settledDay) throw new ConvexError("Choose a date on or after the original payout.");
    pence(amountPence, 1);
    if (loan.outstandingPence !== expectedPence || amountPence > expectedPence) throw new ConvexError("Review the outstanding amount before recording this movement.");
    const reason = label(reference);
    let entryId;
    if (kind === "repayment") {
      const referenceKey = await bankReferenceAvailable(ctx, fundId, reason);
      if (!referenceKey) throw new ConvexError("This bank reference is already recorded.");
      const account = await requireAccount(ctx, fundId);
      entryId = await post(ctx, account, {
        fundId, day, cashPence: amountPence, kind: "repayment", reference: reason, referenceKey, actorId: actor.userId, payoutId: payout._id,
      });
    }
    await ctx.db.patch("fundLoans", loanId, { outstandingPence: expectedPence - amountPence });
    const eventId = await ctx.db.insert("fundLoanEvents", { fundId, loanId, actorId: actor.userId, day, kind, amountPence, entryId,
      reason: kind === "writeOff" ? reason : "Bank repayment recorded" });
    await audit(ctx, fundId, actor.userId, kind === "writeOff" ? "loanWrittenOff" : "loanRepaid", eventId, kind === "writeOff" ? reason : undefined);
    return null;
  },
});
