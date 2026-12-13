"use node";

import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { renderConstitutionPdf } from "./constitutionPdf";

export const agreementPdfRenderer = 1;

export async function storedAgreementPdf(
  ctx: ActionCtx,
  acceptanceId: Id<"constitutionAcceptances">,
): Promise<{ filename: string; content: Buffer }> {
  const source = await ctx.runQuery(internal.fundAgreements.pdfSource, { acceptanceId });
  if (!source) throw new ConvexError("Agreement unavailable.");
  let storageId = source.storageId;
  if (!storageId || source.renderer !== agreementPdfRenderer) {
    const bytes = Uint8Array.from(await renderConstitutionPdf(source.document, source.recipient));
    const uploadedId = await ctx.storage.store(new Blob([bytes], { type: "application/pdf" }));
    storageId = await ctx.runMutation(internal.fundAgreements.attachPdf, {
      acceptanceId, storageId: uploadedId, renderer: agreementPdfRenderer,
    });
    if (storageId !== uploadedId) await ctx.storage.delete(uploadedId);
  }
  const file = await ctx.storage.get(storageId);
  if (!file) throw new ConvexError("The stored agreement PDF is unavailable.");
  return { filename: `fund-agreement-v${source.document.version}.pdf`, content: Buffer.from(await file.arrayBuffer()) };
}
