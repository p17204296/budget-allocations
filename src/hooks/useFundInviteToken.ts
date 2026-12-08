import { useEffect, useState } from "react";

const storageKey = "fundInvitationToken";

export function useFundInviteToken(open: boolean) {
  const [token, setToken] = useState<string | null>();

  useEffect(() => {
    if (!open) return;
    const readInvite = () => {
      const hash = window.location.hash;
      if (hash) {
        const next = hash.slice(1);
        const valid = /^[a-f0-9]{64}$/.test(next) ? next : null;
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
        try {
          if (valid) window.sessionStorage.setItem(storageKey, valid);
          else window.sessionStorage.removeItem(storageKey);
        } catch {
          // The in-memory token still works if the browser blocks session storage.
        }
        setToken(valid);
      } else {
        try {
          const saved = window.sessionStorage.getItem(storageKey);
          setToken((current) => saved ?? current ?? null);
        } catch {
          setToken((current) => current ?? null);
        }
      }
    };
    readInvite();
    window.addEventListener("hashchange", readInvite);
    return () => window.removeEventListener("hashchange", readInvite);
  }, [open]);

  function forget() {
    setToken(null);
    try {
      window.sessionStorage.removeItem(storageKey);
    } catch {
      // Nothing in browser storage to clear.
    }
  }

  return { token, forget };
}
