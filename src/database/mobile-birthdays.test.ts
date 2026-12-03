// @vitest-environment node

import { IDBFactory, IDBObjectStore as FakeObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BirthdayEntry,
  BirthdayInput,
  BirthdayRecord,
  BirthdayTombstone,
} from '../models/birthday';
import { DEFAULT_BIRTHDAY_SETTINGS, type BirthdaySettings } from '../models/birthday-replica';
import { DEFAULT_ALLOWANCE } from '../shared/allowance';
import type { SyncSnapshot } from '../sync/contracts';
import { requestResult, transactionComplete } from './idb';
import {
  MOBILE_BIRTHDAY_SETTINGS_ID,
  MOBILE_BIRTHDAY_STORE,
  MobileBirthdayRepository,
} from './mobile-birthdays';
import { MobileRepository } from './mobile-repository';

const T0 = '2026-11-14T09:00:00.000Z';
const DATABASE = 'phone-birthdays';

function minutesAfter(minutes: number): Date {
  return new Date(Date.parse(T0) + minutes * 60_000);
}

function snapshot(epoch = 'epoch-1', sequence = 1, contentRevision = 'revision-1'): SyncSnapshot {
  return {
    version: 2,
    sequence,
    contentRevision,
    epoch,
    generatedAt: T0,
    timeZone: 'Asia/Shanghai',
    tasks: [],
    completions: [],
    occurrences: [],
    taskSkips: [],
    wallet: structuredClone(DEFAULT_ALLOWANCE),
  };
}

function input(changes: Partial<BirthdayInput> = {}): BirthdayInput {
  return {
    name: '妈妈',
    month: 3,
    day: 5,
    birthYear: null,
    wish: '生日快乐',
    note: null,
    wishReminder: false,
    ...changes,
  };
}

function record(changes: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id: 'birthday-one',
    schemaVersion: 1,
    deleted: false,
    createdAt: T0,
    updatedAt: T0,
    ...input(),
    ...changes,
  };
}

function tombstone(id: string, updatedAt: string): BirthdayTombstone {
  return { id, schemaVersion: 1, deleted: true, updatedAt };
}

function row(entry: BirthdayEntry, syncedEpoch: string | null, refusedEpoch: string | null = null) {
  return { version: 1, id: entry.id, entry, syncedEpoch, refusedEpoch };
}

function settingsAt(enabled: boolean, updatedAt: string): BirthdaySettings {
  return {
    ...structuredClone(DEFAULT_BIRTHDAY_SETTINGS),
    feature: { enabled, updatedAt },
  };
}

function block(entries: unknown[], settings: BirthdaySettings | null = null) {
  return { version: 1, entries, settings };
}

let factory: IDBFactory;
let now: Date;
let repository: MobileRepository;
let birthdays: MobileBirthdayRepository;
const opened: { close(): void }[] = [];

beforeEach(() => {
  factory = new IDBFactory();
  now = new Date(T0);
  let operations = 0;
  let ids = 0;
  repository = new MobileRepository({
    indexedDBFactory: factory,
    databaseName: DATABASE,
    clock: () => now,
    idGenerator: () => `operation-${++operations}`,
  });
  birthdays = new MobileBirthdayRepository(repository, {
    clock: () => now,
    idGenerator: () => `birthday-${++ids}`,
  });
  opened.push(repository);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const connection of opened.splice(0)) connection.close();
});

async function rawDatabase(): Promise<IDBDatabase> {
  const database = await requestResult(factory.open(DATABASE, 4));
  opened.push(database);
  return database;
}

async function rawRows(): Promise<unknown[]> {
  const database = await rawDatabase();
  const transaction = database.transaction(MOBILE_BIRTHDAY_STORE, 'readonly');
  const done = transactionComplete(transaction);
  const rows = await requestResult<unknown[]>(
    transaction.objectStore(MOBILE_BIRTHDAY_STORE).getAll(),
  );
  await done;
  return rows;
}

async function putRaw(values: unknown[]): Promise<void> {
  const database = await rawDatabase();
  const transaction = database.transaction(MOBILE_BIRTHDAY_STORE, 'readwrite');
  const done = transactionComplete(transaction);
  for (const value of values) transaction.objectStore(MOBILE_BIRTHDAY_STORE).put(value);
  await done;
}

async function rawRow(id: string): Promise<unknown> {
  return (await rawRows()).find(
    (value) => typeof value === 'object' && value !== null && 'id' in value && value.id === id,
  );
}

async function connect(epoch = 'epoch-1'): Promise<void> {
  await repository.applySnapshot(snapshot(epoch));
}

describe('phone database version 4', () => {
  it('upgrades a version 3 database, keeping the four stores and their rows', async () => {
    const old = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DATABASE, 3);
      request.addEventListener('upgradeneeded', () => {
        for (const name of ['state', 'outbox', 'archives', 'drafts'])
          request.result.createObjectStore(name, { keyPath: 'id' });
        request.transaction!.objectStore('drafts').createIndex('by-scope', 'scope');
      });
      request.addEventListener('success', () => resolve(request.result));
      request.addEventListener('error', () => reject(request.error));
    });
    const transaction = old.transaction(['state', 'outbox', 'archives', 'drafts'], 'readwrite');
    const done = transactionComplete(transaction);
    const spend = {
      id: 'spend-1',
      epoch: 'epoch-1',
      operation: { id: 'spend-1', kind: 'spend-allowance', at: T0, amount: 3, note: '点心' },
      attempted: false,
      status: 'pending',
      receipt: null,
      sequence: 1,
    };
    const draft = {
      schemaVersion: 1,
      id: 'draft-1',
      scope: 'mobile-task',
      revision: 1,
      updatedAt: T0,
      summary: '读书',
      payload: { title: '读书' },
    };
    transaction.objectStore('state').put({
      id: 'current',
      epoch: 'epoch-1',
      snapshot: snapshot(),
      nextSequence: 2,
    });
    transaction.objectStore('outbox').put(spend);
    transaction
      .objectStore('archives')
      .put({ id: 'archive-1', epoch: 'epoch-0', archivedAt: T0, snapshot: snapshot('epoch-0') });
    transaction.objectStore('drafts').put(draft);
    await done;
    old.close();

    const state = await repository.load();
    expect(state).toMatchObject({ epoch: 'epoch-1', snapshot: snapshot() });
    expect(state.outbox.map((entry) => entry.id)).toEqual(['spend-1']);
    expect(state.archives.map((entry) => entry.id)).toEqual(['archive-1']);
    const database = await repository.open();
    expect(database.version).toBe(4);
    expect([...database.objectStoreNames].sort()).toEqual([
      'archives',
      'birthdays',
      'drafts',
      'outbox',
      'state',
    ]);
    const read = database.transaction('drafts', 'readonly');
    const readDone = transactionComplete(read);
    expect(
      await requestResult(read.objectStore('drafts').index('by-scope').getAll('mobile-task')),
    ).toEqual([draft]);
    await readDone;
    // The upgraded phone has accepted a computer, so birthdays work at once.
    await birthdays.setFeature(true);
    expect((await birthdays.load()).settings.feature.enabled).toBe(true);
  });
});

describe('phone birthday writes', () => {
  it('needs a computer the phone accepted once', async () => {
    expect(await birthdays.load()).toEqual({
      epoch: null,
      birthdays: [],
      settings: DEFAULT_BIRTHDAY_SETTINGS,
      invalidCount: 0,
      pendingCount: 0,
      refusedCount: 0,
    });
    const refused = { code: 'NOT_CONNECTED', message: '先连接电脑。' };
    await expect(birthdays.create(input())).rejects.toMatchObject(refused);
    await expect(birthdays.update('birthday-1', input())).rejects.toMatchObject(refused);
    await expect(birthdays.remove('birthday-1')).rejects.toMatchObject(refused);
    await expect(birthdays.setFeature(true)).rejects.toMatchObject(refused);
    await expect(birthdays.setReminders({ dailyTime: '08:00' })).rejects.toMatchObject(refused);
    await expect(birthdays.discardUnreadable()).rejects.toMatchObject(refused);
    expect(await rawRows()).toEqual([]);

    await connect();
    // Accepting a new computer clears the snapshot, not the gate.
    await repository.acceptNewEpoch('epoch-2');
    expect((await repository.load()).snapshot).toBeNull();
    const created = await birthdays.create(input({ name: ' Alex ' }));
    // The refused create above used the first id.
    expect(created).toMatchObject({ id: 'birthday-2', name: 'Alex', updatedAt: T0 });
    expect(await rawRow('birthday-2')).toEqual(row(created, null));
  });

  it('clears both marks on every write and keeps them on a write that changes nothing', async () => {
    await connect();
    const created = await birthdays.create(input());
    await birthdays.setFeature(true);
    const settings = (await birthdays.load()).settings;
    await birthdays.markPushed('epoch-1', [created], settings, [], []);
    expect(await birthdays.load()).toMatchObject({ pendingCount: 0, refusedCount: 0 });

    expect(await birthdays.update(created.id, input())).toEqual(created);
    expect(await birthdays.setFeature(true)).toEqual(settings);
    expect(await birthdays.setReminders({ dailyTime: '09:00' })).toEqual(settings);
    expect((await birthdays.load()).pendingCount).toBe(0);

    now = minutesAfter(1);
    const edited = await birthdays.update(created.id, input({ wish: '万事如意' }));
    expect(edited).toMatchObject({ createdAt: T0, updatedAt: minutesAfter(1).toISOString() });
    expect(await rawRow(created.id)).toEqual(row(edited, null));
    await birthdays.markPushed('epoch-1', [edited], null, [created.id], []);
    expect(await rawRow(created.id)).toMatchObject({ syncedEpoch: null, refusedEpoch: 'epoch-1' });

    now = minutesAfter(2);
    await birthdays.remove(created.id);
    expect(await rawRow(created.id)).toEqual(
      row(tombstone(created.id, minutesAfter(2).toISOString()), null),
    );
    await birthdays.remove(created.id);
    await birthdays.remove('birthday-absent');
    expect(await birthdays.load()).toMatchObject({ birthdays: [], pendingCount: 1 });

    await birthdays.setReminders({ dailyTime: '08:30', wishLeadMinutes: 10 });
    expect(await rawRow(MOBILE_BIRTHDAY_SETTINGS_ID)).toMatchObject({
      settings: { reminders: { dailyTime: '08:30', wishLeadMinutes: 10 } },
      syncedEpoch: null,
      refusedEpoch: null,
    });
    await birthdays.setFeature(false);
    expect((await birthdays.load()).settings.feature).toEqual({
      enabled: false,
      updatedAt: minutesAfter(2).toISOString(),
    });
  });

  it('checks the input and the 500 live limit inside the write', async () => {
    await connect();
    await expect(birthdays.create(input({ name: ' ' }))).rejects.toMatchObject({
      code: 'INVALID_DATA',
      message: '请填写名字。',
    });
    await expect(birthdays.create(input({ month: 4, day: 31 }))).rejects.toMatchObject({
      message: '4月没有31日。',
    });
    const seeded = Array.from({ length: 500 }, (_, index) =>
      row(record({ id: `seed-${String(index).padStart(3, '0')}` }), 'epoch-1'),
    );
    await putRaw([...seeded, row(tombstone('seed-gone', T0), 'epoch-1')]);
    await expect(birthdays.create(input())).rejects.toMatchObject({
      code: 'LIMIT',
      message: '生日已有 500 个，不能再添加。',
    });
    await birthdays.remove('seed-000');
    await expect(birthdays.create(input())).resolves.toMatchObject({ id: 'birthday-4' });
  });

  it('reuses a deleted id after its tombstone and refuses a taken one', async () => {
    await connect();
    await putRaw([row(tombstone('birthday-1', minutesAfter(5).toISOString()), 'epoch-1')]);
    const revived = await birthdays.create(input());
    expect(revived.updatedAt).toBe('2026-11-14T09:05:00.001Z');
    let next = 'birthday-1';
    const clash = new MobileBirthdayRepository(repository, { idGenerator: () => next });
    await expect(clash.create(input())).rejects.toMatchObject({ code: 'CONFLICT' });
    next = 'not a sync id';
    await expect(clash.create(input())).rejects.toMatchObject({ code: 'INVALID_DATA' });
  });

  it('counts unreadable rows, turns one into a tombstone and discards the rest', async () => {
    await connect();
    await birthdays.create(input());
    await putRaw([
      { version: 1, id: 'birthday-bad', entry: { ...record({ id: 'birthday-bad' }), month: 13 } },
      {
        version: 1,
        id: 'birthday-worse',
        entry: { id: 'birthday-worse', updatedAt: T0 },
        syncedEpoch: null,
        refusedEpoch: null,
      },
      { ...row(record({ id: 'birthday-future' }), null), version: 2 },
      {
        version: 1,
        id: MOBILE_BIRTHDAY_SETTINGS_ID,
        settings: { ...settingsAt(true, T0), reminders: { dailyTime: '25:00' } },
        syncedEpoch: 'epoch-1',
        refusedEpoch: null,
      },
    ]);
    const loaded = await birthdays.load();
    expect(loaded).toMatchObject({ invalidCount: 4, pendingCount: 2 });
    expect(loaded.birthdays.map((entry) => entry.id)).toEqual(['birthday-1']);
    // The unreadable settings keep their readable register and count as pending.
    expect(loaded.settings).toEqual({
      ...DEFAULT_BIRTHDAY_SETTINGS,
      feature: { enabled: true, updatedAt: T0 },
    });
    await expect(birthdays.update('birthday-bad', input())).rejects.toMatchObject({
      code: 'INVALID_DATA',
      message: '这个生日的记录无法读取。',
    });
    await expect(birthdays.update('birthday-gone', input())).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: '这个生日已删除。',
    });
    now = minutesAfter(1);
    await birthdays.remove('birthday-worse');
    expect(await rawRow('birthday-worse')).toEqual(
      row(tombstone('birthday-worse', minutesAfter(1).toISOString()), null),
    );
    expect(await birthdays.discardUnreadable()).toBe(3);
    expect(await birthdays.load()).toMatchObject({ invalidCount: 0 });
    expect(await rawRow('birthday-bad')).toBeUndefined();
    expect(await rawRow(MOBILE_BIRTHDAY_SETTINGS_ID)).toEqual({
      version: 1,
      id: MOBILE_BIRTHDAY_SETTINGS_ID,
      settings: loaded.settings,
      syncedEpoch: null,
      refusedEpoch: null,
    });
  });
});

describe('pending rows and pushed marks', () => {
  it('selects the rows pending for one epoch', async () => {
    await connect();
    const synced = record({ id: 'birthday-a' });
    const refused = record({ id: 'birthday-b' });
    const older = record({ id: 'birthday-c' });
    const fresh = tombstone('birthday-d', T0);
    await putRaw([
      row(synced, 'epoch-1'),
      row(refused, 'epoch-0', 'epoch-1'),
      row(older, 'epoch-0'),
      row(fresh, null),
      {
        version: 1,
        id: MOBILE_BIRTHDAY_SETTINGS_ID,
        settings: settingsAt(true, T0),
        syncedEpoch: 'epoch-0',
        refusedEpoch: null,
      },
    ]);
    expect(await birthdays.pending('epoch-1')).toEqual({
      epoch: 'epoch-1',
      entries: [older, fresh],
      settings: settingsAt(true, T0),
    });
    expect(await birthdays.hasPending('epoch-1')).toBe(true);
    expect(await birthdays.pending('epoch-0')).toEqual({
      epoch: 'epoch-1',
      entries: [synced, fresh],
      settings: null,
    });
    expect(await birthdays.load()).toMatchObject({ pendingCount: 3, refusedCount: 1 });
    await birthdays.markPushed('epoch-1', [older, fresh], settingsAt(true, T0), [], []);
    expect(await birthdays.hasPending('epoch-1')).toBe(false);
  });

  it('keeps a row edited during the request pending', async () => {
    await connect();
    const created = await birthdays.create(input());
    const { entries } = await birthdays.pending('epoch-1');
    now = minutesAfter(1);
    const edited = await birthdays.update(created.id, input({ note: '喜欢花' }));
    await birthdays.markPushed('epoch-1', entries, null, [], []);
    expect(await birthdays.pending('epoch-1')).toMatchObject({ entries: [edited] });
    await birthdays.setFeature(true);
    const sent = (await birthdays.pending('epoch-1')).settings!;
    await birthdays.setReminders({ weekBefore: false });
    await birthdays.markPushed('epoch-1', [], sent, [], []);
    expect((await birthdays.pending('epoch-1')).settings?.reminders.weekBefore).toBe(false);
  });

  it('marks skipped rows refused until they change', async () => {
    await connect();
    const one = await birthdays.create(input());
    const two = await birthdays.create(input({ name: '小林' }));
    await birthdays.markPushed('epoch-1', [one, two], null, [one.id], []);
    expect(await birthdays.load()).toMatchObject({ pendingCount: 0, refusedCount: 1 });
    expect(await birthdays.hasPending('epoch-1')).toBe(false);
    now = minutesAfter(1);
    await birthdays.update(one.id, input({ wish: '新年快乐' }));
    expect(await birthdays.load()).toMatchObject({ pendingCount: 1, refusedCount: 0 });
  });

  it('stores returned tombstones at once as synced unless the local row is newer', async () => {
    await connect();
    const one = await birthdays.create(input());
    const two = await birthdays.create(input({ name: '小林' }));
    now = minutesAfter(2);
    const edited = await birthdays.update(two.id, input({ name: '小林', wish: '早日康复' }));
    const deletedOne = tombstone(one.id, minutesAfter(1).toISOString());
    const deletedTwo = tombstone(two.id, minutesAfter(1).toISOString());
    await birthdays.markPushed('epoch-1', [one, two], null, [], [deletedOne, deletedTwo]);
    expect(await rawRow(one.id)).toEqual(row(deletedOne, 'epoch-1'));
    expect(await rawRow(two.id)).toEqual(row(edited, null));
    expect((await birthdays.load()).birthdays).toEqual([edited]);
  });

  it('refuses to mark rows for an epoch the phone no longer holds', async () => {
    await connect();
    const created = await birthdays.create(input());
    await repository.acceptNewEpoch('epoch-2');
    await expect(birthdays.markPushed('epoch-1', [created], null, [], [])).rejects.toMatchObject({
      code: 'EPOCH_CHANGED',
    });
    expect(await rawRow(created.id)).toEqual(row(created, null));
  });
});

describe('merging the pull block', () => {
  it('syncs rows that equal the computer copy and keeps newer local versions pending', async () => {
    await connect();
    const kept = await birthdays.create(input());
    const replaced = await birthdays.create(input({ name: '小林' }));
    const same = await birthdays.create(input({ name: 'Alex' }));
    const newer = { ...replaced, wish: '电脑上改的', updatedAt: minutesAfter(1).toISOString() };
    const older = { ...kept, wish: '旧的', updatedAt: '2026-11-13T09:00:00.000Z' };
    const added = record({ id: 'birthday-desktop', name: '小林' });
    const result = await repository.applySnapshot(snapshot('epoch-1', 2), [], {
      version: 1,
      entries: [older, newer, same, added, { id: 'junk' }],
      settings: settingsAt(true, minutesAfter(1).toISOString()),
    });
    expect(result).toEqual({ merged: 2, rejectedIds: [], droppedCount: 1 });
    expect(await rawRow(kept.id)).toEqual(row(kept, null));
    expect(await rawRow(replaced.id)).toEqual(row(newer, 'epoch-1'));
    expect(await rawRow(same.id)).toEqual(row(same, 'epoch-1'));
    expect(await rawRow(added.id)).toEqual(row(added, 'epoch-1'));
    expect(await rawRow(MOBILE_BIRTHDAY_SETTINGS_ID)).toEqual({
      version: 1,
      id: MOBILE_BIRTHDAY_SETTINGS_ID,
      settings: settingsAt(true, minutesAfter(1).toISOString()),
      syncedEpoch: 'epoch-1',
      refusedEpoch: null,
    });
    expect(await birthdays.pending('epoch-1')).toEqual({
      epoch: 'epoch-1',
      entries: [kept],
      settings: null,
    });
  });

  it('keeps a newer local settings register pending and takes the other one', async () => {
    await connect();
    now = minutesAfter(5);
    await birthdays.setFeature(true);
    const remote: BirthdaySettings = {
      ...settingsAt(false, minutesAfter(1).toISOString()),
      reminders: {
        ...DEFAULT_BIRTHDAY_SETTINGS.reminders,
        dailyTime: '07:30',
        updatedAt: minutesAfter(1).toISOString(),
      },
    };
    await repository.applySnapshot(snapshot('epoch-1', 2), [], block([], remote));
    const { settings } = await birthdays.pending('epoch-1');
    expect(settings).toEqual({
      ...remote,
      feature: { enabled: true, updatedAt: minutesAfter(5).toISOString() },
    });
  });

  it('re-marks a synced live row the whole block lacks, and leaves an absent block alone', async () => {
    await connect();
    const live = await birthdays.create(input());
    const gone = tombstone('birthday-gone', T0);
    await putRaw([row(gone, 'epoch-1')]);
    await birthdays.markPushed('epoch-1', [live], null, [], []);
    const before = await rawRows();
    expect(await repository.applySnapshot(snapshot('epoch-1', 2), [])).toBeNull();
    expect(await rawRows()).toEqual(before);
    await repository.applySnapshot(snapshot('epoch-1', 3), [], { ...block([]), version: 2 });
    expect(await rawRows()).toEqual(before);
    await repository.applySnapshot(snapshot('epoch-1', 4), [], block([]));
    expect(await rawRow(live.id)).toEqual(row(live, null));
    expect(await rawRow(gone.id)).toEqual(row(gone, 'epoch-1'));
    expect(await birthdays.pending('epoch-1')).toMatchObject({ entries: [live] });
  });

  it('takes the first block on the pull that pairs the phone', async () => {
    const added = record({ id: 'birthday-desktop' });
    await repository.applySnapshot(snapshot('epoch-7'), [], block([added], settingsAt(true, T0)));
    expect(await birthdays.load()).toMatchObject({
      epoch: 'epoch-7',
      birthdays: [added],
      pendingCount: 0,
      settings: settingsAt(true, T0),
    });
  });

  it('merges birthdays from a snapshot with the same sequence and keeps that snapshot', async () => {
    await connect();
    const stored = (await repository.load()).snapshot;
    const added = record({ id: 'birthday-desktop' });
    await repository.applySnapshot(snapshot('epoch-1', 1, 'revision-2'), [], block([added]));
    expect((await repository.load()).snapshot).toEqual(stored);
    expect((await birthdays.load()).birthdays).toEqual([added]);
  });

  it('stores neither the snapshot nor its revision when the birthday merge fails', async () => {
    await connect();
    const before = await repository.load();
    const put = FakeObjectStore.prototype.put;
    vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      if (this.name === MOBILE_BIRTHDAY_STORE)
        throw new DOMException('The disk is full.', 'QuotaExceededError');
      return put.call(this, value, key);
    });
    await expect(
      repository.applySnapshot(snapshot('epoch-1', 2, 'revision-2'), [], block([record()])),
    ).rejects.toThrow('The disk is full.');
    vi.restoreAllMocks();
    expect(await repository.load()).toEqual(before);
    expect(before.snapshot?.contentRevision).toBe('revision-1');
    expect(await rawRows()).toEqual([]);
  });

  it('leaves the birthdays alone on a new epoch, where every row becomes pending', async () => {
    await connect();
    const live = await birthdays.create(input());
    await birthdays.setFeature(true);
    const settings = (await birthdays.load()).settings;
    await birthdays.markPushed('epoch-1', [live], settings, [], []);
    const deleted = tombstone('birthday-gone', T0);
    await putRaw([row(deleted, 'epoch-1')]);
    const before = await rawRows();
    expect(await birthdays.hasPending('epoch-1')).toBe(false);
    await repository.acceptNewEpoch('epoch-2');
    expect(await rawRows()).toEqual(before);
    expect(await birthdays.load()).toMatchObject({ epoch: 'epoch-2', pendingCount: 3 });
    expect(await birthdays.pending('epoch-2')).toEqual({
      epoch: 'epoch-2',
      entries: [live, deleted],
      settings,
    });
  });
});
