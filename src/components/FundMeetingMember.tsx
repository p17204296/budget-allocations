import { usePaginatedQuery } from "convex/react";
import { useId } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

export function FundMeetingMember({ fundId, label, value, onChange, treasurer = false, excludeSelf = false, exclude }: {
  fundId: Id<"funds">; label: string; value?: Id<"fundMemberships">; onChange: (member?: Id<"fundMemberships">) => void;
  treasurer?: boolean; excludeSelf?: boolean; exclude?: Id<"fundMemberships">;
}) {
  const id = useId();
  const directory = usePaginatedQuery(api.fundMembership.directory, { fundId }, { initialNumItems: 24 });
  const options = directory.results.filter((member) => (!treasurer || member.roles.includes("treasurer")) &&
    (!excludeSelf || !member.isCurrentUser) && member.id !== exclude);
  return <div className="fund-card-body">
    <label htmlFor={id}>{label}
      <select id={id} className="form-input" required value={value ?? ""} onChange={(event) =>
        onChange(options.find((member) => member.id === event.currentTarget.value)?.id)}>
        <option value="">{directory.status === "LoadingFirstPage" ? "Loading members…" : "Choose a member"}</option>
        {options.map((member) => <option key={member.id} value={member.id}>{member.name}{member.isCurrentUser ? " (you)" : ""}</option>)}
      </select>
    </label>
    {directory.status === "CanLoadMore" && <button className="btn-secondary" type="button" onClick={() => directory.loadMore(24)}>Show more members</button>}
  </div>;
}
