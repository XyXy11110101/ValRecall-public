import {
  BIRTHDAY_SCHEMA_VERSION,
  MAX_ACCEPTED_LIVE_BIRTHDAYS,
  MAX_LIVE_BIRTHDAYS,
  compareCodeUnits,
  createBirthdayRecord,
  isBirthdayTimestamp,
  nextBirthdayStamp,
  ownField,
  parseBirthdayEntry,
  readBirthdayEntry,
  tombstoneFor,
  updateBirthdayRecord,
  type BirthdayEntry,
  type BirthdayInput,
  type BirthdayRecord,
  type BirthdayTombstone,
} from '../models/birthday';
import {
  BIRTHDAY_REPLICA_VERSION,
  DEFAULT_BIRTHDAY_SETTINGS,
  canonicalBirthdayJson,
  mergeBirthdayEntries,
  mergeBirthdaySettings,
  mergeImportedBirthdays,
  readBirthdaySettings,
  setBirthdayFeature,
  setBirthdayReminders,
  type BirthdayReminderChanges,
  type BirthdayReminderSettings,
  type BirthdaySettings,
} from '../models/birthday-replica';
import type { SyncBirthdayMerge } from '../sync/contracts';
import { isRecord, isSyncId, SyncEpochError } from '../sync/protocol';
import { DatabaseError } from './errors';
import { requestResult, transactionComplete } from './idb';
import { STORE_NAMES } from './migrations';
import { bumpContentRevision } from './sync-revision';
import { SYNC_EPOCH_KEY, type DatabaseOpener } from './wallet';

/** The id of the one settings row. Entry ids are sync ids, which cannot contain '#'. */
export const BIRTHDAY_SETTINGS_ROW_ID = '#settings';
/** The first full backup version that carries birthdays and their settings. */
export const BIRTHDAY_BACKUP_SCHEMA_VERSION = 12;

export interface BirthdayList {
  /** Live records in id order. */
  birthdays: BirthdayRecord[];
  /**
   * Stored rows that could not be read, a settings row that fails the strict reader included.
   * They are left in place and stop the full backup; discardUnreadable repairs them.
   */
  invalidCount: number;
}

export interface StoredBirthdayReplica {
  version: typeof BIRTHDAY_REPLICA_VERSION;
  /** Every readable entry, tombstones included, in id order. */
  entries: BirthdayEntry[];
  settings: BirthdaySettings;
}

export type BirthdayReplicaMerge = SyncBirthdayMerge;

export interface BirthdayRepositoryOptions {
  clock?: () => Date;
  idGenerator?: () => string;
}

export interface StoredBirthdays {
  /** Readable entries in id order. */
  entries: BirthdayEntry[];
  /** Unreadable entry rows, plus one when the settings row fails the strict reader. */
  invalidCount: number;
  /** The stored settings, or the defaults when the row is absent or unreadable. */
  settings: BirthdaySettings;
}

export interface ImportedBirthdays {
  entries: BirthdayEntry[];
  settings: BirthdaySettings;
}

const NOT_FOUND_MESSAGE = '这个生日已删除。';
const UNREADABLE_MESSAGE = '这个生日的记录无法读取。';

function byId(left: BirthdayEntry, right: BirthdayEntry): number {
  return compareCodeUnits(left.id, right.id);
}

function defaultSettings(): BirthdaySettings {
  return structuredClone(DEFAULT_BIRTHDAY_SETTINGS);
}

function isSettingsRow(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && ownField(value, 'id') === BIRTHDAY_SETTINGS_ROW_ID;
}

function sameReminders(left: BirthdayReminderSettings, right: BirthdayReminderSettings): boolean {
  return (
    left.dailyTime === right.dailyTime &&
    left.dayBefore === right.dayBefore &&
    left.weekBefore === right.weekBefore &&
    left.wishLeadMinutes === right.wishLeadMinutes
  );
}

function sameSettings(left: BirthdaySettings, right: BirthdaySettings): boolean {
  return (
    left.feature.enabled === right.feature.enabled &&
    left.feature.updatedAt === right.feature.updatedAt &&
    sameReminders(left.reminders, right.reminders) &&
    left.reminders.updatedAt === right.reminders.updatedAt
  );
}

function sameFields(raw: unknown, read: object): boolean {
  if (!isRecord(raw)) return false;
  return Object.entries(read).every(([key, value]) => ownField(raw, key) === value);
}

/**
 * The strict settings reader for backups: a version 1 object whose two registers are both valid.
 * The shared reader replaces an invalid register with its default; that counts as invalid here.
 */
export function parseBirthdaySettings(value: unknown): BirthdaySettings {
  const settings = readBirthdaySettings(value);
  if (
    settings === null ||
    !isRecord(value) ||
    !sameFields(ownField(value, 'feature'), settings.feature) ||
    !sameFields(ownField(value, 'reminders'), settings.reminders)
  )
    throw new DatabaseError('INVALID_DATA', '生日设置无效。');
  return settings;
}

/** A backup before version 12 may carry no settings, null or the untouched defaults. */
export function isEmptyBirthdaySettings(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  try {
    return sameSettings(parseBirthdaySettings(value), DEFAULT_BIRTHDAY_SETTINGS);
  } catch {
    return false;
  }
}

function readSettingsRow(value: Record<string, unknown>): BirthdaySettings | null {
  return readBirthdaySettings(ownField(value, 'settings'));
}

/** True when the settings row passes the strict reader the full backup uses. */
function isReadableSettingsRow(value: Record<string, unknown>): boolean {
  try {
    parseBirthdaySettings(ownField(value, 'settings'));
    return true;
  } catch {
    return false;
  }
}

/** Readable entries in id order, the count of unreadable rows, and the settings or defaults. */
export async function readStoredBirthdays(tx: IDBTransaction): Promise<StoredBirthdays> {
  const rows: unknown[] = await requestResult(tx.objectStore(STORE_NAMES.birthdays).getAll());
  const entries: BirthdayEntry[] = [];
  let invalidCount = 0;
  let settings: BirthdaySettings | null = null;
  for (const row of rows) {
    if (isSettingsRow(row)) {
      settings = readSettingsRow(row);
      if (!isReadableSettingsRow(row)) invalidCount += 1;
      continue;
    }
    const entry = readBirthdayEntry(row);
    if (entry === null) invalidCount += 1;
    else entries.push(entry);
  }
  return { entries: entries.sort(byId), invalidCount, settings: settings ?? defaultSettings() };
}

/** For the full backup: every row must read, or the export stops instead of dropping one. */
export function readBirthdayBackupRows(rows: readonly unknown[]): {
  birthdays: BirthdayEntry[];
  birthdaySettings: BirthdaySettings;
} {
  const birthdays: BirthdayEntry[] = [];
  let birthdaySettings: BirthdaySettings | null = null;
  try {
    for (const row of rows) {
      if (isSettingsRow(row)) birthdaySettings = parseBirthdaySettings(ownField(row, 'settings'));
      else birthdays.push(parseBirthdayEntry(row));
    }
  } catch (error) {
    throw new DatabaseError('INVALID_DATA', '生日数据有损坏，无法导出备份。', error);
  }
  return {
    birthdays: birthdays.sort(byId),
    birthdaySettings: birthdaySettings ?? defaultSettings(),
  };
}

/** For a version 12 or later backup, before any write: every entry strict, ids unique. */
export function readImportedBirthdays(
  entries: readonly unknown[],
  settings: unknown,
): ImportedBirthdays {
  const parsed = entries.map((value, index) => {
    try {
      return parseBirthdayEntry(value);
    } catch (error) {
      throw new DatabaseError('INVALID_DATA', `备份里的第 ${index + 1} 个生日无效。`, error);
    }
  });
  if (new Set(parsed.map((entry) => entry.id)).size !== parsed.length)
    throw new DatabaseError('INVALID_DATA', '备份里有重复的生日。');
  return { entries: parsed, settings: parseBirthdaySettings(settings) };
}

/** Puts entries that differ from `before` and deletes the ones that are gone. */
export function writeBirthdayEntries(
  tx: IDBTransaction,
  before: readonly BirthdayEntry[],
  after: readonly BirthdayEntry[],
): boolean {
  const store = tx.objectStore(STORE_NAMES.birthdays);
  const prior = new Map(before.map((entry) => [entry.id, canonicalBirthdayJson(entry)]));
  const kept = new Set<string>();
  let changed = false;
  for (const entry of after) {
    kept.add(entry.id);
    if (prior.get(entry.id) === canonicalBirthdayJson(entry)) continue;
    store.put(entry);
    changed = true;
  }
  for (const entry of before) {
    if (kept.has(entry.id)) continue;
    store.delete(entry.id);
    changed = true;
  }
  return changed;
}

export function writeBirthdaySettings(tx: IDBTransaction, settings: BirthdaySettings): void {
  tx.objectStore(STORE_NAMES.birthdays).put({ id: BIRTHDAY_SETTINGS_ROW_ID, settings });
}

/** Writes merged settings only when they differ. True when something was written. */
export function mergeStoredBirthdaySettings(
  tx: IDBTransaction,
  local: BirthdaySettings,
  incoming: BirthdaySettings,
): boolean {
  const merged = mergeBirthdaySettings(local, incoming);
  if (sameSettings(merged, local)) return false;
  writeBirthdaySettings(tx, merged);
  return true;
}

/**
 * A version 12 backup's birthdays, inside the import transaction. Merge keeps the newer copy per
 * id, and a backup record this desktop deleted is restamped so it comes back. Replace writes the
 * backup's rows into the store the caller has cleared, restamping the same way against the rows
 * read before the clear. Ids refused by the accepted live limit fail the whole import.
 */
export function importBirthdayBackup(
  tx: IDBTransaction,
  mode: 'merge' | 'replace',
  local: StoredBirthdays,
  backup: ImportedBirthdays,
  now: Date,
): void {
  if (mode === 'merge') {
    const merged = mergeImportedBirthdays(local.entries, backup.entries, now);
    refuseOverLimit(merged.rejectedIds);
    const entriesChanged = writeBirthdayEntries(tx, local.entries, merged.entries);
    const settingsChanged = mergeStoredBirthdaySettings(tx, local.settings, backup.settings);
    if (entriesChanged || settingsChanged) bumpContentRevision(tx);
    return;
  }
  const restored = new Set(backup.entries.filter((entry) => !entry.deleted).map(({ id }) => id));
  const deleted = local.entries.filter((entry) => entry.deleted && restored.has(entry.id));
  const replaced = mergeImportedBirthdays(deleted, backup.entries, now);
  refuseOverLimit(replaced.rejectedIds);
  writeBirthdayEntries(tx, [], replaced.entries);
  writeBirthdaySettings(tx, backup.settings);
  bumpContentRevision(tx);
}

function refuseOverLimit(rejectedIds: readonly string[]): void {
  if (rejectedIds.length === 0) return;
  throw new DatabaseError(
    'CONFLICT',
    `有 ${rejectedIds.length} 个生日超出 ${MAX_ACCEPTED_LIVE_BIRTHDAYS} 个的上限，备份没有导入。`,
  );
}

/** Runs a model rule and reports its message as invalid data. */
function rule<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new DatabaseError(
      'INVALID_DATA',
      error instanceof Error && error.message ? error.message : '生日记录无效。',
      error,
    );
  }
}

/**
 * A tombstone for a row kept under a sync id that no longer reads. It is stamped after the row's
 * own stamp when that stamp is still valid, so the deletion wins against the copy it replaces.
 */
/**
 * The stored tombstones that beat an incoming entry, one per id, sorted by id. A tombstone that
 * wins a merge survives that merge, so each one is in `after`.
 */
function winningTombstones(
  incoming: readonly BirthdayEntry[],
  after: readonly BirthdayEntry[],
): BirthdayTombstone[] {
  const result = new Map(after.map((entry) => [entry.id, entry]));
  const winners = new Map<string, BirthdayTombstone>();
  for (const entry of incoming) {
    const kept = result.get(entry.id);
    if (kept?.deleted !== true) continue;
    if (canonicalBirthdayJson(kept) === canonicalBirthdayJson(entry)) continue;
    winners.set(kept.id, kept);
  }
  return [...winners.values()].sort((left, right) => compareCodeUnits(left.id, right.id));
}

function tombstoneForUnreadable(id: string, row: unknown, now: Date): BirthdayTombstone {
  const previous = isRecord(row) ? ownField(row, 'updatedAt') : undefined;
  return {
    id,
    schemaVersion: BIRTHDAY_SCHEMA_VERSION,
    deleted: true,
    updatedAt: nextBirthdayStamp(isBirthdayTimestamp(previous) ? previous : null, now),
  };
}

async function requireEpoch(tx: IDBTransaction, epoch: string): Promise<void> {
  const row: unknown = await requestResult(tx.objectStore(STORE_NAMES.wallet).get(SYNC_EPOCH_KEY));
  if (!isRecord(row) || row.value !== epoch) throw new SyncEpochError('电脑数据已更换。');
}

function storageError(error: unknown): unknown {
  if (error instanceof DatabaseError || error instanceof SyncEpochError) return error;
  return new DatabaseError('TRANSACTION_FAILED', '生日没有保存，请重试。', error);
}

function randomId(): string {
  return crypto.randomUUID();
}

export class BirthdayRepository {
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;

  constructor(
    private readonly database: DatabaseOpener,
    options: BirthdayRepositoryOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? randomId;
  }

  private async read<T>(
    work: (tx: IDBTransaction) => Promise<T>,
    stores: string[] = [STORE_NAMES.birthdays],
  ): Promise<T> {
    const tx = (await this.database.open()).transaction(stores, 'readonly');
    const done = transactionComplete(tx);
    try {
      const result = await work(tx);
      await done;
      return result;
    } catch (error) {
      await done.catch(() => undefined);
      if (error instanceof DatabaseError || error instanceof SyncEpochError) throw error;
      throw new DatabaseError('TRANSACTION_FAILED', '生日读取失败，请重试。', error);
    }
  }

  /**
   * One transaction over the birthdays and the wallet. The content revision moves only when
   * `work` reports a change, and not at all when it throws.
   */
  private async write<T>(
    work: (tx: IDBTransaction) => Promise<{ result: T; changed: boolean }>,
  ): Promise<T> {
    const tx = (await this.database.open()).transaction(
      [STORE_NAMES.birthdays, STORE_NAMES.wallet],
      'readwrite',
    );
    const done = transactionComplete(tx);
    try {
      const { result, changed } = await work(tx);
      if (changed) bumpContentRevision(tx);
      await done;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* Already closed. */
      }
      await done.catch(() => undefined);
      throw storageError(error);
    }
  }

  async list(): Promise<BirthdayList> {
    return this.read(async (tx) => {
      const stored = await readStoredBirthdays(tx);
      return {
        birthdays: stored.entries.filter((entry): entry is BirthdayRecord => !entry.deleted),
        invalidCount: stored.invalidCount,
      };
    });
  }

  async getSettings(): Promise<BirthdaySettings> {
    return this.read(async (tx) => {
      const row: unknown = await requestResult(
        tx.objectStore(STORE_NAMES.birthdays).get(BIRTHDAY_SETTINGS_ROW_ID),
      );
      return (isSettingsRow(row) ? readSettingsRow(row) : null) ?? defaultSettings();
    });
  }

  /**
   * Every readable entry, tombstones included, in id order. Unreadable rows are left out. With
   * `epoch`, the same read checks the sync epoch and throws SyncEpochError when it differs, so a
   * pull never pairs one epoch's task snapshot with another epoch's birthdays.
   */
  async getReplica(epoch?: string): Promise<StoredBirthdayReplica> {
    return this.read(
      async (tx) => {
        if (epoch !== undefined) await requireEpoch(tx, epoch);
        const stored = await readStoredBirthdays(tx);
        return {
          version: BIRTHDAY_REPLICA_VERSION,
          entries: stored.entries,
          settings: stored.settings,
        };
      },
      epoch === undefined ? [STORE_NAMES.birthdays] : [STORE_NAMES.birthdays, STORE_NAMES.wallet],
    );
  }

  async create(input: BirthdayInput): Promise<BirthdayRecord> {
    const id = this.idGenerator();
    const now = this.clock();
    return this.write(async (tx) => {
      const store = tx.objectStore(STORE_NAMES.birthdays);
      // Counted inside the write, so two windows cannot both add the 500th.
      const stored = await readStoredBirthdays(tx);
      if (stored.entries.filter((entry) => !entry.deleted).length >= MAX_LIVE_BIRTHDAYS)
        throw new DatabaseError('CONFLICT', `生日已有 ${MAX_LIVE_BIRTHDAYS} 个，不能再添加。`);
      const existing: unknown = isSyncId(id) ? await requestResult(store.get(id)) : undefined;
      const prior = existing === undefined ? null : readBirthdayEntry(existing);
      if (existing !== undefined && (prior === null || !prior.deleted))
        throw new DatabaseError('CONFLICT', '生日编号重复，请重试。');
      const record = rule(() => createBirthdayRecord(id, input, now, prior?.updatedAt ?? null));
      store.put(record);
      return { result: record, changed: true };
    });
  }

  /** Keeps createdAt. Saving the same content again writes nothing. */
  async update(id: string, input: BirthdayInput): Promise<BirthdayRecord> {
    const now = this.clock();
    return this.write(async (tx) => {
      const store = tx.objectStore(STORE_NAMES.birthdays);
      const existing: unknown = isSyncId(id) ? await requestResult(store.get(id)) : undefined;
      if (existing === undefined) throw new DatabaseError('NOT_FOUND', NOT_FOUND_MESSAGE);
      const prior = readBirthdayEntry(existing);
      if (prior === null) throw new DatabaseError('INVALID_DATA', UNREADABLE_MESSAGE);
      if (prior.deleted) throw new DatabaseError('NOT_FOUND', NOT_FOUND_MESSAGE);
      const next = rule(() => updateBirthdayRecord(prior, input, now));
      if (
        canonicalBirthdayJson({ ...next, updatedAt: prior.updatedAt }) ===
        canonicalBirthdayJson(prior)
      )
        return { result: prior, changed: false };
      store.put(next);
      return { result: next, changed: true };
    });
  }

  /**
   * Leaves a tombstone, also in place of a row that no longer reads. Removing an absent or already
   * removed birthday changes nothing.
   */
  async remove(id: string): Promise<void> {
    const now = this.clock();
    await this.write(async (tx) => {
      const store = tx.objectStore(STORE_NAMES.birthdays);
      const existing: unknown = isSyncId(id) ? await requestResult(store.get(id)) : undefined;
      if (existing === undefined) return { result: undefined, changed: false };
      const prior = readBirthdayEntry(existing);
      if (prior?.deleted) return { result: undefined, changed: false };
      store.put(
        rule(() =>
          prior === null ? tombstoneForUnreadable(id, existing, now) : tombstoneFor(prior, now),
        ),
      );
      return { result: undefined, changed: true };
    });
  }

  /**
   * Deletes every stored entry row that cannot be read and rewrites a settings row that fails the
   * strict reader with the settings getSettings shows. Afterwards list() counts none and the full
   * backup can be exported again. A deleted row leaves no tombstone, so a readable copy held by
   * the phone comes back at its next sync. Returns how many rows were repaired.
   */
  async discardUnreadable(): Promise<number> {
    return this.write(async (tx) => {
      const store = tx.objectStore(STORE_NAMES.birthdays);
      const [keys, rows] = await Promise.all([
        requestResult(store.getAllKeys()),
        requestResult<unknown[]>(store.getAll()),
      ]);
      let repaired = 0;
      rows.forEach((row, index) => {
        if (isSettingsRow(row)) {
          if (isReadableSettingsRow(row)) return;
          writeBirthdaySettings(tx, readSettingsRow(row) ?? defaultSettings());
        } else {
          const key = keys[index];
          if (readBirthdayEntry(row) !== null || key === undefined) return;
          store.delete(key);
        }
        repaired += 1;
      });
      return { result: repaired, changed: repaired > 0 };
    });
  }

  async setFeature(enabled: boolean): Promise<BirthdaySettings> {
    if (typeof enabled !== 'boolean') throw new DatabaseError('INVALID_DATA', '开关状态无效。');
    const now = this.clock();
    return this.write(async (tx) => {
      const { settings } = await this.storedSettings(tx);
      if (settings.feature.enabled === enabled) return { result: settings, changed: false };
      const next = rule(() => setBirthdayFeature(settings, enabled, now));
      writeBirthdaySettings(tx, next);
      return { result: next, changed: true };
    });
  }

  async setReminders(changes: BirthdayReminderChanges): Promise<BirthdaySettings> {
    const now = this.clock();
    return this.write(async (tx) => {
      const { settings } = await this.storedSettings(tx);
      const next = rule(() => setBirthdayReminders(settings, changes, now));
      if (sameReminders(next.reminders, settings.reminders))
        return { result: settings, changed: false };
      writeBirthdaySettings(tx, next);
      return { result: next, changed: true };
    });
  }

  /**
   * Merges another device's entries and settings. Only rows that changed are written, and rows the
   * merge pruned are deleted. With `epoch`, the write first checks the sync epoch in the same
   * transaction and throws SyncEpochError, writing nothing, when it differs.
   */
  async mergeReplica(
    entries: readonly BirthdayEntry[],
    settings: BirthdaySettings | null,
    epoch?: string,
  ): Promise<BirthdayReplicaMerge> {
    const incoming = entries.map((entry) => {
      const read = readBirthdayEntry(entry);
      if (read === null) throw new DatabaseError('INVALID_DATA', '生日记录无效。');
      return read;
    });
    const incomingSettings = settings === null ? null : readBirthdaySettings(settings);
    if (settings !== null && incomingSettings === null)
      throw new DatabaseError('INVALID_DATA', '生日设置无效。');
    return this.write(async (tx) => {
      if (epoch !== undefined) await requireEpoch(tx, epoch);
      const stored = await readStoredBirthdays(tx);
      const merged = mergeBirthdayEntries(stored.entries, incoming);
      let changed = writeBirthdayEntries(tx, stored.entries, merged.entries);
      if (incomingSettings !== null)
        changed = mergeStoredBirthdaySettings(tx, stored.settings, incomingSettings) || changed;
      const ids = new Set(incoming.map((entry) => entry.id));
      return {
        result: {
          merged: ids.size - merged.rejectedIds.length,
          rejectedIds: merged.rejectedIds,
          tombstones: winningTombstones(incoming, merged.entries),
          changed,
        },
        changed,
      };
    });
  }

  private async storedSettings(tx: IDBTransaction): Promise<{ settings: BirthdaySettings }> {
    const row: unknown = await requestResult(
      tx.objectStore(STORE_NAMES.birthdays).get(BIRTHDAY_SETTINGS_ROW_ID),
    );
    return { settings: (isSettingsRow(row) ? readSettingsRow(row) : null) ?? defaultSettings() };
  }
}
