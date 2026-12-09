const defaultMaxMb = 4;
const maxActionMb = 4;
export const fundDocumentMaxMb = maxActionMb;

export function claimEvidenceMaxMb() {
  const configured = Number(process.env.FUND_CLAIM_EVIDENCE_MAX_MB);
  return Number.isInteger(configured) && configured >= 1 && configured <= maxActionMb ? configured : defaultMaxMb;
}
