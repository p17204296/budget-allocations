import { usePaginatedQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { DashboardRoles } from "./DashboardIdentity";
import { PageHeader, SectionCard } from "./ui";

const roleLabels = {
  administrator: "Fund administrator", treasurer: "Treasurer",
} satisfies Record<Doc<"fundMemberships">["roles"][number], string>;

export function FundRoleLabels({ roles }: { roles: Doc<"fundMemberships">["roles"] }) {
  return <DashboardRoles roles={roles.length ? roles.map((role) => roleLabels[role]) : ["Fund member"]} />;
}

export function FundRoles({ fundId, onHome }: { fundId: Id<"funds">; onHome: () => void }) {
  const directory = usePaginatedQuery(api.fundMembership.directory, { fundId }, { initialNumItems: 20 });
  return <section className="page-stack" aria-labelledby="fund-roles-title">
    <PageHeader id="fund-roles-title" title="Roles and members"
      action={<button type="button" className="btn-secondary" onClick={onHome}>Back to fund home</button>} />
    <SectionCard title="What each role can do" bodyClassName="fund-card-body">
      <dl className="fund-role-definitions">
        <div><dt>Fund member</dt><dd>View fund activity, contribute, request support and vote on proposals when eligible.</dd></div>
        <div><dt>Fund administrator</dt><dd>Invite members, manage roles, publish the fund rules and choose how payments and voting are checked and shared.</dd></div>
        <div><dt>Treasurer</dt><dd>Review claims, open votes, check the fund’s records against the bank and verify payments using the fund’s settings.</dd></div>
      </dl>
      <p>A member can hold both roles. Eligible voters are set when a proposal opens, and the claimant sits that vote out.</p>
    </SectionCard>
    <SectionCard title="Active members" bodyClassName="fund-card-body">
      {directory.status === "LoadingFirstPage" && <p role="status">Opening the member directory…</p>}
      <ul className="fund-admin-list" role="list">
        {directory.results.map((member) => <li key={member.id}>
          <strong>{member.name}{member.isCurrentUser ? " (you)" : ""}</strong>
          <span>{member.roles.map((role) => roleLabels[role]).join(" · ") || "Fund member"}</span>
        </li>)}
      </ul>
      {directory.status === "CanLoadMore" && <button type="button" className="btn-secondary" onClick={() => directory.loadMore(20)}>More members</button>}
    </SectionCard>
  </section>;
}
