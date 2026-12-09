"use node";

import { ConvexError, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action } from "./_generated/server";
import { fundDocumentMaxMb } from "./lib/claimEvidenceLimit";

const maxBytes = fundDocumentMaxMb * 1024 * 1024;

export const upload = action({
  args: { fundId: v.id("funds"), title: v.string(), filename: v.string(), pdf: v.bytes() },
  returns: v.id("fundDocuments"),
  handler: async (ctx, { fundId, title, filename, pdf }): Promise<Id<"fundDocuments">> => {
    if (!await ctx.runQuery(api.fundMembership.canManage, { fundId })) throw new ConvexError("Fund administrator access required.");
    title = title.trim();
    if (!title || title.length > 150) throw new ConvexError("Enter a document title of up to 150 characters.");
    if (pdf.byteLength > maxBytes || new TextDecoder().decode(pdf.slice(0, 5)) !== "%PDF-") {
      throw new ConvexError(`Choose a PDF of up to ${fundDocumentMaxMb} MB.`);
    }
    if (filename.length > 255) throw new ConvexError("Choose a file name of up to 255 characters.");
    const safeName = [...filename.replace(/[\\/\u0000-\u001f\u007f]/g, "").replace(/\.pdf$/i, "").trim()].slice(0, 110).join("");
    const storageId = await ctx.storage.store(new Blob([pdf], { type: "application/pdf" }));
    try {
      return await ctx.runMutation(internal.fundDocuments.linkFile, {
        fundId, storageId, title, filename: `${safeName || "fund-document"}.pdf`,
      });
    } catch (error) {
      await ctx.runMutation(internal.fundDocuments.releaseUnlinkedFile, { storageId });
      throw error;
    }
  },
});

export const download = action({
  args: { fundId: v.id("funds"), id: v.id("fundDocuments") },
  returns: v.object({ filename: v.string(), base64: v.string() }),
  handler: async (ctx, args): Promise<{ filename: string; base64: string }> => {
    const file = await ctx.runQuery(internal.fundDocuments.privateFile, args);
    if (!file) throw new ConvexError("Document unavailable.");
    const blob = await ctx.storage.get(file.storageId);
    if (!blob || !await ctx.runQuery(internal.fundDocuments.privateFile, args)) throw new ConvexError("Document unavailable.");
    return { filename: file.filename, base64: Buffer.from(await blob.arrayBuffer()).toString("base64") };
  },
});
