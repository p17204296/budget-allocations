import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { proposedFundRules, unanimousOverrideOptions } from "../../convex/constitutionRules";
import { useManualFormPending } from "./FloatingSave";
import { SaveForm } from "./SaveForm";
import { PageHeader, SectionCard } from "./ui";

type Editor = NonNullable<FunctionReturnType<typeof api.fundConstitutionAdmin.editor>>;
type Draft = NonNullable<Editor["draft"]>;

const moneyFields = [
  { key: "monthlyContributionPence", label: "Monthly contribution (£)" },
  { key: "savingsGoalPence", label: "Savings goal (£)" },
  { key: "rollingCapPence", label: "Per-member rolling limit (£)" },
  { key: "majorityThroughPence", label: "Majority applies up to (£)" },
  { key: "supermajorityThroughPence", label: "Supermajority applies up to (£)" },
] as const;

const numberFields = [
  { key: "waitingMonths", label: "Initial saving period (months)", min: 0, max: undefined },
  { key: "rollingMonths", label: "Rolling limit period (months)", min: 1, max: undefined },
  { key: "costSharePercent", label: "Maximum share of cost (%)", min: 0, max: 100 },
  { key: "supermajorityPercent", label: "Supermajority (%)", min: 51, max: 100 },
  { key: "ballotDays", label: "Voting window (days)", min: 1, max: 365 },
  { key: "bankCheckDays", label: "Maximum bank check age (days)", min: 1, max: 365 },
] as const;

function message(error: unknown) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data :
    error instanceof Error ? error.message : "The change couldn’t be completed. Try again.";
}

function readDraft(form: HTMLFormElement, tiers: number): Draft["data"] {
  const fields = new FormData(form);
  const text = (key: string) => {
    const value = fields.get(key);
    return typeof value === "string" ? value : "";
  };
  const integer = (key: string) => {
    const value = text(key);
    const number = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number)) throw new Error("Enter whole numbers for months and percentages.");
    return number;
  };
  const pence = (key: string) => {
    const value = text(key);
    if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error("Enter amounts in pounds with up to two decimal places.");
    const [pounds, decimals = ""] = value.split(".");
    const total = Number(pounds) * 100 + Number(decimals.padEnd(2, "0"));
    if (!Number.isSafeInteger(total)) throw new Error("Enter an amount within the supported range.");
    return total;
  };
  return {
    summary: text("summary"), text: text("constitution"), changes: text("changes"),
    effective: text("effective") === "date" ? { kind: "date", day: text("day") } : { kind: "immediate" },
    requiresAgreement: fields.has("requiresAgreement"),
    rules: {
      monthlyContributionPence: pence("monthlyContributionPence"), savingsGoalPence: pence("savingsGoalPence"),
      rollingCapPence: pence("rollingCapPence"), majorityThroughPence: pence("majorityThroughPence"),
      supermajorityThroughPence: pence("supermajorityThroughPence"),
      waitingMonths: integer("waitingMonths"), rollingMonths: integer("rollingMonths"),
      costSharePercent: integer("costSharePercent"), supermajorityPercent: integer("supermajorityPercent"),
      ballotDays: integer("ballotDays"), bankCheckDays: integer("bankCheckDays"),
      allowEarlyException: fields.has("earlyException"), allowLoans: fields.has("allowLoans"),
      unanimousOverrides: { costShare: fields.has("costShare"), eventCap: fields.has("eventCap"), memberCap: fields.has("memberCap") },
      tiers: Array.from({ length: tiers }, (_, index) => ({
        startsAtPence: pence(`tier-start-${index}`), capPence: pence(`tier-cap-${index}`), reservePence: pence(`tier-reserve-${index}`),
      })),
    },
  };
}

function DraftFields({ initial, busy, onSave }: {
  initial: Draft["data"]; busy: boolean; onSave: (form: HTMLFormElement, tiers: number) => void;
}) {
  const [scheduled, setScheduled] = useState(initial.effective.kind === "date");
  const [tiers, setTiers] = useState(initial.rules.tiers.length);
  return (
    <SectionCard title="Draft version">
      <SaveForm className="fund-form" saveTitle="Draft fund rules" saveLabel="Save draft" saving={busy} inert={busy}
        onSubmit={(event) => { event.preventDefault(); onSave(event.currentTarget, tiers); }}>
        <label>Plain-English summary
          <textarea className="form-input" name="summary" rows={3} maxLength={4000} defaultValue={initial.summary} />
        </label>
        <label>Full rules (constitution)
          <textarea className="form-input" name="constitution" rows={9} maxLength={60_000} defaultValue={initial.text} />
        </label>
        <label>What changed
          <textarea className="form-input" name="changes" rows={2} maxLength={2000} defaultValue={initial.changes} />
        </label>
        <label>Effective date
          <select className="form-input" name="effective" value={scheduled ? "date" : "immediate"}
            onChange={(event) => setScheduled(event.target.value === "date")}>
            <option value="immediate">When published</option>
            <option value="date">Choose a future date</option>
          </select>
        </label>
        {scheduled && (
          <label>Effective day (Europe/London)
            <input className="form-input" name="day" type="date" required
              defaultValue={initial.effective.kind === "date" ? initial.effective.day : ""} />
          </label>
        )}
        <label className="constitution-agreement">
          <input name="requiresAgreement" type="checkbox" defaultChecked={initial.requiresAgreement} />
          <span>Ask existing members to agree again</span>
        </label>
        <fieldset className="constitution-rule-inputs">
          <legend>Rules used by the app</legend>
          <p>Review every value. These figures will be included in the published fund rules.</p>
          <div className="constitution-rule-grid">
            {moneyFields.map(({ key, label }) => <MoneyInput key={key} name={key} label={label} pence={initial.rules[key]} />)}
            {numberFields.map(({ key, label, min, max }) => (
              <label key={key}>{label}
                <input className="form-input" type="number" name={key} min={min} max={max} step={1} required
                  defaultValue={initial.rules[key] ?? (key === "ballotDays" ? 7 : 30)} />
              </label>
            ))}
          </div>
          <label className="constitution-agreement"><input type="checkbox" name="earlyException" defaultChecked={initial.rules.allowEarlyException} /> Allow unanimous early emergency exceptions</label>
          <label className="constitution-agreement"><input type="checkbox" name="allowLoans" defaultChecked={initial.rules.allowLoans} /> Enable interest-free loans and mixed support</label>
          <fieldset className="constitution-rule-grid">
            <legend>Limits the family can waive by unanimous vote</legend>
            {unanimousOverrideOptions.map(({ key, label }) => <label key={key} className="constitution-agreement">
              <input type="checkbox" name={key} defaultChecked={initial.rules.unanimousOverrides?.[key]} /> Allow an exception to the {label}
            </label>)}
          </fieldset>
          <h3>Reserve tiers</h3>
          {Array.from({ length: tiers }, (_, index) => {
            const tier = initial.rules.tiers[index];
            return (
              <fieldset key={index} className="constitution-rule-grid constitution-tier">
                <legend>Tier {index + 1}</legend>
                <MoneyInput name={`tier-start-${index}`} label="Cash from (£)" pence={tier?.startsAtPence} />
                <MoneyInput name={`tier-cap-${index}`} label="Event cap (£)" pence={tier?.capPence} />
                <MoneyInput name={`tier-reserve-${index}`} label="Minimum reserve (£)" pence={tier?.reservePence} />
              </fieldset>
            );
          })}
          <div className="fund-admin-actions">
            <button type="button" className="btn-secondary" disabled={tiers >= 30} onClick={() => setTiers(tiers + 1)}>Add tier</button>
            <button type="button" className="btn-secondary" disabled={tiers <= 1} onClick={() => setTiers(tiers - 1)}>Remove last tier</button>
          </div>
        </fieldset>
        <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : "Save draft"}</button>
      </SaveForm>
    </SectionCard>
  );
}

function MoneyInput({ name, label, pence }: { name: string; label: string; pence?: number }) {
  const amount = pence === undefined ? "" : `${Math.floor(pence / 100)}.${String(pence % 100).padStart(2, "0")}`;
  return (
    <label>{label}
      <input className="form-input" type="text" inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,2})?"
        name={name} required defaultValue={amount} />
    </label>
  );
}

export function ConstitutionEditor({ fundId, onBack }: { fundId: Id<"funds">; onBack: () => void }) {
  const editor = useQuery(api.fundConstitutionAdmin.editor, { fundId });
  return (
    <section className="page-stack" aria-labelledby="constitution-editor-heading">
      <PageHeader id="constitution-editor-heading" title="Manage fund rules" action={<button type="button" className="btn-secondary" onClick={onBack}>Back to fund management</button>} />
      {editor === undefined ? <p role="status">Loading the fund rules editor…</p> : editor
        ? <DraftEditor fundId={fundId} editor={editor} />
        : <p>The fund rules editor is unavailable.</p>}
    </section>
  );
}

function DraftEditor({ fundId, editor }: { fundId: Id<"funds">; editor: Editor }) {
  const [saved, setSaved] = useState(editor.draft);
  const [formId, setFormId] = useState(0);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const hasUnsavedDraft = useManualFormPending();
  const save = useMutation(api.fundConstitutionAdmin.save);
  const publish = useMutation(api.fundConstitutionAdmin.publish);
  const initial = saved?.data ?? {
    summary: "", text: "", changes: "", effective: { kind: "immediate" } as const,
    requiresAgreement: true, rules: editor.latest?.rules ?? proposedFundRules,
  };

  async function saveDraft(form: HTMLFormElement, tiers: number) {
    setError("");
    setNotice("");
    try {
      const data = readDraft(form, tiers);
      setSaving(true);
      const expected = saved ? { id: saved.id, revision: saved.revision } : null;
      const revision = await save({ fundId, expected, data });
      setSaved({ ...revision, data });
      setFormId((value) => value + 1);
      setNotice("Draft saved.");
    } catch (err) {
      setError(message(err));
    } finally {
      setSaving(false);
    }
  }

  async function publishDraft(form: HTMLFormElement) {
    if (!saved || hasUnsavedDraft) return;
    const value = new FormData(form).get("approval");
    if (typeof value !== "string") return;
    setPublishing(true);
    setError("");
    setNotice("");
    try {
      const published = await publish({ fundId, expected: { id: saved.id, revision: saved.revision }, approvalReference: value });
      setSaved(null);
      setFormId((value) => value + 1);
      form.reset();
      setNotice(`Fund rules published. Effective ${formatConstitutionDate(published.effectiveAt)}.`);
    } catch (err) {
      setError(message(err));
    } finally {
      setPublishing(false);
    }
  }

  return (
    <div className="fund-document-list">
      {editor.latest && (
        <SectionCard title="Latest publication" bodyClassName="fund-card-body">
          <p>Version {editor.latest.version} · Effective {formatConstitutionDate(editor.latest.effectiveAt)}</p>
          <p>Family authorisation: {editor.latest.approvalReference}</p>
        </SectionCard>
      )}
      {notice && <p className="constitution-notice" role="status">{notice}</p>}
      {error && <p className="constitution-notice" role="alert">{error}</p>}
      <DraftFields key={formId} initial={initial} busy={saving || publishing} onSave={(form, tiers) => void saveDraft(form, tiers)} />
      {(saved?.id !== editor.draft?.id || saved?.revision !== editor.draft?.revision) && (
        <button type="button" className="btn-secondary" disabled={saving || publishing} onClick={() => {
          setSaved(editor.draft);
          setFormId((value) => value + 1);
          setError("");
          setNotice("Latest draft loaded.");
        }}>Reload saved draft</button>
      )}
      {saved && (
        <SectionCard title="Publish saved draft" bodyClassName="fund-card-body">
          <form className="fund-form" onSubmit={(event) => {
            event.preventDefault();
            void publishDraft(event.currentTarget);
          }}>
            <label>Family authorisation reference
              <input className="form-input" name="approval" required minLength={3} maxLength={300} />
            </label>
            {hasUnsavedDraft && <p>Save your changes to publish this draft.</p>}
            <button type="submit" className="btn-primary" disabled={hasUnsavedDraft || saving || publishing}>
              {publishing ? "Publishing…" : "Publish fund rules"}
            </button>
          </form>
        </SectionCard>
      )}
    </div>
  );
}
