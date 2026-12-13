"use node";

import pdfmake from "pdfmake/build/pdfmake.js";
import fonts from "pdfmake/build/vfs_fonts.js";
import type { Content, ContentStack, ContentText, TDocumentDefinitions } from "pdfmake/interfaces";
import type { Infer } from "convex/values";
import type { agreementRecipient } from "../agreementValidators";
import { constitutionBody, constitutionRuleReference, spendingTierLabels, type ConstitutionRules } from "../constitutionRules";
import { formatConstitutionDate, type ConstitutionDocument } from "../constitutionValidators";
import { pdfMarkdown, pdfRulesTable } from "./constitutionMarkdownPdf";

pdfmake.addVirtualFileSystem(fonts);
pdfmake.setUrlAccessPolicy(() => false);

function ruleFacts(title: string, rows: { label: string; value: string }[], note?: string): ContentStack {
  return {
    unbreakable: true,
    stack: [
      { text: title, bold: true, fontSize: 12, margin: [0, 8, 0, 4] },
      ...rows.map(({ label, value }): Content => ({ text: [{ text: `${label}  `, bold: true }, value], margin: [0, 0, 0, 3] })),
      ...(note ? [{ text: note }] : []),
    ],
  };
}

function pdfRuleReference(rules: ConstitutionRules): Content[] {
  const reference = constitutionRuleReference(rules);
  const currencyCell = (text: string): ContentText => ({ text, alignment: "right" });
  return [
    { unbreakable: true, stack: [
      { text: "Rules used by the app", fontSize: 16, bold: true, margin: [0, 10, 0, 4] },
      ...ruleFacts("Contributions and savings", reference.savings).stack,
    ] },
    ruleFacts("How much the fund can pay", reference.support),
    ruleFacts("How the family votes", reference.voting.map(({ amount, approval }) => ({ label: amount, value: approval })), reference.votingTime),
    ruleFacts("Checks and exceptions", reference.safeguards),
    { text: spendingTierLabels.title, bold: true, fontSize: 12, margin: [0, 8, 0, 4] },
    { text: spendingTierLabels.explanation, margin: [0, 0, 0, 5] },
    pdfRulesTable(reference.tierHeaders.map(currencyCell), reference.tiers.map((row) => row.map(currencyCell))),
  ];
}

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
    ...pdfMarkdown(document.summary),
    { text: "Full constitution", bold: true, fontSize: 14, margin: [0, 8, 0, 6] },
    ...pdfMarkdown(constitutionBody(document.text, document.rules)),
    ...(document.rules ? pdfRuleReference(document.rules) : []),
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
