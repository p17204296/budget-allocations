const defaultMaxMb = 4;
const maxActionMb = 5;

export function claimEvidenceMaxMb() {
  const configured = Number(process.env.FUND_CLAIM_EVIDENCE_MAX_MB);
  return Number.isInteger(configured) && configured >= 1 && configured <= maxActionMb ? configured : defaultMaxMb;
}
