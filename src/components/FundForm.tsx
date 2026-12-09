import { ConvexError } from "convex/values";
import { useState, type ReactNode } from "react";
import { SaveForm } from "./SaveForm";

const formatter = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
export const pounds = (pence: number) => formatter.format(pence / 100);

export function field(data: FormData, name: string) {
  const value = data.get(name);
  return typeof value === "string" ? value.trim() : "";
}

export function amount(data: FormData, name = "pounds") {
  const value = field(data, name);
  if (!/^-?\d+(\.\d{1,2})?$/.test(value)) throw new Error("Enter an amount in pounds and pence.");
  const [whole, decimal = ""] = value.replace(/^-/, "").split(".");
  const result = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  if (!Number.isSafeInteger(result)) throw new Error("Enter an amount within the supported range.");
  return value.startsWith("-") ? -result : result;
}

export function fundError(reason: unknown) {
  return reason instanceof ConvexError && typeof reason.data === "string" ? reason.data :
    reason instanceof Error ? reason.message : "Couldn’t complete the action. Try again.";
}

export function FundField({ name, label, type = "text", optional, maxLength = 300 }: {
  name: string; label: string; type?: "text" | "date" | "decimal"; optional?: boolean; maxLength?: number;
}) {
  return <label>{label}
    <input className="form-input" name={name} type={type === "date" ? "date" : "text"} required={!optional}
      maxLength={maxLength} inputMode={type === "decimal" ? "decimal" : undefined} />
  </label>;
}

export function FundForm({ label, submit, children }: {
  label: string; submit: (data: FormData) => Promise<unknown>; children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  return <SaveForm className="fund-form" saveTitle={label} saveLabel={label} saving={busy} inert={busy}
    onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      const form = event.currentTarget;
      const data = new FormData(form);
      setBusy(true);
      setError("");
      setNotice("");
      void Promise.resolve().then(() => submit(data)).then(() => { form.reset(); setNotice("Saved."); })
        .catch((reason: unknown) => setError(fundError(reason))).finally(() => setBusy(false));
    }}>
    {children}
    <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Saving…" : label}</button>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </SaveForm>;
}
