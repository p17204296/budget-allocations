import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { Workspace } from "../../convex/workspaceValidators";
import { budgetName, budgetWorkspace, workspaceKey, type Fund } from "../lib/workspaces";
import { Icon } from "./ui";

function getChoices(funds: Fund[]) {
  return [
    { workspace: budgetWorkspace, name: budgetName, description: "Your personal budget" },
    ...funds.map((fund) => ({
      workspace: { kind: "fund" as const, fundId: fund.fundId },
      name: fund.name,
      description: "The shared family savings pot",
    })),
  ];
}

function WorkspaceChoices({ funds, current, onChoose, disabled }: {
  funds: Fund[];
  current?: Workspace;
  onChoose: (workspace: Workspace) => void;
  disabled: boolean;
}) {
  return (
    <ul className="workspace-choices">
      {getChoices(funds).map(({ workspace, name, description }) => {
        const key = workspaceKey(workspace);
        const selected = current && key === workspaceKey(current);
        return (
          <li key={key}>
            <button
              type="button"
              className="workspace-choice"
              aria-current={selected ? "true" : undefined}
              disabled={disabled}
              onClick={() => onChoose(workspace)}
            >
              <span className="workspace-choice-icon"><Icon name={workspace.kind === "budget" ? "overview" : "people"} /></span>
              <span className="workspace-choice-text">
                <strong>{name}</strong>
                <span>{selected ? "Current workspace" : description}</span>
              </span>
              <Icon name={selected ? "check" : "chevron"} className="workspace-choice-indicator" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function WorkspaceChooser({ funds, onChoose, disabled }: {
  funds: Fund[];
  onChoose: (workspace: Workspace) => void;
  disabled: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <section className="workspace-entry" aria-labelledby="workspace-entry-title">
      <h1 id="workspace-entry-title" ref={heading} tabIndex={-1}>Choose a workspace</h1>
      <p>You can switch any time from the top of either dashboard.</p>
      <WorkspaceChoices funds={funds} onChoose={onChoose} disabled={disabled} />
    </section>
  );
}

function trapDialogFocus(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab") return;
  const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    "button:not(:disabled), summary, details[open] input:checked",
  )).filter((control) => control.getClientRects().length > 0);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}

export function WorkspaceSwitcher({ fund, funds, openingWorkspace, onChoose, onSetOpening, disabled, trigger }: {
  fund: Fund | null;
  funds: Fund[];
  openingWorkspace: Workspace | null;
  onChoose: (workspace: Workspace) => void;
  onSetOpening: (workspace: Workspace | null) => void;
  disabled: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const name = fund?.name ?? budgetName;
  const current: Workspace = fund ? { kind: "fund", fundId: fund.fundId } : budgetWorkspace;
  const choices = [{ workspace: null, name: "Last opened" }, ...getChoices(funds)];
  const selected = choices.find((choice) => workspaceKey(choice.workspace) === workspaceKey(openingWorkspace));
  const preference = selected ? openingWorkspace : null;

  function close() {
    dialog.current?.close();
    trigger.current?.focus();
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="brand-lockup workspace-trigger"
        aria-label={`${name}, switch workspace`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="workspace-switcher"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <img src="/budget-allocations-logo.png" alt="" className="brand-logo" />
        <strong className={fund ? "workspace-trigger-full" : undefined}>{name}</strong>
        {fund && <strong className="workspace-trigger-short">{fund.shortName}</strong>}
        <Icon name="chevron" className="workspace-trigger-chevron" />
      </button>
      <dialog
        ref={dialog}
        id="workspace-switcher"
        className="workspace-dialog"
        aria-labelledby="workspace-switcher-title"
        onClose={() => { setOpen(false); trigger.current?.focus(); }}
        onClick={(event) => { if (event.target === event.currentTarget) close(); }}
        onKeyDown={trapDialogFocus}
      >
        <div className="workspace-dialog-body">
          <div className="workspace-dialog-heading">
            <h2 id="workspace-switcher-title">Switch workspace</h2>
            <button type="button" className="workspace-close" aria-label="Close workspace switcher" onClick={close}><Icon name="close" /></button>
          </div>
          <WorkspaceChoices
            funds={funds}
            current={current}
            disabled={disabled}
            onChoose={(workspace) => {
              close();
              if (workspaceKey(workspace) !== workspaceKey(current)) onChoose(workspace);
            }}
          />
          <details className="workspace-preference">
            <summary>
              <span className="workspace-choice-text">
                <strong>Open after sign-in</strong>
                <span>{selected?.name ?? "Last opened"}</span>
              </span>
              <Icon name="chevron" className="workspace-choice-indicator" />
            </summary>
            <fieldset>
              <legend className="sr-only">Open after sign-in</legend>
              {choices.map(({ workspace, name: label }) => (
                <label key={workspaceKey(workspace)}>
                  <input
                    type="radio"
                    name="opening-workspace"
                    checked={workspaceKey(workspace) === workspaceKey(preference)}
                    onChange={() => onSetOpening(workspace)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          </details>
        </div>
      </dialog>
    </>
  );
}
