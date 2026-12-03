import {
  BIRTHDAY_SCHEMA_VERSION,
  MAX_LIVE_BIRTHDAYS,
  birthdayInputIssues,
  compareCodeUnits,
  createBirthdayRecord,
  isBirthdayTimestamp,
  nextBirthdayStamp,
  ownField,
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
  compareBirthdayEntries,
  mergeBirthdayEntries,
  mergeBirthdaySettings,
  readBirthdayReplica,
  readBirthdaySettings,
  setBirthdayFeature,
  setBirthdayReminders,
  type BirthdayReminderChanges,
  type BirthdayReminderSettings,
  type BirthdaySettings,
} from '../models/birthday-replica';
import { isRecord, isSyncId } from '../sync/protocol';
import { requestResult } from './idb';

/** The phone's birthday store inside the valrecall-mobile database. */
export const MOBILE_BIRTHDAY_STORE = 'birthdays';
/** The id of the one settings row. Entry ids are sync ids, which cannot contain '#'. */
export const MOBILE_BIRTHDAY_SETTINGS_ID = '#settings';
export const MOBILE_BIRTHDAY_ROW_VERSION = 1 as const;

const NOT_CONNECTED_MESSAGE = '先连接电脑。';
const NOT_FOUND_MESSAGE = '这个生日已删除。';
const UNREADABLE_MESSAGE = '这个生日的记录无法读取。';

/**
 * Two marks per row, both cleared by a local write. syncedEpoch names the computer epoch whose
 * desktop holds this version or a newer one; refusedEpoch the epoch whose desktop refused this
 * exact version. A row is pending for epoch P when neither mark is P.
 */
export interface MobileBirthdayMarks {
  syncedEpoch: string | null;
  refusedEpoch: string | null;
}

export interface MobileBirthdayRow extends MobileBirthdayMarks {
  version: typeof MOBILE_BIRTHDAY_ROW_VERSION;
  id: string;
  entry: BirthdayEntry;
}

export interface MobileBirthdaySettingsRow extends MobileBirthdayMarks {
  version: typeof MOBILE_BIRTHDAY_ROW_VERSION;
  id: typeof MOBILE_BIRTHDAY_SETTINGS_ID;
  settings: BirthdaySettings;
}

export interface MobileBirthdayState {
  /** The accepted computer epoch; null before the phone accepted one. */
  epoch: string | null;
  /** Live records in id order. */
  birthdays: BirthdayRecord[];
  /** The stored settings, or the defaults when there are none or they cannot be read. */
  settings: BirthdaySettings;
  /** Rows that cannot be read, a settings row that fails the strict reader included. */
  invalidCount: number;
  /** Rows, the settings row included, still to send to the current epoch's computer. */
  pendingCount: number;
  /** Rows the current epoch's computer refused. They are not sent again until they change. */
  refusedCount: number;
}

export interface MobileBirthdayPending {
  /** The accepted computer epoch at the time of the read. */
  epoch: string | null;
  /** Pending entries, tombstones included, in id order. */
  entries: BirthdayEntry[];
  /** The settings when their row is pending, otherwise null. */
  settings: BirthdaySettings | null;
}

export interface MobileBirthdayMergeResult {
  /** Rows that took the computer's entry. */
  merged: number;
  /** Live ids from the computer that the accepted limit kept out, in id order. */
  rejectedIds: string[];
  /** Unreadable or surplus items the reader dropped from the block. */
  droppedCount: number;
}

export type MobileBirthdayErrorCode =
  | 'NOT_CONNECTED'
  | 'EPOCH_CHANGED'
  | 'LIMIT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_DATA'
  | 'STORAGE_FAILED';

export class MobileBirthdayError extends Error {
  constructor(
    readonly code: MobileBirthdayErrorCode,
    message: string,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
  }
}

/** What the repository needs from the phone database: one transaction and the accepted epoch. */
export interface MobileBirthdayDatabase {
  transact<T>(
    mode: IDBTransactionMode,
    action: (epoch: string | null, transaction: IDBTransaction) => T | Promise<T>,
  ): Promise<T>;
}

export interface MobileBirthdayRepositoryOptions {
  clock?: () => Date;
  idGenerator?: () => string;
}

interface StoredBirthdays {
  /** Readable entry rows by id. */
  rows: Map<string, MobileBirthdayRow>;
  /** Entry rows that fail the reader, with their keys. */
  unreadable: [IDBValidKey, unknown][];
  /** The settings row read leniently; null when there is none. */
  settings: MobileBirthdaySettingsRow | null;
  /** True when a settings row exists but fails the strict reader. */
  settingsInvalid: boolean;
}

function defaultSettings(): BirthdaySettings {
  return structuredClone(DEFAULT_BIRTHDAY_SETTINGS);
}

function byId(left: BirthdayEntry, right: BirthdayEntry): number {
  return compareCodeUnits(left.id, right.id);
}

function readMark(value: unknown): string | null | undefined {
  if (value === null) return null;
  return isSyncId(value) ? value : undefined;
}

function entryRow(
  entry: BirthdayEntry,
  syncedEpoch: string | null = null,
  refusedEpoch: string | null = null,
): MobileBirthdayRow {
  return { version: MOBILE_BIRTHDAY_ROW_VERSION, id: entry.id, entry, syncedEpoch, refusedEpoch };
}

function settingsRow(
  settings: BirthdaySettings,
  syncedEpoch: string | null = null,
  refusedEpoch: string | null = null,
): MobileBirthdaySettingsRow {
  return {
    version: MOBILE_BIRTHDAY_ROW_VERSION,
    id: MOBILE_BIRTHDAY_SETTINGS_ID,
    settings,
    syncedEpoch,
    refusedEpoch,
  };
}

function readEntryRow(value: unknown): MobileBirthdayRow | null {
  if (!isRecord(value) || ownField(value, 'version') !== MOBILE_BIRTHDAY_ROW_VERSION) return null;
  const id = ownField(value, 'id');
  const entry = readBirthdayEntry(ownField(value, 'entry'));
  const syncedEpoch = readMark(ownField(value, 'syncedEpoch'));
  const refusedEpoch = readMark(ownField(value, 'refusedEpoch'));
  if (
    !isSyncId(id) ||
    entry === null ||
    entry.id !== id ||
    syncedEpoch === undefined ||
    refusedEpoch === undefined
  )
    return null;
  return entryRow(entry, syncedEpoch, refusedEpoch);
}

function sameRegister(raw: unknown, read: object): boolean {
  if (!isRecord(raw)) return false;
  return Object.entries(read).every(([key, value]) => ownField(raw, key) === value);
}

/**
 * The settings row with lenient settings. It is valid only when both registers pass as stored
 * and both marks read; an invalid row keeps no marks, so its settings count as pending.
 */
function readSettingsRow(value: unknown): { row: MobileBirthdaySettingsRow; valid: boolean } {
  if (!isRecord(value)) return { row: settingsRow(defaultSettings()), valid: false };
  const raw = ownField(value, 'settings');
  const settings = readBirthdaySettings(raw);
  const syncedEpoch = readMark(ownField(value, 'syncedEpoch'));
  const refusedEpoch = readMark(ownField(value, 'refusedEpoch'));
  if (
    settings === null ||
    ownField(value, 'version') !== MOBILE_BIRTHDAY_ROW_VERSION ||
    !isRecord(raw) ||
    !sameRegister(ownField(raw, 'feature'), settings.feature) ||
    !sameRegister(ownField(raw, 'reminders'), settings.reminders) ||
    syncedEpoch === undefined ||
    refusedEpoch === undefined
  )
    return { row: settingsRow(settings ?? defaultSettings()), valid: false };
  return { row: settingsRow(settings, syncedEpoch, refusedEpoch), valid: true };
}

async function readStored(transaction: IDBTransaction): Promise<StoredBirthdays> {
  const store = transaction.objectStore(MOBILE_BIRTHDAY_STORE);
  const [keys, values] = await Promise.all([
    requestResult(store.getAllKeys()),
    requestResult<unknown[]>(store.getAll()),
  ]);
  const stored: StoredBirthdays = {
    rows: new Map(),
    unreadable: [],
    settings: null,
    settingsInvalid: false,
  };
  for (let index = 0; index < values.length; index += 1) {
    const key = keys[index];
    const value = values[index];
    if (key === undefined) continue;
    if (key === MOBILE_BIRTHDAY_SETTINGS_ID) {
      const { row, valid } = readSettingsRow(value);
      stored.settings = row;
      stored.settingsInvalid = !valid;
      continue;
    }
    const row = readEntryRow(value);
    if (row === null || row.id !== key) stored.unreadable.push([key, value]);
    else stored.rows.set(row.id, row);
  }
  return stored;
}

function isPending(marks: MobileBirthdayMarks, epoch: string): boolean {
  return marks.syncedEpoch !== epoch && marks.refusedEpoch !== epoch;
}

function sameRow(left: MobileBirthdayRow, right: MobileBirthdayRow): boolean {
  return (
    left.syncedEpoch === right.syncedEpoch &&
    left.refusedEpoch === right.refusedEpoch &&
    canonicalBirthdayJson(left.entry) === canonicalBirthdayJson(right.entry)
  );
}

function remindersKey(reminders: BirthdayReminderSettings): string {
  return JSON.stringify([
    reminders.dailyTime,
    reminders.dayBefore,
    reminders.weekBefore,
    reminders.wishLeadMinutes,
  ]);
}

/** Every field of the settings in a fixed order. */
function settingsKey(settings: BirthdaySettings): string {
  return JSON.stringify([
    settings.version,
    settings.feature.enabled,
    settings.feature.updatedAt,
    remindersKey(settings.reminders),
    settings.reminders.updatedAt,
  ]);
}

function sameSettingsRow(left: MobileBirthdaySettingsRow, right: MobileBirthdaySettingsRow) {
  return (
    left.syncedEpoch === right.syncedEpoch &&
    left.refusedEpoch === right.refusedEpoch &&
    settingsKey(left.settings) === settingsKey(right.settings)
  );
}

/** A block the desktop sent as its whole replica: a version 1 object with an entries list. */
function isWholeReplica(block: unknown): boolean {
  return (
    isRecord(block) &&
    ownField(block, 'version') === BIRTHDAY_REPLICA_VERSION &&
    Array.isArray(ownField(block, 'entries'))
  );
}

function mergeRemoteSettings(
  store: IDBObjectStore,
  stored: StoredBirthdays,
  incoming: BirthdaySettings | null,
  epoch: string,
  whole: boolean,
): void {
  const local = stored.settings;
  if (incoming === null) {
    // The desktop's whole replica came without settings it was said to hold.
    if (whole && local !== null && !stored.settingsInvalid && local.syncedEpoch === epoch)
      store.put({ ...local, syncedEpoch: null });
    return;
  }
  const merged = mergeBirthdaySettings(local?.settings ?? defaultSettings(), incoming);
  const theirs = settingsKey(merged) === settingsKey(incoming);
  let next = theirs
    ? settingsRow(merged, epoch)
    : settingsRow(merged, local?.syncedEpoch ?? null, local?.refusedEpoch ?? null);
  // The desktop holds older settings than the ones it was said to hold: send them again.
  if (whole && !theirs && next.syncedEpoch === epoch) next = { ...next, syncedEpoch: null };
  if (local === null || stored.settingsInvalid || !sameSettingsRow(local, next)) store.put(next);
}

/**
 * Merges the birthdays block of a pull inside the caller's transaction (the one that stores the
 * task snapshot). Per id the M1 order decides. A row that ends up equal to the computer's copy is
 * synced for `epoch`; a row whose local version won keeps its marks. When the block is the
 * desktop's whole replica, a live row synced for `epoch` whose id it lacks is pending again.
 * Tombstones are pruned by the merge itself. The reader never throws on the block; storage
 * errors do, and abort the caller's transaction.
 */
export async function mergeRemoteBirthdays(
  transaction: IDBTransaction,
  epoch: string,
  block: unknown,
): Promise<MobileBirthdayMergeResult> {
  const replica = readBirthdayReplica(block);
  const whole = isWholeReplica(block);
  const stored = await readStored(transaction);
  const store = transaction.objectStore(MOBILE_BIRTHDAY_STORE);
  const remote = new Map(replica.entries.map((entry) => [entry.id, entry]));
  const result = mergeBirthdayEntries(
    [...stored.rows.values()].map((row) => row.entry),
    replica.entries,
  );
  let merged = 0;
  const kept = new Set<string>();
  for (const entry of result.entries) {
    kept.add(entry.id);
    const prior = stored.rows.get(entry.id);
    const theirs = remote.get(entry.id);
    const json = canonicalBirthdayJson(entry);
    let next: MobileBirthdayRow;
    if (theirs !== undefined && canonicalBirthdayJson(theirs) === json)
      next = entryRow(entry, epoch);
    else if (prior !== undefined) next = prior;
    else continue;
    if (whole && !entry.deleted && theirs === undefined && next.syncedEpoch === epoch)
      next = { ...next, syncedEpoch: null };
    if (prior === undefined || canonicalBirthdayJson(prior.entry) !== json) merged += 1;
    if (prior === undefined || !sameRow(prior, next)) store.put(next);
  }
  for (const id of stored.rows.keys()) if (!kept.has(id)) store.delete(id);
  mergeRemoteSettings(store, stored, replica.settings, epoch, whole);
  return { merged, rejectedIds: result.rejectedIds, droppedCount: replica.droppedCount };
}

function storageError(error: unknown, message: string): MobileBirthdayError {
  if (error instanceof MobileBirthdayError) return error;
  return new MobileBirthdayError('STORAGE_FAILED', message, error);
}

/** Runs a model rule and reports its message as invalid data. */
function rule<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new MobileBirthdayError(
      'INVALID_DATA',
      error instanceof Error && error.message ? error.message : '生日记录无效。',
      error,
    );
  }
}

function checkInput(input: BirthdayInput): void {
  const [issue] = rule(() => birthdayInputIssues(input));
  if (issue !== undefined) throw new MobileBirthdayError('INVALID_DATA', issue);
}

/** A tombstone in place of a row that no longer reads, stamped after the row's own stamp. */
function tombstoneForUnreadable(id: string, value: unknown, now: Date): BirthdayTombstone {
  const entry = isRecord(value) ? ownField(value, 'entry') : undefined;
  const previous = isRecord(entry) ? ownField(entry, 'updatedAt') : undefined;
  return {
    id,
    schemaVersion: BIRTHDAY_SCHEMA_VERSION,
    deleted: true,
    updatedAt: nextBirthdayStamp(isBirthdayTimestamp(previous) ? previous : null, now),
  };
}

/**
 * The phone's birthdays, kept in the same database as the task outbox. Every write needs a
 * computer the phone accepted once; after that it works offline. Writes clear the sync marks.
 */
export class MobileBirthdayRepository {
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;

  constructor(
    private readonly database: MobileBirthdayDatabase,
    options: MobileBirthdayRepositoryOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  }

  private async read<T>(work: (epoch: string | null, stored: StoredBirthdays) => T): Promise<T> {
    try {
      return await this.database.transact('readonly', async (epoch, transaction) =>
        work(epoch, await readStored(transaction)),
      );
    } catch (error) {
      throw storageError(error, '生日读取失败，请重试。');
    }
  }

  private async write<T>(
    work: (epoch: string, store: IDBObjectStore, stored: StoredBirthdays) => T,
  ): Promise<T> {
    try {
      return await this.database.transact('readwrite', async (epoch, transaction) => {
        if (epoch === null) throw new MobileBirthdayError('NOT_CONNECTED', NOT_CONNECTED_MESSAGE);
        const stored = await readStored(transaction);
        return work(epoch, transaction.objectStore(MOBILE_BIRTHDAY_STORE), stored);
      });
    } catch (error) {
      throw storageError(error, '生日没有保存，请重试。');
    }
  }

  async load(): Promise<MobileBirthdayState> {
    return this.read((epoch, stored) => {
      const birthdays: BirthdayRecord[] = [];
      let pendingCount = 0;
      let refusedCount = 0;
      for (const row of stored.rows.values()) {
        if (!row.entry.deleted) birthdays.push(row.entry);
        if (epoch === null) continue;
        if (row.refusedEpoch === epoch) refusedCount += 1;
        else if (isPending(row, epoch)) pendingCount += 1;
      }
      if (epoch !== null && stored.settings !== null && isPending(stored.settings, epoch))
        pendingCount += 1;
      return {
        epoch,
        birthdays: birthdays.sort(byId),
        settings: stored.settings?.settings ?? defaultSettings(),
        invalidCount: stored.unreadable.length + (stored.settingsInvalid ? 1 : 0),
        pendingCount,
        refusedCount,
      };
    });
  }

  /** Entries and settings to send to `epoch`'s computer. */
  async pending(epoch: string): Promise<MobileBirthdayPending> {
    return this.read((current, stored) => ({
      epoch: current,
      entries: [...stored.rows.values()]
        .filter((row) => isPending(row, epoch))
        .map((row) => row.entry)
        .sort(byId),
      settings:
        stored.settings !== null && isPending(stored.settings, epoch)
          ? stored.settings.settings
          : null,
    }));
  }

  async hasPending(epoch: string): Promise<boolean> {
    const { entries, settings } = await this.pending(epoch);
    return entries.length > 0 || settings !== null;
  }

  async create(input: BirthdayInput): Promise<BirthdayRecord> {
    const id = this.idGenerator();
    const now = this.clock();
    return this.write((_epoch, store, stored) => {
      checkInput(input);
      let live = 0;
      for (const row of stored.rows.values()) if (!row.entry.deleted) live += 1;
      if (live >= MAX_LIVE_BIRTHDAYS)
        throw new MobileBirthdayError('LIMIT', `生日已有 ${MAX_LIVE_BIRTHDAYS} 个，不能再添加。`);
      if (!isSyncId(id)) throw new MobileBirthdayError('INVALID_DATA', '生日记录无效。');
      const prior = stored.rows.get(id);
      if (stored.unreadable.some(([key]) => key === id) || (prior && !prior.entry.deleted))
        throw new MobileBirthdayError('CONFLICT', '生日编号重复，请重试。');
      const record = rule(() =>
        createBirthdayRecord(id, input, now, prior?.entry.updatedAt ?? null),
      );
      store.put(entryRow(record));
      return record;
    });
  }

  /** Keeps createdAt. Saving the same content again writes nothing and keeps the marks. */
  async update(id: string, input: BirthdayInput): Promise<BirthdayRecord> {
    const now = this.clock();
    return this.write((_epoch, store, stored) => {
      checkInput(input);
      const row = isSyncId(id) ? stored.rows.get(id) : undefined;
      if (row === undefined) {
        if (stored.unreadable.some(([key]) => key === id))
          throw new MobileBirthdayError('INVALID_DATA', UNREADABLE_MESSAGE);
        throw new MobileBirthdayError('NOT_FOUND', NOT_FOUND_MESSAGE);
      }
      const prior = row.entry;
      if (prior.deleted) throw new MobileBirthdayError('NOT_FOUND', NOT_FOUND_MESSAGE);
      const next = rule(() => updateBirthdayRecord(prior, input, now));
      if (
        canonicalBirthdayJson({ ...next, updatedAt: prior.updatedAt }) ===
        canonicalBirthdayJson(prior)
      )
        return prior;
      store.put(entryRow(next));
      return next;
    });
  }

  /**
   * Leaves a tombstone, also in place of a row that no longer reads. Removing an absent or already
   * removed birthday changes nothing.
   */
  async remove(id: string): Promise<void> {
    const now = this.clock();
    await this.write((_epoch, store, stored) => {
      if (!isSyncId(id)) return;
      const row = stored.rows.get(id);
      if (row !== undefined) {
        if (!row.entry.deleted) store.put(entryRow(rule(() => tombstoneFor(row.entry, now))));
        return;
      }
      const unreadable = stored.unreadable.find(([key]) => key === id);
      if (unreadable !== undefined)
        store.put(entryRow(rule(() => tombstoneForUnreadable(id, unreadable[1], now))));
    });
  }

  async setFeature(enabled: boolean): Promise<BirthdaySettings> {
    if (typeof enabled !== 'boolean')
      throw new MobileBirthdayError('INVALID_DATA', '开关状态无效。');
    const now = this.clock();
    return this.write((_epoch, store, stored) => {
      const settings = stored.settings?.settings ?? defaultSettings();
      if (settings.feature.enabled === enabled) return settings;
      const next = rule(() => setBirthdayFeature(settings, enabled, now));
      store.put(settingsRow(next));
      return next;
    });
  }

  async setReminders(changes: BirthdayReminderChanges): Promise<BirthdaySettings> {
    const now = this.clock();
    return this.write((_epoch, store, stored) => {
      const settings = stored.settings?.settings ?? defaultSettings();
      const next = rule(() => setBirthdayReminders(settings, changes, now));
      if (remindersKey(next.reminders) === remindersKey(settings.reminders)) return settings;
      store.put(settingsRow(next));
      return next;
    });
  }

  /**
   * Deletes every entry row that cannot be read and rewrites a settings row that fails the strict
   * reader with the settings load() shows. A deleted row leaves no tombstone, so a readable copy
   * on the computer comes back at the next sync. Returns how many rows were repaired.
   */
  async discardUnreadable(): Promise<number> {
    return this.write((_epoch, store, stored) => {
      for (const [key] of stored.unreadable) store.delete(key);
      if (stored.settingsInvalid && stored.settings !== null)
        store.put(settingsRow(stored.settings.settings));
      return stored.unreadable.length + (stored.settingsInvalid ? 1 : 0);
    });
  }

  /**
   * Records the computer's answer to one birthdays request. A sent row becomes synced only while it
   * still equals what was sent, so an edit made during the request stays pending; a skipped id is
   * marked refused under the same check. Returned tombstones beat the sent copies on the computer,
   * so each one is stored at once as synced unless the local row is newer. Nothing is pruned here.
   */
  async markPushed(
    epoch: string,
    sent: readonly BirthdayEntry[],
    sentSettings: BirthdaySettings | null,
    skippedIds: readonly string[],
    tombstones: readonly BirthdayTombstone[],
  ): Promise<void> {
    await this.write((current, store, stored) => {
      if (current !== epoch) throw new MobileBirthdayError('EPOCH_CHANGED', '电脑数据已更换。');
      const skipped = new Set(skippedIds);
      const rows = new Map(stored.rows);
      for (const entry of sent) {
        const row = rows.get(entry.id);
        if (row === undefined || canonicalBirthdayJson(row.entry) !== canonicalBirthdayJson(entry))
          continue;
        const next = skipped.has(entry.id)
          ? { ...row, refusedEpoch: epoch }
          : entryRow(row.entry, epoch);
        rows.set(entry.id, next);
        store.put(next);
      }
      for (const tombstone of tombstones) {
        const row = rows.get(tombstone.id);
        if (row !== undefined && compareBirthdayEntries(row.entry, tombstone) > 0) continue;
        const next = entryRow(tombstone, epoch);
        if (row !== undefined && sameRow(row, next)) continue;
        rows.set(tombstone.id, next);
        store.put(next);
      }
      const local = stored.settings;
      if (
        sentSettings !== null &&
        local !== null &&
        !stored.settingsInvalid &&
        settingsKey(local.settings) === settingsKey(sentSettings)
      )
        store.put(settingsRow(local.settings, epoch));
    });
  }
}
