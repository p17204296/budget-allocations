import { getCurrencySymbol } from "../lib/currency";
import type { ReactNode } from "react";
import { Card, Icon, type IconName } from "./ui";

interface SummaryDashboardProps {
  totalIncome: number;
  totalEssentials: number;
  totalSavings: number;
  totalOutgoings: number;
  netTotal: number;
  currency: string;
  heading: "h1" | "h2";
}

export function SummaryCard({ icon, title, label, value, negative, status, children, heading = "h2" }: {
  icon: IconName;
  title: string;
  label: string;
  value: string;
  negative?: boolean;
  status?: { text: string; needsAttention: boolean };
  children: ReactNode;
  heading?: "h1" | "h2";
}) {
  const Heading = heading;
  return <Card className="summary-card">
    <div className="summary-hero">
      <div className="summary-kicker"><span><Icon name={icon} /></span>{title}</div>
      <p>{label}</p>
      <Heading className={negative ? "negative" : ""}>{value}</Heading>
      {status && <div className={`balance-status ${status.needsAttention ? "over" : "on-track"}`}><span />{status.text}</div>}
    </div>
    <div className="summary-breakdown">{children}</div>
  </Card>;
}

export function SummaryDashboard({ totalIncome, totalEssentials, totalSavings, totalOutgoings, netTotal, currency, heading }: SummaryDashboardProps) {
  const symbol = getCurrencySymbol(currency);
  const essentialPercent = totalIncome > 0 ? (totalEssentials / totalIncome) * 100 : 0;
  const savingsPercent = totalIncome > 0 ? (totalSavings / totalIncome) * 100 : 0;
  const usedPercent = Math.min(100, essentialPercent + savingsPercent);

  return (
    <SummaryCard icon="wallet" title="Monthly position" label="Available after your plan" heading={heading} negative={netTotal < 0}
      value={`${netTotal < 0 ? "−" : ""}${symbol}${Math.abs(netTotal).toLocaleString()}`}
      status={{ needsAttention: netTotal < 0, text: netTotal < 0 ? "Budget needs attention" : "You’re within budget" }}>
        <div className="summary-row"><span>Monthly income</span><strong>{symbol}{totalIncome.toLocaleString()}</strong></div>
        <div className="summary-row"><span>Total allocated</span><strong>{symbol}{totalOutgoings.toLocaleString()}</strong></div>
        <div className="allocation-meter" aria-label={`${usedPercent.toFixed(0)} percent of income allocated`}>
          <div className="meter-track"><span className="meter-essential" style={{ width: `${Math.min(100, essentialPercent)}%` }} /><span className="meter-saving" style={{ width: `${Math.min(100 - Math.min(100, essentialPercent), savingsPercent)}%` }} /></div>
          <div className="meter-label"><span>{usedPercent.toFixed(0)}% allocated</span><span>{Math.max(0, 100 - usedPercent).toFixed(0)}% free</span></div>
        </div>
        <div className="summary-legend">
          <div><span className="legend-dot essential"/><p>Essentials</p><strong>{symbol}{totalEssentials.toLocaleString()}</strong></div>
          <div><span className="legend-dot saving"/><p>Savings</p><strong>{symbol}{totalSavings.toLocaleString()}</strong></div>
        </div>
    </SummaryCard>
  );
}
