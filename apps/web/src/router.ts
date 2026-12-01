import { useSyncExternalStore } from 'react';

/** Two routes only (`/` and `/sites/:id`), so a few lines of History API instead of a router library. */
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener('popstate', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('popstate', l);
  };
};

export function navigate(path: string): void {
  if (window.location.pathname === path) return;
  window.history.pushState(null, '', path);
  for (const l of listeners) l();
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

export function siteFromPath(path: string): string | null {
  const m = /^\/sites\/([a-z0-9-]+)\/?$/.exec(path);
  return m ? m[1]! : null;
}
