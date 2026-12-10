import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { claimEvidenceLimit, claimEvidenceType, claimRef } from "./claimValidators";
import { payoutReviewMode, payoutStatus } from "./fundDecisionValidators";
import { activeFundMembersWithRole, getActiveFundMembership, getCurrentFundMember, requireFundAdministrator, requireFundTreasurer, requireSelectedMember } from "./lib/fundAccess";
import { evaluateClaim } from "./lib/fundEligibility";
import { audit, bankDay, bankReferenceKey, changeReserved, label, pence, post, requireAccount, requiredBankCheckDay } from "./lib/fundLedger";
import { londonDay } from "./lib/londonCalendar";
import { canVerifyPayout, defaultPayoutReviewMode, readPayoutReviewMode } from "./lib/payoutReview";
import { auditOnBehalf } from "./lib/meetingAudit";
import { canRecordMeeting } from "./lib/claimAccess";
import { approvedLimit } from "./lib/fundVoting";
import { archivePayoutMeetingActivity } from "./lib/claimProgress";

const fundRef = { fundId: v.id("funds") };
const payoutRef = { ...fundRef, payoutId: v.id("fundPayouts") };

async function context(ctx: MutationCtx, fundId: Id<"funds">, payoutId: Id<"fundPayouts">, onBehalf?: Id<"fundMemberships">) {
  const [actor, payout] = await Promise.all([
    onBehalf ? requireFundAdministrator(ctx, fundId) : requireFundTreasurer(ctx, fundId), ctx.db.get("fundPayouts", payoutId),
  ]);
  if (payout?.fundId !== fundId || actor.userId === payout.claimantId) throw new ConvexError("An independent treasurer must handle this payout.");
  const claim = await ctx.db.get("fundClaims", payout.claimId);
  if (claim?.payoutId !== payoutId || claim.fundId !== fundId) throw new ConvexError("Payout unavailable.");
  if (onBehalf && !canRecordMeeting(actor, claim)) throw new ConvexError("Only submitted claims can be handled on behalf of a treasurer.");
  const performer = onBehalf ? await requireSelectedMember(ctx, fundId, onBehalf, claim.claimantId, "treasurer") : actor;
  return { actor, performer, payout, claim };
}

async function requireSendable(ctx: MutationCtx, claim: Doc<"fundClaims">, payout: Doc<"fundPayouts">, senderId: Id<"users">) {
  const now = Date.now();
  const [sender, claimant, vote, review] = await Promise.all([
    getActiveFundMembership(ctx, senderId, payout.fundId),
    getActiveFundMembership(ctx, payout.claimantId, payout.fundId),
    ctx.db.get("fundVotes", payout.voteId),
    evaluateClaim(ctx, claim, now, payout._id),
  ]);
  if (!sender?.roles.includes("treasurer") || !claimant || vote?.status !== "passed") throw new ConvexError("Payment on hold. Review current fund access and the approved vote.");
  if (!review || approvedLimit(review.limits, vote) < payout.amountPence ||
      (vote.loanPence && (!review.rules.allowLoans ||
        (vote.loanPlan && vote.loanPlan.firstDueDay <= londonDay(now))))) {
    throw new ConvexError(review?.limits.reasons[0] ?? "Payment on hold. The proposal no longer fits the current rules.");
  }
}

export const settings = query({
  args: fundRef, returns: v.union(payoutReviewMode, v.null()),
  handler: async (ctx, { fundId }) => {
    if (!await getCurrentFundMember(ctx, fundId)) return null;
    return (await ctx.db.get("funds", fundId))?.payoutReviewMode ?? defaultPayoutReviewMode;
  },
});

export const setReviewMode = mutation({
  args: { ...fundRef, mode: payoutReviewMode }, returns: v.null(),
  handler: async (ctx, { fundId, mode }) => {
    const admin = await requireFundAdministrator(ctx, fundId);
    const fund = await ctx.db.get("funds", fundId);
    if (!fund) throw new ConvexError("Fund unavailable.");
    if ((fund.payoutReviewMode ?? defaultPayoutReviewMode) === mode) return null;
    await ctx.db.patch("funds", fundId, { payoutReviewMode: mode });
    await audit(ctx, fundId, admin.userId, "payoutReviewModeChanged", fundId,
      mode === "oneTreasurer" ? "One treasurer can prepare and confirm payments" : "Two different treasurers must check each payment");
    return null;
  },
});

export const detail = query({
  args: claimRef,
  returns: v.union(v.null(), v.object({
    id: v.id("fundPayouts"), state: payoutStatus, amountPence: v.number(), actualPence: v.optional(v.number()),
    reviewMode: payoutReviewMode, canVerify: v.boolean(),
    meetingRecorder: v.boolean(), senderMembershipId: v.optional(v.id("fundMemberships")),
    loanPence: v.optional(v.number()),
    transferDay: v.optional(v.string()), payee: v.optional(v.string()), bankReference: v.optional(v.string()), bankTransactionId: v.optional(v.string()),
    proofId: v.optional(v.id("fundClaimEvidence")), isSender: v.boolean(), canAct: v.boolean(), canRecover: v.boolean(),
    recordedProof: v.optional(v.object({ id: v.id("fundClaimEvidence"), filename: v.string(), mimeType: claimEvidenceType })),
    isRecorder: v.boolean(), preparationRevision: v.number(), transferAttempt: v.number(), transferRevision: v.number(),
    attemptProof: v.array(v.object({ id: v.id("fundClaimEvidence"), filename: v.string() })),
  })),
  handler: async (ctx, { fundId, id }) => {
    const actor = await getCurrentFundMember(ctx, fundId);
    const claim = await ctx.db.get("fundClaims", id);
    if (!actor || claim?.fundId !== fundId || !claim.payoutId) return null;
    const owner = actor.userId === claim.claimantId;
    const isTreasurer = actor.roles.includes("treasurer");
    const meetingRecorder = canRecordMeeting(actor, claim);
    if (!owner && !isTreasurer && !meetingRecorder) return null;
    const payout = await ctx.db.get("fundPayouts", claim.payoutId);
    if (payout?.fundId !== fundId) return null;
    const [sender, files, loan, proof, reviewMode] = await Promise.all([
      payout.senderId && getActiveFundMembership(ctx, payout.senderId, fundId),
      (isTreasurer || meetingRecorder) && !owner && (payout.state === "authorised" || payout.state === "uncertain")
        ? ctx.db.query("fundClaimEvidence").withIndex("by_payout_and_attempt", (q) =>
          q.eq("payoutId", payout._id).eq("transferAttempt", payout.transferAttempt ?? 0)).take(claimEvidenceLimit) : [],
      payout.state === "paid" ? ctx.db.query("fundLoans").withIndex("by_payout", (q) => q.eq("payoutId", payout._id)).unique() : null,
      payout.proofId ? ctx.db.get("fundClaimEvidence", payout.proofId) : null,
      readPayoutReviewMode(ctx, payout),
    ]);
    return {
      id: payout._id, state: payout.state, amountPence: payout.amountPence, actualPence: payout.actualPence,
      reviewMode, canVerify: !owner && isTreasurer && canVerifyPayout(reviewMode, payout, actor.userId),
      meetingRecorder, senderMembershipId: meetingRecorder && sender && sender.roles.includes("treasurer") ? sender._id : undefined,
      loanPence: loan?.fundId === fundId ? loan.principalPence : undefined,
      transferDay: payout.transferDay, payee: isTreasurer || meetingRecorder ? payout.payee : undefined,
      bankReference: isTreasurer || meetingRecorder ? payout.bankReference : undefined, proofId: payout.proofId,
      bankTransactionId: isTreasurer || meetingRecorder ? payout.bankTransactionId : undefined,
      recordedProof: proof?.claimId === claim._id && proof.purpose === "transfer" ? { id: proof._id, filename: proof.filename, mimeType: proof.mimeType } : undefined,
      isSender: actor.userId === payout.senderId, canAct: !owner && isTreasurer,
      isRecorder: actor.userId === payout.recordedBy, preparationRevision: payout.preparationRevision ?? 0,
      transferAttempt: payout.transferAttempt ?? 0, transferRevision: payout.transferRevision ?? 0,
      attemptProof: files.map(({ _id: id, filename }) => ({ id, filename })),
      canRecover: !owner && isTreasurer && payout.state === "uncertain" && (!sender || !sender.roles.includes("treasurer")),
    };
  },
});

export const resetPreparation = mutation({
  args: { ...payoutRef, reason: v.string(), onBehalf: v.optional(v.id("fundMemberships")) }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reason, onBehalf }) => {
    const { actor, performer, payout } = await context(ctx, fundId, payoutId, onBehalf);
    if (payout.state !== "prepared") throw new ConvexError("Only a payout awaiting authorisation can be reset.");
    await ctx.db.patch("fundPayouts", payoutId, { state: "reserved", senderId: undefined, payee: undefined, reviewMode: await readPayoutReviewMode(ctx, payout) });
    if (onBehalf) await auditOnBehalf(ctx, fundId, actor.userId, "payoutPreparationResetOnBehalf", payoutId, performer.userId, label(reason));
    else await audit(ctx, fundId, actor.userId, "payoutPreparationReset", payoutId, label(reason));
    return null;
  },
});

export const releaseForReview = mutation({
  args: { ...payoutRef, reason: v.string(), onBehalf: v.optional(v.id("fundMemberships")) }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reason, onBehalf }) => {
    const { actor, performer, payout, claim } = await context(ctx, fundId, payoutId, onBehalf);
    if (payout.state !== "reserved" && payout.state !== "prepared") throw new ConvexError("Resolve the manual transfer before releasing its reservation.");
    const account = await requireAccount(ctx, fundId);
    await changeReserved(ctx, account, -payout.amountPence, Date.now());
    await ctx.db.patch("fundPayouts", payoutId, { state: "released", active: false });
    await ctx.db.patch("fundClaims", claim._id, { payoutId: undefined, status: "submitted" });
    if (onBehalf) await auditOnBehalf(ctx, fundId, actor.userId, "reservationReleasedForReviewOnBehalf", payoutId, performer.userId, label(reason));
    else await audit(ctx, fundId, actor.userId, "reservationReleasedForReview", payoutId, label(reason));
    return null;
  },
});

export const prepare = mutation({
  args: { ...payoutRef, payee: v.string(), expectedReviewMode: v.optional(payoutReviewMode),
    meeting: v.optional(v.object({ sender: v.id("fundMemberships"), checker: v.optional(v.id("fundMemberships")), attested: v.boolean() })) }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, payee, expectedReviewMode, meeting }) => {
    const { actor, performer, payout, claim } = await context(ctx, fundId, payoutId, meeting?.sender);
    const reviewMode = await readPayoutReviewMode(ctx, payout);
    if ((expectedReviewMode ?? defaultPayoutReviewMode) !== reviewMode) {
      throw new ConvexError("Payment checks changed. Review the current setting before preparing this payment.");
    }
    const recipient = label(payee, 1);
    const solo = reviewMode === "oneTreasurer";
    let checker = performer;
    if (meeting) {
      if (!meeting.attested || (!solo && !meeting.checker)) throw new ConvexError("Record the treasurers who checked the actual payment details before sending.");
      if (!solo && meeting.checker) {
        checker = await requireSelectedMember(ctx, fundId, meeting.checker, claim.claimantId, "treasurer");
        if (checker.userId === performer.userId) throw new ConvexError("Choose a different treasurer to check this payment.");
      }
    }
    const ready = solo || Boolean(meeting);
    if (ready && payout.state === "authorised" && payout.authorisedBy === actor.userId && payout.senderId === performer.userId &&
      payout.payee === recipient && payout.authorisedOnBehalfOf === (meeting ? checker.userId : undefined)) return null;
    if (payout.state !== "reserved" && !(payout.state === "prepared" && payout.senderId === performer.userId)) throw new ConvexError("Payout unavailable for preparation.");
    if (ready) {
      await requireSendable(ctx, claim, payout, performer.userId);
    } else {
      const members = await activeFundMembersWithRole(ctx, fundId, "treasurer", 3);
      if (!members.some((member) => member.userId !== payout.claimantId && member.userId !== actor.userId)) {
        throw new ConvexError("Payment on hold until a second independent treasurer is available.");
      }
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: ready ? "authorised" : "prepared", senderId: performer.userId, payee: recipient,
      authorisedBy: ready ? actor.userId : undefined, authorisedOnBehalfOf: meeting ? checker.userId : undefined,
      reviewMode, preparationRevision: (payout.preparationRevision ?? 0) + 1 });
    if (meeting) {
      await auditOnBehalf(ctx, fundId, actor.userId, "payoutPreparedOnBehalf", payoutId, performer.userId);
      await auditOnBehalf(ctx, fundId, actor.userId, "transferAuthorisedOnBehalf", payoutId, checker.userId);
    } else {
      await audit(ctx, fundId, actor.userId, "payoutPrepared", payoutId);
      if (solo) await audit(ctx, fundId, actor.userId, "transferAuthorised", payoutId, "One-treasurer payment check");
    }
    return null;
  },
});

export const authorise = mutation({
  args: { ...payoutRef, reviewedRevision: v.number() }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reviewedRevision }) => {
    const { actor, payout, claim } = await context(ctx, fundId, payoutId);
    if ((payout.preparationRevision ?? 0) !== reviewedRevision) throw new ConvexError("The preparation changed. Review the current payee before authorising.");
    if (payout.state === "authorised" && payout.authorisedBy === actor.userId) return null;
    if (payout.state !== "prepared" || !payout.senderId || payout.senderId === actor.userId) throw new ConvexError("A treasurer who did not prepare the payment must authorise it.");
    await requireSendable(ctx, claim, payout, payout.senderId);
    await ctx.db.patch("fundPayouts", payoutId, { state: "authorised", authorisedBy: actor.userId });
    await audit(ctx, fundId, actor.userId, "transferAuthorised", payoutId);
    return null;
  },
});

export const uncertain = mutation({
  args: { ...payoutRef, reason: v.string(), onBehalf: v.optional(v.id("fundMemberships")) }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reason, onBehalf }) => {
    const { actor, performer, payout } = await context(ctx, fundId, payoutId, onBehalf);
    if (payout.state !== "authorised" && payout.state !== "sent") {
      throw new ConvexError("Transfer unavailable.");
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: "uncertain" });
    if (onBehalf) await auditOnBehalf(ctx, fundId, actor.userId, "transferUncertainOnBehalf", payoutId, performer.userId, label(reason));
    else await audit(ctx, fundId, actor.userId, "transferUncertain", payoutId, label(reason));
    return null;
  },
});

export const resolveNoTransfer = mutation({
  args: { ...payoutRef, reviewedAttempt: v.number(), reviewedRevision: v.number(), reason: v.string(),
    onBehalf: v.optional(v.id("fundMemberships")), confirmedOnBehalf: v.optional(v.boolean()) }, returns: v.null(),
  handler: async (ctx, { fundId, payoutId, reviewedAttempt, reviewedRevision, reason, onBehalf, confirmedOnBehalf }) => {
    const { actor, performer, payout } = await context(ctx, fundId, payoutId, onBehalf);
    if (payout.state !== "uncertain") throw new ConvexError("This transfer is not awaiting a bank check.");
    const reviewMode = await readPayoutReviewMode(ctx, payout);
    if (onBehalf && confirmedOnBehalf !== true) throw new ConvexError("Confirm the selected treasurer checked the bank for this transfer.");
    if (!canVerifyPayout(reviewMode, payout, performer.userId)) {
      throw new ConvexError("A treasurer who did not send or record the transfer must verify the bank before reopening it.");
    }
    const attempt = payout.transferAttempt ?? 0;
    if (attempt !== reviewedAttempt || (payout.transferRevision ?? 0) !== reviewedRevision) {
      throw new ConvexError("The transfer changed. Review the current attempt and check the bank again before reopening it.");
    }
    await archivePayoutMeetingActivity(ctx, payout);
    await ctx.db.patch("fundPayouts", payoutId, { state: "reserved", senderId: undefined, authorisedBy: undefined, authorisedOnBehalfOf: undefined,
      payee: undefined, transferDay: undefined, bankReference: undefined, bankReferenceKey: undefined,
      bankTransactionId: undefined, transferProofDigest: undefined,
      actualPence: undefined, proofId: undefined, recordedBy: undefined, recordedOnBehalfOf: undefined, transferAttempt: attempt + 1, reviewMode });
    if (onBehalf) await auditOnBehalf(ctx, fundId, actor.userId, "bankVerifiedNoTransferOnBehalf", payoutId, performer.userId, label(reason));
    else await audit(ctx, fundId, actor.userId, "bankVerifiedNoTransfer", payoutId, label(reason));
    return null;
  },
});

function contentDigest(proof: Doc<"fundClaimEvidence">) {
  // Evidence deduplication prefixes the file hash with the payout and attempt.
  return proof.digest.slice(proof.digest.lastIndexOf(":") + 1);
}

async function requireDistinctTransfer(ctx: MutationCtx, payout: Doc<"fundPayouts">, digest: string,
  reference: string, transactionId?: string) {
  const { fundId } = payout;
  const [sameTransaction, sameProof, legacy] = await Promise.all([
    transactionId ? ctx.db.query("fundPayouts").withIndex("by_fund_and_bank_transaction", (q) =>
      q.eq("fundId", fundId).eq("bankTransactionId", transactionId)).filter((q) => q.neq(q.field("_id"), payout._id)).first() : null,
    ctx.db.query("fundPayouts").withIndex("by_fund_and_transfer_proof", (q) =>
      q.eq("fundId", fundId).eq("transferProofDigest", digest)).filter((q) => q.neq(q.field("_id"), payout._id)).first(),
    ctx.db.query("fundPayouts").withIndex("by_fund_and_bank_reference", (q) =>
      q.eq("fundId", fundId).eq("bankReferenceKey", bankReferenceKey(reference))).first(),
  ]);
  if (sameTransaction) throw new ConvexError("This bank transaction ID is already recorded for another payment.");
  const priorProof = legacy?._id !== payout._id && legacy?.proofId ? await ctx.db.get("fundClaimEvidence", legacy.proofId) : null;
  if (sameProof || (priorProof && contentDigest(priorProof) === digest)) {
    throw new ConvexError("This file is already used for another payment. Attach proof for this specific transfer.");
  }
}

export const recordTransfer = mutation({
  args: { ...payoutRef, day: v.string(), reference: v.string(), amountPence: v.number(), proofId: v.id("fundClaimEvidence"),
    onBehalf: v.optional(v.id("fundMemberships")), bankTransactionId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { fundId, payoutId, day, reference, amountPence, proofId, onBehalf, bankTransactionId }) => {
    const { actor, performer, payout } = await context(ctx, fundId, payoutId, onBehalf);
    const ref = label(reference, 1);
    const transactionId = bankTransactionId ? bankReferenceKey(label(bankTransactionId, 1)) : undefined;
    if (payout.state === "sent" && payout.transferDay === day && payout.bankReference === ref &&
        payout.actualPence === amountPence && payout.proofId === proofId && payout.bankTransactionId === transactionId &&
        (payout.recordedBy ?? payout.senderId) === actor.userId &&
        payout.recordedOnBehalfOf === (onBehalf ? performer.userId : undefined)) return null;
    const sender = payout.senderId && await getActiveFundMembership(ctx, payout.senderId, fundId);
    const replacement = payout.state === "uncertain" && (!sender || !sender.roles.includes("treasurer"));
    if ((payout.state !== "authorised" && payout.state !== "uncertain") || (payout.senderId !== performer.userId && !replacement)) {
      throw new ConvexError("The designated sender must record the transfer proof.");
    }
    const proof = await ctx.db.get("fundClaimEvidence", proofId);
    if (proof?.claimId !== payout.claimId || proof.purpose !== "transfer" || proof.payoutId !== payoutId ||
        proof.transferAttempt !== (payout.transferAttempt ?? 0)) throw new ConvexError("Attach proof from this transfer attempt.");
    const account = await requireAccount(ctx, fundId);
    if (bankDay(day, Date.now()) < account.openingDay) throw new ConvexError("The transfer date predates the fund's opening balance.");
    pence(amountPence, 1);
    const digest = contentDigest(proof);
    await requireDistinctTransfer(ctx, payout, digest, ref, transactionId);
    await ctx.db.patch("fundPayouts", payoutId, { state: "sent", transferDay: day, bankReference: ref, bankReferenceKey: undefined,
      bankTransactionId: transactionId, transferProofDigest: digest,
      actualPence: amountPence, proofId, recordedBy: actor.userId, recordedOnBehalfOf: onBehalf ? performer.userId : undefined,
      transferRevision: (payout.transferRevision ?? 0) + 1 });
    if (onBehalf) await auditOnBehalf(ctx, fundId, actor.userId, "transferRecordedOnBehalf", payoutId, performer.userId);
    else await audit(ctx, fundId, actor.userId, "transferRecorded", payoutId);
    return null;
  },
});

export const confirm = mutation({
  args: { ...payoutRef, reviewedRevision: v.number(), discrepancyReason: v.optional(v.string()), onBehalf: v.optional(v.id("fundMemberships")),
    confirmedOnBehalf: v.optional(v.boolean()) }, returns: v.id("fundLedgerEntries"),
  handler: async (ctx, { fundId, payoutId, reviewedRevision, discrepancyReason, onBehalf, confirmedOnBehalf }) => {
    const { actor, performer, payout, claim } = await context(ctx, fundId, payoutId, onBehalf);
    if (onBehalf && confirmedOnBehalf !== true) throw new ConvexError("Confirm the selected treasurer checked the bank transfer and its evidence.");
    if (!canVerifyPayout(await readPayoutReviewMode(ctx, payout), payout, performer.userId)) {
      throw new ConvexError("A treasurer who did not send or record the transfer must confirm it.");
    }
    if ((payout.transferRevision ?? 0) !== reviewedRevision) throw new ConvexError("The recorded transfer changed. Review the current transfer before confirming.");
    if (payout.state === "paid" && payout.entryId) return payout.entryId;
    const { transferDay, bankReference, bankReferenceKey, actualPence, proofId } = payout;
    if ((payout.state !== "sent" && payout.state !== "uncertain") || !transferDay || !bankReference || !actualPence || !proofId) {
      throw new ConvexError("Record the actual transfer and attach proof before confirming it.");
    }
    const [account, vote, review] = await Promise.all([
      requireAccount(ctx, fundId), ctx.db.get("fundVotes", payout.voteId), evaluateClaim(ctx, claim, Date.now(), payoutId),
    ]);
    const discrepancy = actualPence !== payout.amountPence || !review || !vote || approvedLimit(review.limits, vote) < actualPence;
    const reason = discrepancy ? label(discrepancyReason ?? "") : undefined;
    const now = Date.now();
    const entryId = await post(ctx, account, { fundId, day: transferDay, cashPence: -actualPence,
      kind: "payout", actorId: actor.userId, reference: bankReference, referenceKey: bankReferenceKey, payoutId, reason });
    await changeReserved(ctx, account, -payout.amountPence, now);
    if (discrepancy) {
      const previousRequiredDay = await requiredBankCheckDay(ctx, account);
      await ctx.db.patch("fundLedgerAccounts", account._id, { bankCheckNeeded: true,
        bankCheckRequiredThrough: previousRequiredDay && previousRequiredDay > transferDay ? previousRequiredDay : transferDay });
      await audit(ctx, fundId, actor.userId, "transferDiscrepancy", payoutId, reason);
    }
    await ctx.db.patch("fundPayouts", payoutId, { state: "paid", active: false, settledDay: transferDay, entryId,
      confirmedBy: actor.userId, confirmedOnBehalfOf: onBehalf ? performer.userId : undefined });
    await ctx.db.patch("fundClaims", claim._id, { status: "paid", holdReason: undefined });
    if (onBehalf) await auditOnBehalf(ctx, fundId, actor.userId, "paymentConfirmedOnBehalf", payoutId, performer.userId);
    if (vote?.loanPence && vote.loanTerms) {
      const principalPence = Math.min(actualPence, vote.loanPence);
      await ctx.db.insert("fundLoans", { fundId, payoutId, borrowerId: payout.claimantId, terms: vote.loanTerms, principalPence,
        outstandingPence: principalPence, plan: vote.loanPlan });
    }
    return entryId;
  },
});
