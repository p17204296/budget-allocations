"use node";

import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { constitutionSource } from "./constitutionValidators";
import { renderConstitutionPdf } from "./lib/constitutionPdf";
import { storedAgreementPdf } from "./lib/storedAgreementPdf";

export const download = action({
  args: { source: constitutionSource, versionId: v.id("constitutionVersions") },
  returns: v.object({ filename: v.string(), base64: v.string() }),
  handler: async (ctx, args): Promise<{ filename: string; base64: string }> => {
    const document = await ctx.runQuery(internal.fundConstitution.pdfSource, args);
    if (!document) throw new ConvexError("This version is unavailable. Open the current constitution and try again.");
    const base64 = (await renderConstitutionPdf(document)).toString("base64");
    return { filename: `fund-constitution-v${document.version}.pdf`, base64 };
  },
});

export const downloadAgreement = action({
  args: { fundId: v.id("funds"), acceptanceId: v.id("constitutionAcceptances") },
  returns: v.object({ filename: v.string(), base64: v.string() }),
  handler: async (ctx, args): Promise<{ filename: string; base64: string }> => {
    if (!await ctx.runQuery(internal.fundAgreements.checkPreviewAccess, args)) throw new ConvexError("Agreement unavailable.");
    const { filename, content } = await storedAgreementPdf(ctx, args.acceptanceId);
    if (!await ctx.runQuery(internal.fundAgreements.checkPreviewAccess, args)) throw new ConvexError("Agreement unavailable.");
    return { filename, base64: content.toString("base64") };
  },
});
