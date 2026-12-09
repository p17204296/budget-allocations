"use node";

import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action } from "./_generated/server";
import { claimEvidencePurpose, claimEvidenceType, claimRef, type ClaimEvidenceType } from "./claimValidators";
import { claimEvidenceMaxMb } from "./lib/claimEvidenceLimit";

function fileType(bytes: Uint8Array): ClaimEvidenceType | null {
  const startsWith = (signature: number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  return null;
}

const extension = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" } satisfies Record<ClaimEvidenceType, string>;

export const upload = action({
  args: { ...claimRef, filename: v.string(), bytes: v.bytes(), purpose: claimEvidencePurpose }, returns: v.id("fundClaimEvidence"),
  handler: async (ctx, { bytes, filename, ...args }): Promise<Id<"fundClaimEvidence">> => {
    const scope = await ctx.runQuery(internal.fundClaims.canAttach, args);
    if (!scope) throw new ConvexError("Claim unavailable for uploads.");
    const mimeType = fileType(new Uint8Array(bytes));
    const maxMb = claimEvidenceMaxMb();
    if (!mimeType || bytes.byteLength > maxMb * 1024 * 1024) throw new ConvexError(`Choose a PDF, JPEG or PNG of up to ${maxMb} MB.`);
    const safeName = [...filename.replace(/[\\/\u0000-\u001f\u007f]/g, "").replace(/\.[a-z0-9]+$/i, "").trim()].slice(0, 100).join("");
    const digest = createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
    const storageId = await ctx.storage.store(new Blob([bytes], { type: mimeType }));
    try {
      return await ctx.runMutation(internal.fundClaims.linkEvidence, {
        ...args, scope, storageId, mimeType, digest, filename: `${safeName || "evidence"}.${extension[mimeType]}`,
      });
    } catch (error) {
      await ctx.runMutation(internal.fundClaims.releaseUnlinkedEvidence, { storageId });
      throw error;
    }
  },
});

export const download = action({
  args: { ...claimRef, evidenceId: v.id("fundClaimEvidence") },
  returns: v.object({ filename: v.string(), mimeType: claimEvidenceType, base64: v.string() }),
  handler: async (ctx, args): Promise<{ filename: string; mimeType: ClaimEvidenceType; base64: string }> => {
    const file = await ctx.runQuery(internal.fundClaims.privateEvidence, args);
    if (!file) throw new ConvexError("File unavailable.");
    const blob = await ctx.storage.get(file.storageId);
    if (!blob || !await ctx.runQuery(internal.fundClaims.privateEvidence, args)) throw new ConvexError("File unavailable.");
    return { filename: file.filename, mimeType: file.mimeType, base64: Buffer.from(await blob.arrayBuffer()).toString("base64") };
  },
});
