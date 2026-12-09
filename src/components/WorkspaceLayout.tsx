import type { ReactNode } from "react";
import { Icon, type IconName } from "./ui";

export type WorkspaceTab<Id extends string> = { id: Id; label: string; icon: IconName; mobileLabel?: string };

export function WorkspaceLayout<Id extends string>({ tabs, activeTab, label, onTabChange, tabHref, contentKey, children }: {
  tabs: readonly WorkspaceTab<Id>[];
  activeTab: Id;
  label: string;
  onTabChange: (id: Id) => void;
  tabHref?: (id: Id) => string;
  contentKey: string;
  children: ReactNode;
}) {
  function renderTabs(mobile = false) {
    return tabs.map((tab) => {
      const current = activeTab === tab.id;
      const label = mobile ? tab.mobileLabel ?? tab.label : tab.label;
      const state = { className: current ? "active" : "", "aria-current": current ? "page" as const : undefined };
      const content = <><Icon name={tab.icon} /><span>{label}</span></>;
      return tabHref
        ? <a key={tab.id} {...state} href={tabHref(tab.id)} onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onTabChange(tab.id);
        }}>{content}</a>
        : <button key={tab.id} {...state} type="button" onClick={() => onTabChange(tab.id)}>{content}</button>;
    });
  }

  return <div className="planner-shell">
    <nav className="desktop-nav" aria-label={label}>{renderTabs()}</nav>
    <div className="planner-content" key={contentKey}>{children}</div>
    <nav className="mobile-nav" aria-label={label} style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
      {renderTabs(true)}
    </nav>
  </div>;
}
