/**
 * The three-screen tour.
 *
 * It opens by itself once per device. After that the key stays, so it only
 * comes back when Conta asks for it.
 */

import { useSyncExternalStore } from 'react';

const KEY = 'betbet.onboarding.v1';

let open = !localStorage.getItem(KEY);
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function openTour() {
  if (open) return;
  open = true;
  emit();
}

/** Closes the tour and marks it as seen: it does not open by itself again. */
export function closeTour() {
  localStorage.setItem(KEY, '1');
  if (!open) return;
  open = false;
  emit();
}

export function useTour() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => open,
    () => open,
  );
}
