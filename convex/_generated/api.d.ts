/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ResendOTPPasswordReset from "../ResendOTPPasswordReset.js";
import type * as admin from "../admin.js";
import type * as agreementValidators from "../agreementValidators.js";
import type * as auth from "../auth.js";
import type * as budget from "../budget.js";
import type * as claimValidators from "../claimValidators.js";
import type * as cleanup from "../cleanup.js";
import type * as constitutionRules from "../constitutionRules.js";
import type * as constitutionValidators from "../constitutionValidators.js";
import type * as crons from "../crons.js";
import type * as eventValidators from "../eventValidators.js";
import type * as events from "../events.js";
import type * as feedback from "../feedback.js";
import type * as feedbackValidators from "../feedbackValidators.js";
import type * as fundAgreementDelivery from "../fundAgreementDelivery.js";
import type * as fundAgreementQueue from "../fundAgreementQueue.js";
import type * as fundAgreements from "../fundAgreements.js";
import type * as fundClaimFiles from "../fundClaimFiles.js";
import type * as fundClaims from "../fundClaims.js";
import type * as fundConstitution from "../fundConstitution.js";
import type * as fundConstitutionAdmin from "../fundConstitutionAdmin.js";
import type * as fundConstitutionPdf from "../fundConstitutionPdf.js";
import type * as fundContributionScheduler from "../fundContributionScheduler.js";
import type * as fundContributions from "../fundContributions.js";
import type * as fundDashboard from "../fundDashboard.js";
import type * as fundDecisionValidators from "../fundDecisionValidators.js";
import type * as fundDocumentFiles from "../fundDocumentFiles.js";
import type * as fundDocuments from "../fundDocuments.js";
import type * as fundInvitations from "../fundInvitations.js";
import type * as fundInviteEmail from "../fundInviteEmail.js";
import type * as fundLedger from "../fundLedger.js";
import type * as fundLoans from "../fundLoans.js";
import type * as fundMembership from "../fundMembership.js";
import type * as fundPayouts from "../fundPayouts.js";
import type * as fundReportDelivery from "../fundReportDelivery.js";
import type * as fundReports from "../fundReports.js";
import type * as fundValidators from "../fundValidators.js";
import type * as fundVotes from "../fundVotes.js";
import type * as http from "../http.js";
import type * as lib_admin from "../lib/admin.js";
import type * as lib_agreementDelivery from "../lib/agreementDelivery.js";
import type * as lib_claimAccess from "../lib/claimAccess.js";
import type * as lib_claimEvidenceLimit from "../lib/claimEvidenceLimit.js";
import type * as lib_constitutionConsent from "../lib/constitutionConsent.js";
import type * as lib_constitutionMarkdownPdf from "../lib/constitutionMarkdownPdf.js";
import type * as lib_constitutionPdf from "../lib/constitutionPdf.js";
import type * as lib_contributionSchedule from "../lib/contributionSchedule.js";
import type * as lib_fundAccess from "../lib/fundAccess.js";
import type * as lib_fundEligibility from "../lib/fundEligibility.js";
import type * as lib_fundInviteAccess from "../lib/fundInviteAccess.js";
import type * as lib_fundInviteSecrets from "../lib/fundInviteSecrets.js";
import type * as lib_fundLedger from "../lib/fundLedger.js";
import type * as lib_fundMailRouting from "../lib/fundMailRouting.js";
import type * as lib_fundVoting from "../lib/fundVoting.js";
import type * as lib_londonCalendar from "../lib/londonCalendar.js";
import type * as lib_publishConstitution from "../lib/publishConstitution.js";
import type * as lib_storedAgreementPdf from "../lib/storedAgreementPdf.js";
import type * as lib_workspaceSettings from "../lib/workspaceSettings.js";
import type * as router from "../router.js";
import type * as scenarioValidators from "../scenarioValidators.js";
import type * as scenarios from "../scenarios.js";
import type * as settings from "../settings.js";
import type * as workspaceValidators from "../workspaceValidators.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  ResendOTPPasswordReset: typeof ResendOTPPasswordReset;
  admin: typeof admin;
  agreementValidators: typeof agreementValidators;
  auth: typeof auth;
  budget: typeof budget;
  claimValidators: typeof claimValidators;
  cleanup: typeof cleanup;
  constitutionRules: typeof constitutionRules;
  constitutionValidators: typeof constitutionValidators;
  crons: typeof crons;
  eventValidators: typeof eventValidators;
  events: typeof events;
  feedback: typeof feedback;
  feedbackValidators: typeof feedbackValidators;
  fundAgreementDelivery: typeof fundAgreementDelivery;
  fundAgreementQueue: typeof fundAgreementQueue;
  fundAgreements: typeof fundAgreements;
  fundClaimFiles: typeof fundClaimFiles;
  fundClaims: typeof fundClaims;
  fundConstitution: typeof fundConstitution;
  fundConstitutionAdmin: typeof fundConstitutionAdmin;
  fundConstitutionPdf: typeof fundConstitutionPdf;
  fundContributionScheduler: typeof fundContributionScheduler;
  fundContributions: typeof fundContributions;
  fundDashboard: typeof fundDashboard;
  fundDecisionValidators: typeof fundDecisionValidators;
  fundDocumentFiles: typeof fundDocumentFiles;
  fundDocuments: typeof fundDocuments;
  fundInvitations: typeof fundInvitations;
  fundInviteEmail: typeof fundInviteEmail;
  fundLedger: typeof fundLedger;
  fundLoans: typeof fundLoans;
  fundMembership: typeof fundMembership;
  fundPayouts: typeof fundPayouts;
  fundReportDelivery: typeof fundReportDelivery;
  fundReports: typeof fundReports;
  fundValidators: typeof fundValidators;
  fundVotes: typeof fundVotes;
  http: typeof http;
  "lib/admin": typeof lib_admin;
  "lib/agreementDelivery": typeof lib_agreementDelivery;
  "lib/claimAccess": typeof lib_claimAccess;
  "lib/claimEvidenceLimit": typeof lib_claimEvidenceLimit;
  "lib/constitutionConsent": typeof lib_constitutionConsent;
  "lib/constitutionMarkdownPdf": typeof lib_constitutionMarkdownPdf;
  "lib/constitutionPdf": typeof lib_constitutionPdf;
  "lib/contributionSchedule": typeof lib_contributionSchedule;
  "lib/fundAccess": typeof lib_fundAccess;
  "lib/fundEligibility": typeof lib_fundEligibility;
  "lib/fundInviteAccess": typeof lib_fundInviteAccess;
  "lib/fundInviteSecrets": typeof lib_fundInviteSecrets;
  "lib/fundLedger": typeof lib_fundLedger;
  "lib/fundMailRouting": typeof lib_fundMailRouting;
  "lib/fundVoting": typeof lib_fundVoting;
  "lib/londonCalendar": typeof lib_londonCalendar;
  "lib/publishConstitution": typeof lib_publishConstitution;
  "lib/storedAgreementPdf": typeof lib_storedAgreementPdf;
  "lib/workspaceSettings": typeof lib_workspaceSettings;
  router: typeof router;
  scenarioValidators: typeof scenarioValidators;
  scenarios: typeof scenarios;
  settings: typeof settings;
  workspaceValidators: typeof workspaceValidators;
  workspaces: typeof workspaces;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
