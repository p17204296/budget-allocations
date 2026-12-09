import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { fundMemberDisplayName } from "./constitutionConsent";
import { audit } from "./fundLedger";

export async function auditOnBehalf(ctx: MutationCtx, fundId: Id<"funds">, actor: Id<"users">, action: string,
  resource: string, subject: Id<"users">, detail?: string) {
  const name = await fundMemberDisplayName(ctx, fundId, subject) ?? "fund member";
  await audit(ctx, fundId, actor, action, resource, detail ? `On behalf of ${name}. ${detail}` : `On behalf of ${name}.`);
}
