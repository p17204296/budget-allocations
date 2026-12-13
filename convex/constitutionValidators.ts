import { v, type Infer } from "convex/values";
import { constitutionRules } from "./constitutionRules";

export const constitutionDocument = v.object({
  id: v.id("constitutionVersions"),
  version: v.number(),
  fundName: v.string(),
  summary: v.string(),
  text: v.string(),
  effectiveAt: v.number(),
  rules: v.optional(constitutionRules),
});

export const constitutionSource = v.union(
  v.object({ kind: v.literal("invitation"), token: v.string() }),
  v.object({ kind: v.literal("invitation"), invitationId: v.string() }),
  v.object({ kind: v.literal("member"), fundId: v.id("funds") }),
  v.object({ kind: v.literal("reactivation"), fundId: v.id("funds") }),
);

export type ConstitutionDocument = Infer<typeof constitutionDocument>;
export type ConstitutionSource = Infer<typeof constitutionSource>;

export const constitutionEffectiveDate = v.union(
  v.object({ kind: v.literal("immediate") }),
  v.object({ kind: v.literal("date"), day: v.string() }),
);

export const MAX_CONSTITUTION_SUMMARY = 4_000;
export const MAX_CONSTITUTION_TEXT = 200_000;
export const MAX_CONSTITUTION_CHANGES = 2_000;

export const constitutionDraftFields = v.object({
  summary: v.string(), text: v.string(), changes: v.string(),
  effective: constitutionEffectiveDate, rules: constitutionRules, requiresAgreement: v.boolean(),
});

const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "Europe/London" });

export function formatConstitutionDate(timestamp: number) {
  return date.format(timestamp);
}
