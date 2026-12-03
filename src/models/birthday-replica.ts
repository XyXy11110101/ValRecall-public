import { isRecord } from '../sync/protocol';
import {
  MAX_ACCEPTED_LIVE_BIRTHDAYS,
  MAX_BIRTHDAY_TOMBSTONES,
  compareCodeUnits,
  isBirthdayTimestamp,
  nextBirthdayStamp,
  ownField,
  readBirthdayEntry,
  type BirthdayEntry,
} from './birthday';
import { isTaskTime } from './daily-task';

export { nextBirthdayStamp } from './birthday';

export const BIRTHDAY_EPOCH_STAMP = '1970-01-01T00:00:00.000Z';
export const BIRTHDAY_SETTINGS_VERSION = 1 as const;
export const BIRTHDAY_REPLICA_VERSION = 1 as const;
export const BIRTHDAY_WISH_LEAD_MIN = 1;
export const BIRTHDAY_WISH_LEAD_MAX = 60;

export interface BirthdayFeatureRegister {
  enabled: boolean;
  updatedAt: string;
}

export interface BirthdayReminderSettings {
  /** HH:MM local time of the daily check. */
  dailyTime: string;
  dayBefore: boolean;
  weekBefore: boolean;
  /** Minutes before midnight for a ticked birthday's wish reminder, 1..60. */
  wishLeadMinutes: number;
  updatedAt: string;
}

/** Two independent last-writer-wins registers: the feature switch and the reminder rules. */
export interface BirthdaySettings {
  version: typeof BIRTHDAY_SETTINGS_VERSION;
  feature: BirthdayFeatureRegister;
  reminders: BirthdayReminderSettings;
}

export type BirthdayReminderChanges = Partial<Omit<BirthdayReminderSettings, 'updatedAt'>>;

export interface BirthdayMergeResult {
  entries: BirthdayEntry[];
  changed: boolean;
  /** Newly live ids refused because the live limit was reached, in ascending id order. */
  rejectedIds: string[];
}

export interface BirthdayReplica {
  version: typeof BIRTHDAY_REPLICA_VERSION;
  entries: BirthdayEntry[];
  settings: BirthdaySettings | null;
  droppedCount: number;
}

export const DEFAULT_BIRTHDAY_SETTINGS: BirthdaySettings = Object.freeze({
  version: BIRTHDAY_SETTINGS_VERSION,
  feature: Object.freeze({ enabled: false, updatedAt: BIRTHDAY_EPOCH_STAMP }),
  reminders: Object.freeze({
    dailyTime: '09:00',
    dayBefore: true,
    weekBefore: true,
    wishLeadMinutes: 5,
    updatedAt: BIRTHDAY_EPOCH_STAMP,
  }),
});

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function entryFields(entry: BirthdayEntry): Record<string, unknown> {
  if (entry.deleted) {
    return {
      id: entry.id,
      schemaVersion: entry.schemaVersion,
      deleted: true,
      updatedAt: entry.updatedAt,
    };
  }
  return {
    id: entry.id,
    schemaVersion: entry.schemaVersion,
    deleted: false,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    name: entry.name,
    month: entry.month,
    day: entry.day,
    birthYear: entry.birthYear,
    wish: entry.wish,
    note: entry.note,
    wishReminder: entry.wishReminder,
  };
}

/** JSON of the entry's known fields with keys sorted. Used only as the last tie-break. */
export function canonicalBirthdayJson(entry: BirthdayEntry): string {
  return canonicalJson(entryFields(entry));
}

function stampTime(value: string): number {
  return isBirthdayTimestamp(value) ? Date.parse(value) : Number.NEGATIVE_INFINITY;
}

/**
 * Positive when `a` wins. A later updatedAt wins; at the same millisecond a tombstone wins over a
 * live record; after that the larger canonical JSON wins. Distinct entries never compare equal.
 */
export function compareBirthdayEntries(a: BirthdayEntry, b: BirthdayEntry): number {
  const left = stampTime(a.updatedAt);
  const right = stampTime(b.updatedAt);
  if (left !== right) return left > right ? 1 : -1;
  if (a.deleted !== b.deleted) return a.deleted ? 1 : -1;
  return compareCodeUnits(canonicalBirthdayJson(a), canonicalBirthdayJson(b));
}

function winner(a: BirthdayEntry, b: BirthdayEntry): BirthdayEntry {
  return compareBirthdayEntries(a, b) >= 0 ? a : b;
}

function winnersById(entries: readonly BirthdayEntry[]): Map<string, BirthdayEntry> {
  const byId = new Map<string, BirthdayEntry>();
  for (const entry of entries) {
    const current = byId.get(entry.id);
    byId.set(entry.id, current === undefined ? entry : winner(current, entry));
  }
  return byId;
}

function byId(left: BirthdayEntry, right: BirthdayEntry): number {
  return compareCodeUnits(left.id, right.id);
}

/** Keeps every live record, the newest `max` tombstones and every tombstone whose id is in `keep`. */
function pruneTombstonesExcept(
  entries: readonly BirthdayEntry[],
  keep: ReadonlySet<string>,
  max: number,
): BirthdayEntry[] {
  const tombstones = entries.filter((entry) => entry.deleted);
  if (tombstones.length <= max) return [...entries];
  const kept = new Set(tombstones.sort((a, b) => compareBirthdayEntries(b, a)).slice(0, max));
  return entries.filter((entry) => !entry.deleted || kept.has(entry) || keep.has(entry.id));
}

/** Keeps every live record and the newest `max` tombstones. Input order is preserved. */
export function pruneBirthdayTombstones(
  entries: readonly BirthdayEntry[],
  max: number = MAX_BIRTHDAY_TOMBSTONES,
): BirthdayEntry[] {
  if (!Number.isInteger(max) || max < 0) {
    throw new Error('Tombstone limit must be a non-negative integer.');
  }
  return pruneTombstonesExcept(entries, new Set(), max);
}

/**
 * Refuses newly live ids beyond the accepted limit. Every id live in `local` stays; new ones are
 * admitted in ascending id order. A refused id keeps its local state, if it has one.
 */
function enforceLiveLimit(
  merged: Map<string, BirthdayEntry>,
  local: Map<string, BirthdayEntry>,
): string[] {
  const live = [...merged.values()].filter((entry) => !entry.deleted);
  if (live.length <= MAX_ACCEPTED_LIVE_BIRTHDAYS) return [];
  const wasLive = (id: string) => {
    const entry = local.get(id);
    return entry !== undefined && !entry.deleted;
  };
  const keptLocal = live.filter((entry) => wasLive(entry.id)).length;
  const fresh = live
    .filter((entry) => !wasLive(entry.id))
    .map((entry) => entry.id)
    .sort(compareCodeUnits);
  const rejected = fresh.slice(Math.max(0, MAX_ACCEPTED_LIVE_BIRTHDAYS - keptLocal));
  for (const id of rejected) {
    const prior = local.get(id);
    if (prior === undefined) merged.delete(id);
    else merged.set(id, prior);
  }
  return rejected;
}

function differsFrom(local: readonly BirthdayEntry[], result: readonly BirthdayEntry[]): boolean {
  if (local.length !== result.length) return true;
  const localById = new Map(local.map((entry) => [entry.id, entry]));
  if (localById.size !== local.length) return true;
  return result.some((entry) => {
    const prior = localById.get(entry.id);
    return prior === undefined || canonicalBirthdayJson(prior) !== canonicalBirthdayJson(entry);
  });
}

/**
 * Keeps the winner per id, applies the live limit, then prunes tombstones to the newest
 * MAX_BIRTHDAY_TOMBSTONES. A tombstone that beats a live copy held by either side is kept in that
 * merge even past the limit, so the deletion can still reach the device holding the copy; the
 * next merge that does not contest it prunes it. Below both limits the merge is commutative,
 * associative and idempotent. At the tombstone limit it stays commutative, and merging the same
 * entries again never changes which records are live. The output is sorted by id and `changed`
 * says whether it differs from `local`.
 */
export function mergeBirthdayEntries(
  local: readonly BirthdayEntry[],
  incoming: readonly BirthdayEntry[],
): BirthdayMergeResult {
  const localById = winnersById(local);
  const merged = new Map(localById);
  for (const entry of winnersById(incoming).values()) {
    const current = merged.get(entry.id);
    merged.set(entry.id, current === undefined ? entry : winner(current, entry));
  }
  const rejectedIds = enforceLiveLimit(merged, localById);
  const contested = new Set(
    [...local, ...incoming].filter((entry) => !entry.deleted).map((entry) => entry.id),
  );
  const entries = pruneTombstonesExcept(
    [...merged.values()],
    contested,
    MAX_BIRTHDAY_TOMBSTONES,
  ).sort(byId);
  return { entries, changed: differsFrom(local, entries), rejectedIds };
}

function laterStamp(a: string, b: string): string {
  return stampTime(a) >= stampTime(b) ? a : b;
}

/**
 * A backup import counts as an edit: an imported live record that meets a local tombstone is
 * restamped after both, so the restore wins here and on the other device. Everything else merges
 * in the normal order.
 */
export function mergeImportedBirthdays(
  local: readonly BirthdayEntry[],
  imported: readonly BirthdayEntry[],
  now: Date,
): BirthdayMergeResult {
  const localById = winnersById(local);
  const prepared = [...winnersById(imported).values()].map((entry): BirthdayEntry => {
    const prior = localById.get(entry.id);
    if (entry.deleted || prior === undefined || !prior.deleted) return entry;
    return {
      ...entry,
      updatedAt: nextBirthdayStamp(laterStamp(prior.updatedAt, entry.updatedAt), now),
    };
  });
  return mergeBirthdayEntries(local, prepared);
}

function readFeature(value: unknown): BirthdayFeatureRegister | null {
  try {
    if (!isRecord(value)) return null;
    const enabled = ownField(value, 'enabled');
    const updatedAt = ownField(value, 'updatedAt');
    if (typeof enabled !== 'boolean' || !isBirthdayTimestamp(updatedAt)) return null;
    return { enabled, updatedAt };
  } catch {
    return null;
  }
}

export function isBirthdayWishLead(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= BIRTHDAY_WISH_LEAD_MIN &&
    value <= BIRTHDAY_WISH_LEAD_MAX
  );
}

function readReminders(value: unknown): BirthdayReminderSettings | null {
  try {
    if (!isRecord(value)) return null;
    const dailyTime = ownField(value, 'dailyTime');
    const dayBefore = ownField(value, 'dayBefore');
    const weekBefore = ownField(value, 'weekBefore');
    const wishLeadMinutes = ownField(value, 'wishLeadMinutes');
    const updatedAt = ownField(value, 'updatedAt');
    if (
      !isTaskTime(dailyTime) ||
      typeof dayBefore !== 'boolean' ||
      typeof weekBefore !== 'boolean' ||
      !isBirthdayWishLead(wishLeadMinutes) ||
      !isBirthdayTimestamp(updatedAt)
    ) {
      return null;
    }
    return { dailyTime, dayBefore, weekBefore, wishLeadMinutes, updatedAt };
  } catch {
    return null;
  }
}

function defaultFeature(): BirthdayFeatureRegister {
  return { ...DEFAULT_BIRTHDAY_SETTINGS.feature };
}

function defaultReminders(): BirthdayReminderSettings {
  return { ...DEFAULT_BIRTHDAY_SETTINGS.reminders };
}

/**
 * Null unless the value is a version 1 settings object. An invalid or unreadable register gets
 * its default without affecting the other one.
 */
export function readBirthdaySettings(value: unknown): BirthdaySettings | null {
  try {
    if (!isRecord(value) || ownField(value, 'version') !== BIRTHDAY_SETTINGS_VERSION) return null;
    return {
      version: BIRTHDAY_SETTINGS_VERSION,
      feature: readFeature(ownField(value, 'feature')) ?? defaultFeature(),
      reminders: readReminders(ownField(value, 'reminders')) ?? defaultReminders(),
    };
  } catch {
    return null;
  }
}

function laterRegister<T extends { updatedAt: string }>(a: T, b: T): T {
  const left = stampTime(a.updatedAt);
  const right = stampTime(b.updatedAt);
  if (left !== right) return { ...(left > right ? a : b) };
  return { ...(compareCodeUnits(canonicalJson(a), canonicalJson(b)) >= 0 ? a : b) };
}

/** Each register independently: the later updatedAt wins, then the larger canonical JSON. */
export function mergeBirthdaySettings(a: BirthdaySettings, b: BirthdaySettings): BirthdaySettings {
  return {
    version: BIRTHDAY_SETTINGS_VERSION,
    feature: laterRegister(a.feature, b.feature),
    reminders: laterRegister(a.reminders, b.reminders),
  };
}

export function setBirthdayFeature(
  settings: BirthdaySettings,
  enabled: boolean,
  now: Date,
): BirthdaySettings {
  return {
    version: BIRTHDAY_SETTINGS_VERSION,
    feature: { enabled, updatedAt: nextBirthdayStamp(settings.feature.updatedAt, now) },
    reminders: { ...settings.reminders },
  };
}

export function setBirthdayReminders(
  settings: BirthdaySettings,
  changes: BirthdayReminderChanges,
  now: Date,
): BirthdaySettings {
  const reminders = readReminders({
    ...settings.reminders,
    ...changes,
    updatedAt: nextBirthdayStamp(settings.reminders.updatedAt, now),
  });
  if (reminders === null) throw new Error('提醒设置无效。');
  return {
    version: BIRTHDAY_SETTINGS_VERSION,
    feature: { ...settings.feature },
    reminders,
  };
}

function emptyReplica(droppedCount = 0): BirthdayReplica {
  return { version: BIRTHDAY_REPLICA_VERSION, entries: [], settings: null, droppedCount };
}

function lengthOf(items: readonly unknown[]): number {
  try {
    const length = items.length;
    return Number.isSafeInteger(length) && length >= 0 ? length : 0;
  } catch {
    return 0;
  }
}

function itemAt(items: readonly unknown[], index: number): unknown {
  try {
    return items[index];
  } catch {
    return undefined;
  }
}

function readReplica(value: unknown): BirthdayReplica {
  if (!isRecord(value)) return emptyReplica();
  const field = ownField(value, 'entries');
  const rawEntries: readonly unknown[] | null = Array.isArray(field) ? field : null;
  const length = rawEntries === null ? 0 : lengthOf(rawEntries);
  if (ownField(value, 'version') !== BIRTHDAY_REPLICA_VERSION) return emptyReplica(length);
  const settings = readBirthdaySettings(ownField(value, 'settings'));
  if (rawEntries === null) {
    return { version: BIRTHDAY_REPLICA_VERSION, entries: [], settings, droppedCount: 0 };
  }
  let droppedCount = 0;
  const winners = new Map<string, BirthdayEntry>();
  for (let index = 0; index < length; index += 1) {
    // An item whose access throws reads as undefined and is dropped and counted like junk.
    const entry = readBirthdayEntry(itemAt(rawEntries, index));
    if (entry === null) {
      droppedCount += 1;
      continue;
    }
    const current = winners.get(entry.id);
    if (current !== undefined) droppedCount += 1;
    winners.set(entry.id, current === undefined ? entry : winner(current, entry));
  }
  let live = 0;
  const entries = [...winners.values()].sort(byId).filter((entry) => {
    if (entry.deleted) return true;
    live += 1;
    if (live <= MAX_ACCEPTED_LIVE_BIRTHDAYS) return true;
    droppedCount += 1;
    return false;
  });
  return { version: BIRTHDAY_REPLICA_VERSION, entries, settings, droppedCount };
}

/**
 * Reads a replica block from another device. It never throws: anything unreadable is dropped and
 * counted in droppedCount, and live records beyond the accepted limit are dropped by id order.
 */
export function readBirthdayReplica(value: unknown): BirthdayReplica {
  try {
    return readReplica(value);
  } catch {
    return emptyReplica();
  }
}
