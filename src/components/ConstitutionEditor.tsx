import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatConstitutionDate } from "../../convex/constitutionValidators";
import { proposedFundRules, rulesText, validateConstitutionRules } from "../../convex/constitutionRules";
import { ConstitutionMarkdown, ConstitutionRulesAtAGlance } from "./ConstitutionReading";
import { useManualFormPending } from "./FloatingSave";
import { SaveForm } from "./SaveForm";
import { Card, PageHeader, SectionCard } from "./ui";

type Editor = NonNullable<FunctionReturnType<typeof api.fundConstitutionAdmin.editor>>;
type Draft = NonNullable<Editor["draft"]>;
type DraftPreview = Pick<Draft["data"], "summary" | "text"> & Partial<Pick<Draft["data"], "rules">>;

function message(error: unknown) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data :
    error instanceof Error ? error.message : "The change couldn’t be completed. Try again.";
}

function readText(fields: FormData, key: string) {
  const value = fields.get(key);
  return typeof value === "string" ? value : "";
}

function readDraft(fields: FormData, tiers: number): Draft["data"] {
  const text = (key: string) => readText(fields, key);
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

function DraftFields({ initial, busy, onSave, onPreview }: {
  initial: Draft["data"]; busy: boolean;
  onSave: (form: HTMLFormElement, tiers: number) => void;
  onPreview: (form: HTMLFormElement, tiers: number) => void;
}) {
  const [scheduled, setScheduled] = useState(initial.effective.kind === "date");
  const [tiers, setTiers] = useState(initial.rules.tiers.length);
  const { rules } = initial;
  const markdownHintId = useId();
  return (
    <SectionCard title="Draft version">
      <SaveForm className="fund-form" saveTitle="Draft fund rules" saveLabel="Save draft" saving={busy} inert={busy}
        onSubmit={(event) => { event.preventDefault(); onSave(event.currentTarget, tiers); }}>
        <label>Plain-English summary
          <textarea className="form-input" name="summary" rows={3} maxLength={4000} defaultValue={initial.summary}
            aria-describedby={markdownHintId} />
        </label>
        <label>Full rules (constitution)
          <textarea className="form-input constitution-markdown-source" name="constitution" rows={9} maxLength={60_000} defaultValue={initial.text}
            aria-describedby={markdownHintId} />
        </label>
        <div className="constitution-preview-tools">
          <p id={markdownHintId}>The summary and full rules support Markdown headings, lists and tables.</p>
          <button type="button" className="btn-secondary" onClick={({ currentTarget }) => {
            if (currentTarget.form) onPreview(currentTarget.form, tiers);
          }}>Preview draft</button>
        </div>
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
          <p>These settings take effect with the published version of your fund rules.</p>

          <section className="constitution-rule-section">
            <h3>Contributions and savings</h3>
            <div className="constitution-rule-grid">
              <MoneyInput name="monthlyContributionPence" label="Monthly contribution (£)" pence={rules.monthlyContributionPence} />
              <MoneyInput name="savingsGoalPence" label="Savings goal (£)" pence={rules.savingsGoalPence} />
              <NumberInput name="waitingMonths" label="Months to save before payouts" value={rules.waitingMonths} min={0} />
            </div>
          </section>

          <section className="constitution-rule-section">
            <h3>How much the fund can pay</h3>
            <p>The fund can cover a share of each expense. The limit per member counts support over the number of months you set, looking back from today.</p>
            <div className="constitution-rule-grid">
              <NumberInput name="costSharePercent" label="Most the fund can cover (%)" value={rules.costSharePercent} min={0} max={100} />
              <MoneyInput name="rollingCapPence" label="Limit per member (£)" pence={rules.rollingCapPence} />
              <NumberInput name="rollingMonths" label="Months counted per member" value={rules.rollingMonths} min={1} />
            </div>
            <label className="constitution-option">
              <input type="checkbox" name="allowLoans" defaultChecked={rules.allowLoans} />
              <span>Allow interest-free loans alongside gifts, including a mix of both</span>
            </label>
          </section>

          <section className="constitution-rule-section">
            <h3>How the family votes</h3>
            <p>The amount proposed for payment determines how many yes votes are needed. Smaller amounts need more than half of eligible voters. The next range needs a higher share. Above that, everyone eligible must agree.</p>
            <div className="constitution-rule-grid">
              <MoneyInput name="majorityThroughPence" label="More than half up to (£)" pence={rules.majorityThroughPence} />
              <MoneyInput name="supermajorityThroughPence" label="Higher share up to (£)" pence={rules.supermajorityThroughPence} />
              <NumberInput name="supermajorityPercent" label="Higher share of yes votes (%)" value={rules.supermajorityPercent} min={51} max={100} />
              <NumberInput name="ballotDays" label="Days to vote" value={rules.ballotDays ?? 7} min={1} max={365} />
            </div>
          </section>

          <section className="constitution-rule-section">
            <h3>One-off exceptions</h3>
            <p>Every eligible voter must agree to an exception. The fund still has to keep its minimum cash balance.</p>
            <label className="constitution-option">
              <input type="checkbox" name="earlyException" defaultChecked={rules.allowEarlyException} />
              <span>Allow emergency payouts during the initial saving period</span>
            </label>
            <fieldset className="constitution-exceptions">
              <legend>Limits the family can make an exception to</legend>
              <div className="constitution-rule-grid">
                <label className="constitution-option">
                  <input type="checkbox" name="costShare" defaultChecked={rules.unanimousOverrides?.costShare} />
                  <span>Share of the expense</span>
                </label>
                <label className="constitution-option">
                  <input type="checkbox" name="eventCap" defaultChecked={rules.unanimousOverrides?.eventCap} />
                  <span>Limit for one event</span>
                </label>
                <label className="constitution-option">
                  <input type="checkbox" name="memberCap" defaultChecked={rules.unanimousOverrides?.memberCap} />
                  <span>Limit per member</span>
                </label>
              </div>
            </fieldset>
          </section>

          <section className="constitution-rule-section">
            <h3>Bank checks and cash to keep</h3>
            <p>A treasurer checks that the balance in the app matches the bank. Set how long that check can be used for payouts.</p>
            <div className="constitution-bank-check">
              <NumberInput name="bankCheckDays" label="Days a bank check stays valid" value={rules.bankCheckDays ?? 30} min={1} max={365} />
            </div>
            <h4>Spending tiers</h4>
            <p>Start at £0 and enter tiers in order of increasing cash. The app uses the highest tier reached by the cash available before a payout.</p>
            {Array.from({ length: tiers }, (_, index) => {
              const tier = rules.tiers[index];
              return (
                <fieldset key={index} className="constitution-tier">
                  <legend>Tier {index + 1}</legend>
                  <div className="constitution-rule-grid">
                    <MoneyInput name={`tier-start-${index}`} label="Available cash from (£)" pence={tier?.startsAtPence} />
                    <MoneyInput name={`tier-cap-${index}`} label="Most per event (£)" pence={tier?.capPence} />
                    <MoneyInput name={`tier-reserve-${index}`} label="Cash to keep in the fund (£)" pence={tier?.reservePence} />
                  </div>
                </fieldset>
              );
            })}
            <div className="fund-admin-actions">
              <button type="button" className="btn-secondary" disabled={tiers >= 30} onClick={() => setTiers(tiers + 1)}>Add tier</button>
              <button type="button" className="btn-secondary" disabled={tiers <= 1} onClick={() => setTiers(tiers - 1)}>Remove last tier</button>
            </div>
          </section>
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

function NumberInput({ name, label, value, min, max }: {
  name: string; label: string; value: number; min: number; max?: number;
}) {
  return (
    <label>{label}
      <input className="form-input" type="number" name={name} min={min} max={max} step={1} required defaultValue={value} />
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
  const [preview, setPreview] = useState<DraftPreview>();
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
      const data = readDraft(new FormData(form), tiers);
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

  function previewDraft(form: HTMLFormElement, tiers: number) {
    const fields = new FormData(form);
    try {
      const draft = readDraft(fields, tiers);
      validateConstitutionRules(draft.rules);
      setPreview(draft);
    } catch {
      setPreview({ summary: readText(fields, "summary"), text: readText(fields, "constitution") });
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
      <DraftFields key={formId} initial={initial} busy={saving || publishing}
        onSave={(form, tiers) => void saveDraft(form, tiers)} onPreview={previewDraft} />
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
            <div className="fund-admin-actions">
              <button type="button" className="btn-secondary" disabled={saving || publishing}
                onClick={() => setPreview(saved.data)}>Preview saved draft</button>
              <button type="submit" className="btn-primary" disabled={hasUnsavedDraft || saving || publishing}>
                {publishing ? "Publishing…" : "Publish fund rules"}
              </button>
            </div>
          </form>
        </SectionCard>
      )}
      {preview && <DraftPreviewDialog draft={preview} onClose={() => setPreview(undefined)} />}
    </div>
  );
}

function DraftPreviewDialog({ draft, onClose }: { draft: DraftPreview; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const summary = draft.summary.trim();
  const text = draft.text.trim();
  const fullRules = [text, draft.rules && rulesText(draft.rules)].filter(Boolean).join("\n\n");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return (
    <dialog ref={dialog} className="constitution-preview-dialog" aria-labelledby={titleId} onClose={onClose}>
      <header className="constitution-preview-header">
        <h2 id={titleId}>Fund rules preview</h2>
        <button type="button" className="btn-secondary" aria-label="Close preview" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <div className="constitution-preview-content">
        {!draft.rules && <p className="constitution-notice">Check the rule settings to include them in this preview.</p>}
        <Card className="constitution-section">
          <h3>In brief</h3>
          {summary ? <ConstitutionMarkdown text={summary} /> : <p>Add a summary for members to read here.</p>}
        </Card>
        {draft.rules && <ConstitutionRulesAtAGlance rules={draft.rules} />}
        <Card className="constitution-section">
          <h3>Full rules (constitution)</h3>
          {fullRules ? <ConstitutionMarkdown text={fullRules} /> : <p>Add the full rules to see them here.</p>}
        </Card>
      </div>
    </dialog>
  );
}
