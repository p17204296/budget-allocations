import { useCallback, useEffect, useRef, useState } from "react";

function getHistoryIndex(state: unknown) {
  if (state && typeof state === "object" && "workspaceIndex" in state &&
    typeof state.workspaceIndex === "number") return state.workspaceIndex;
  return 0;
}

export function useWorkspaceLocation(navigate: (action: () => void) => Promise<void>) {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  const index = useRef(getHistoryIndex(window.history.state));
  const restoringHistory = useRef(false);
  const pendingTraversal = useRef<{ path: string; index: number } | null>(null);

  const openPath = useCallback((path: string, replace = false) => {
    if (path === window.location.pathname && !window.location.search && !window.location.hash) return;
    if (replace) {
      window.history.replaceState({ workspaceIndex: index.current }, "", path);
    } else {
      index.current += 1;
      window.history.pushState({ workspaceIndex: index.current }, "", path);
    }
    setPathname(path);
  }, []);

  useEffect(() => {
    function onPopState(event: PopStateEvent) {
      if (restoringHistory.current) {
        restoringHistory.current = false;
        return;
      }
      const next = { path: window.location.pathname, index: getHistoryIndex(event.state) };
      if (pendingTraversal.current) {
        pendingTraversal.current = next;
        return;
      }
      if (next.path === pathname) {
        index.current = next.index;
        return;
      }
      pendingTraversal.current = next;
      void navigate(() => {
        const destination = pendingTraversal.current ?? next;
        index.current = destination.index;
        setPathname(destination.path);
      }).finally(() => {
        const destination = pendingTraversal.current ?? next;
        pendingTraversal.current = null;
        const distance = index.current - destination.index;
        if (distance !== 0 && window.location.pathname === destination.path) {
          // A declined transition keeps the current workspace and its history entry.
          restoringHistory.current = true;
          window.history.go(distance);
        }
      });
    }

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [navigate, pathname]);

  return { pathname, openPath };
}
