import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { field, FundField, FundForm } from "./FundForm";
import { PageHeader } from "./ui";

export function CreateFund({ regular, onBack, onCreated, onOpen }: {
  regular: boolean;
  onBack: () => void;
  onCreated: (fundId: Id<"funds">) => void;
  onOpen: (fundId: Id<"funds">) => void;
}) {
  const status = useQuery(api.fundMembership.creationStatus, regular ? {} : "skip");
  const create = useMutation(api.fundMembership.create);

  return <section className="workspace-entry page-stack" aria-labelledby="create-fund-title">
    <PageHeader id="create-fund-title" title="Create a Family Support Fund" />
    {!regular || status === null ? <p>Sign in with a regular account to create a fund.</p>
      : status === undefined ? <p role="status">Checking fund eligibility…</p>
      : status.kind === "created" ? <>
        <p>You’ve already created a fund. You can create one per account and still join other funds by invitation.</p>
        {status.fundId && <div><button type="button" className="btn-primary" onClick={() => {
          if (status.fundId) onOpen(status.fundId);
        }}>Open your fund</button></div>}
      </> : <>
        <p>You’ll become the fund’s first administrator. You can create one fund per account and still join other funds by invitation.</p>
        <FundForm label="Create fund" submit={async (data) => {
          const fundId = await create({ name: field(data, "name") });
          onCreated(fundId);
        }}>
          <FundField label="Fund name" name="name" maxLength={48} />
        </FundForm>
      </>}
    <div><button type="button" className="btn-secondary" onClick={onBack}>{regular ? "Back to Settings" : "Back to Budget Allocations"}</button></div>
  </section>;
}
