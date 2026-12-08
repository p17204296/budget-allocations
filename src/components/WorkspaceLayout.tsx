import type { ReactNode } from "react";
import { Icon, type IconName } from "./ui";

export type WorkspaceTab<Id extends string> = { id: Id; label: string; icon: IconName };

export function WorkspaceLayout<Id extends string>({ tabs, activeTab, label, onTabChange, contentKey, children }: {
  tabs: readonly WorkspaceTab<Id>[];
  activeTab: Id;
  label: string;
  onTabChange: (id: Id) => void;
  contentKey: string;
  children: ReactNode;
}) {
  function renderTabs() {
    return tabs.map((tab) => (
      <button key={tab.id} type="button" onClick={() => onTabChange(tab.id)}
        className={activeTab === tab.id ? "active" : ""} aria-current={activeTab === tab.id ? "page" : undefined}>
        <Icon name={tab.icon} /><span>{tab.label}</span>
      </button>
    ));
  }

  return <div className="planner-shell">
    <nav className="desktop-nav" aria-label={label}>{renderTabs()}</nav>
    <div className="planner-content" key={contentKey}>{children}</div>
    <nav className="mobile-nav" aria-label={label} style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
      {renderTabs()}
    </nav>
  </div>;
}
