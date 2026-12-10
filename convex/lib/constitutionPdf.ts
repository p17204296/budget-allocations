"use node";

import pdfmake from "pdfmake/build/pdfmake.js";
import fonts from "pdfmake/build/vfs_fonts.js";
import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import type { Infer } from "convex/values";
import type { agreementRecipient } from "../agreementValidators";
import { formatConstitutionDate, type ConstitutionDocument } from "../constitutionValidators";

pdfmake.addVirtualFileSystem(fonts);
pdfmake.setUrlAccessPolicy(() => false);

export function renderConstitutionPdf(document: ConstitutionDocument, recipient?: Infer<typeof agreementRecipient>) {
  const version = `Version ${document.version} · Effective ${formatConstitutionDate(document.effectiveAt)}`;
  const content: Content[] = recipient ? [
    { text: "Constitution agreement", bold: true, fontSize: 24 },
    { text: document.fundName, fontSize: 15, margin: [0, 4, 0, 20] },
    { text: `Accepted by ${recipient.fullName}`, margin: [0, 0, 0, 6] },
    ...(recipient.verifiedEmail ? [{ text: `Verified email: ${recipient.verifiedEmail}` }] : []),
    { text: `Accepted on ${formatConstitutionDate(recipient.acceptedAt)}`, margin: [0, 0, 0, 6] },
    { text: version, margin: [0, 0, 0, 12] },
    { text: "This records the member’s agreement to the constitution reproduced on the following pages." },
  ] : [];
  content.push(
    { text: "Fund constitution", bold: true, fontSize: 24, pageBreak: recipient ? "before" : undefined },
    { text: document.fundName, fontSize: 15, margin: [0, 4, 0, 8] },
    { text: version, margin: [0, 0, 0, 20] },
    { text: "In plain English", bold: true, fontSize: 14, margin: [0, 0, 0, 6] },
    { text: document.summary, margin: [0, 0, 0, 16] },
    { text: "Full constitution", bold: true, fontSize: 14, margin: [0, 0, 0, 6] },
    { text: document.text },
  );
  const definition: TDocumentDefinitions = {
    pageSize: "A4",
    pageMargins: [50, 48, 50, 50],
    info: { title: `${document.fundName} constitution${recipient ? " agreement" : ""}, version ${document.version}` },
    defaultStyle: { font: "Roboto", fontSize: 11, lineHeight: 1.22, color: "#17382f" },
    content,
    footer: (page, pageCount) => ({
      text: `${page} / ${pageCount}`,
      fontSize: 9,
      alignment: "right",
      margin: [50, 12, 50, 0],
    }),
  };
  return pdfmake.createPdf(definition).getBuffer();
}
