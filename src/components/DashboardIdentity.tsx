import type { Doc } from "../../convex/_generated/dataModel";

export type DashboardAccount = Pick<Doc<"users">, "name">;

export function dashboardGreeting(account: DashboardAccount | undefined) {
  const name = account?.name?.trim();
  return name ? `Welcome, ${name}` : "Welcome";
}

export function DashboardRoles({ roles }: { roles: readonly string[] }) {
  if (!roles.length) return null;
  const label = roles.length === 1 ? "Your role" : "Your roles";
  return <div className="dashboard-roles">
    <span aria-hidden="true">{label}</span>
    <ul aria-label={label} role="list">
      {roles.map((role) => <li key={role}>{role}</li>)}
    </ul>
  </div>;
}
