import { useSyncExternalStore } from 'react';

import type { BirthdaySettings } from '../models/birthday-replica';

/** What a page knows about the birthday switch. Off until a read says otherwise. */
export interface BirthdayFeatureState {
  /** True once the first read has finished, whether it worked or not. */
  loaded: boolean;
  enabled: boolean;
  /** The settings of the latest successful read or write, or null before one. */
  settings: BirthdaySettings | null;
}

export interface BirthdayFeatureStore {
  getSnapshot(): BirthdayFeatureState;
  subscribe(listener: () => void): () => void;
  /** Reads the settings again. A failed read keeps what was known; it never throws. */
  refresh(): Promise<void>;
  /** Shows settings this page has just written, ahead of any read still running. */
  publish(settings: BirthdaySettings): void;
}

export const BIRTHDAY_FEATURE_UNKNOWN: BirthdayFeatureState = Object.freeze({
  loaded: false,
  enabled: false,
  settings: null,
});

/**
 * A small external store for the switch. The page calls refresh on start and whenever its data
 * revision changes; only the newest read or write is shown, so a slow read never undoes a newer
 * write.
 */
export function createBirthdayFeatureStore(
  load: () => Promise<BirthdaySettings>,
): BirthdayFeatureStore {
  let state = BIRTHDAY_FEATURE_UNKNOWN;
  let sequence = 0;
  const listeners = new Set<() => void>();
  const show = (next: BirthdayFeatureState) => {
    if (
      next.loaded === state.loaded &&
      next.enabled === state.enabled &&
      next.settings === state.settings
    )
      return;
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async refresh() {
      const request = ++sequence;
      try {
        const settings = await load();
        if (request === sequence)
          show({ loaded: true, enabled: settings.feature.enabled, settings });
      } catch {
        if (request === sequence) show({ ...state, loaded: true });
      }
    },
    publish(settings) {
      sequence += 1;
      show({ loaded: true, enabled: settings.feature.enabled, settings });
    },
  };
}

export function useBirthdayFeature(store: BirthdayFeatureStore): BirthdayFeatureState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
