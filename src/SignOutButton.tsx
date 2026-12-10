"use client";
import { useAuthActions } from "@convex-dev/auth/react";
import { useConvexAuth } from "convex/react";
import { Icon } from "./components/ui";

import { useNavigationGuard } from "./hooks/NavigationGuard";

export function SignOutButton({ onSignOut, confirmSignOut, label = "Sign out", className = "sign-out-button" }: {
  onSignOut?: () => void;
  confirmSignOut?: () => Promise<boolean>;
  label?: string;
  className?: string;
}) {
  const { isAuthenticated } = useConvexAuth();
  const { navigate, busy } = useNavigationGuard();
  const { signOut } = useAuthActions();

  if (!isAuthenticated) {
    return null;
  }

  return (
    <button
      className={className}
      aria-label={label}
      disabled={busy}
      onClick={() => void navigate(async () => {
        if (confirmSignOut && !await confirmSignOut()) return;
        await signOut();
        onSignOut?.();
      })}
    >
      <Icon name="logout" className="h-4 w-4" />
      <span>{label}</span>
    </button>
  );
}
