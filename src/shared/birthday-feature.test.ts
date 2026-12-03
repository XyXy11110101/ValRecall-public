import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_BIRTHDAY_SETTINGS,
  setBirthdayFeature,
  type BirthdaySettings,
} from '../models/birthday-replica';
import { BIRTHDAY_FEATURE_UNKNOWN, createBirthdayFeatureStore } from './birthday-feature';

const on = setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, new Date(2026, 10, 14, 9));
const off = setBirthdayFeature(on, false, new Date(2026, 10, 14, 10));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('birthday feature store', () => {
  it('stays off and unknown until the first read', async () => {
    const store = createBirthdayFeatureStore(async () => on);
    expect(store.getSnapshot()).toBe(BIRTHDAY_FEATURE_UNKNOWN);
    expect(store.getSnapshot()).toEqual({ loaded: false, enabled: false, settings: null });
    await store.refresh();
    expect(store.getSnapshot()).toEqual({ loaded: true, enabled: true, settings: on });
  });

  it('tells listeners only about real changes and stops after unsubscribing', async () => {
    const store = createBirthdayFeatureStore(async () => on);
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    await store.refresh();
    expect(listener).toHaveBeenCalledTimes(1);
    store.publish(store.getSnapshot().settings!);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    store.publish(off);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().enabled).toBe(false);
  });

  it('counts a failed first read as loaded and off, and keeps what it knew after that', async () => {
    const load = vi.fn<() => Promise<BirthdaySettings>>();
    const store = createBirthdayFeatureStore(load);
    load.mockRejectedValueOnce(new Error('db'));
    await expect(store.refresh()).resolves.toBeUndefined();
    expect(store.getSnapshot()).toEqual({ loaded: true, enabled: false, settings: null });
    load.mockResolvedValueOnce(on);
    await store.refresh();
    load.mockRejectedValueOnce(new Error('db'));
    await store.refresh();
    expect(store.getSnapshot()).toEqual({ loaded: true, enabled: true, settings: on });
  });

  it('shows only the newest read or write', async () => {
    const first = deferred<BirthdaySettings>();
    const second = deferred<BirthdaySettings>();
    const load = vi
      .fn<() => Promise<BirthdaySettings>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const store = createBirthdayFeatureStore(load);
    const older = store.refresh();
    const newer = store.refresh();
    second.resolve(on);
    await newer;
    first.resolve(off);
    await older;
    expect(store.getSnapshot().enabled).toBe(true);

    const slow = deferred<BirthdaySettings>();
    load.mockReturnValueOnce(slow.promise);
    const reading = store.refresh();
    store.publish(off);
    slow.resolve(on);
    await reading;
    expect(store.getSnapshot()).toEqual({ loaded: true, enabled: false, settings: off });
  });
});
