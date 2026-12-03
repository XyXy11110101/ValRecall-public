// @vitest-environment node
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_ACCEPTED_LIVE_BIRTHDAYS,
  MAX_LIVE_BIRTHDAYS,
  type BirthdayEntry,
  type BirthdayInput,
  type BirthdayRecord,
  type BirthdayTombstone,
} from '../models/birthday';
import { DEFAULT_BIRTHDAY_SETTINGS } from '../models/birthday-replica';
import { SyncEpochError } from '../sync/protocol';
import {
  BIRTHDAY_SETTINGS_ROW_ID,
  BirthdayRepository,
  type BirthdayReplicaMerge,
} from './birthdays';
import { requestResult, transactionComplete } from './idb';
import { STORE_NAMES } from './migrations';
import { ValRecallRepository } from './repository';
import { SyncRepository } from './sync-repository';
import { contentRevision } from './sync-revision';

const START = Date.parse('2026-11-14T09:00:00.000Z');
const opened: ValRecallRepository[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  opened.splice(0).forEach((repository) => repository.close());
});

function setup(ids: string[] = []) {
  let now = START;
  let serial = 0;
  const repository = new ValRecallRepository({
    indexedDBFactory: new IDBFactory(),
    databaseName: 'birthdays',
    clock: () => new Date(now),
  });
  opened.push(repository);
  const birthdays = new BirthdayRepository(repository, {
    clock: () => new Date(now),
    idGenerator: () => ids.shift() ?? `birthday-${++serial}`,
  });
  return {
    repository,
    birthdays,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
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

function stamp(offsetMinutes: number): string {
  return new Date(START + offsetMinutes * 60_000).toISOString();
}

function live(
  id: string,
  updatedAt: string,
  changes: Partial<BirthdayRecord> = {},
): BirthdayRecord {
  return {
    id,
    schemaVersion: 1,
    deleted: false,
    createdAt: updatedAt,
    updatedAt,
    name: '小林',
    month: 7,
    day: 1,
    birthYear: null,
    wish: '',
    note: null,
    wishReminder: false,
    ...changes,
  };
}

function tomb(id: string, updatedAt: string): BirthdayTombstone {
  return { id, schemaVersion: 1, deleted: true, updatedAt };
}

function padded(index: number): string {
  return String(index).padStart(4, '0');
}

async function putRows(repository: ValRecallRepository, rows: unknown[]): Promise<void> {
  const tx = (await repository.open()).transaction(STORE_NAMES.birthdays, 'readwrite');
  const done = transactionComplete(tx);
  for (const row of rows) tx.objectStore(STORE_NAMES.birthdays).put(row);
  await done;
}

async function rawRows(repository: ValRecallRepository): Promise<unknown[]> {
  const tx = (await repository.open()).transaction(STORE_NAMES.birthdays, 'readonly');
  const done = transactionComplete(tx);
  const rows: unknown[] = await requestResult(tx.objectStore(STORE_NAMES.birthdays).getAll());
  await done;
  return rows;
}

async function revision(repository: ValRecallRepository): Promise<string> {
  const tx = (await repository.open()).transaction(STORE_NAMES.wallet, 'readonly');
  const done = transactionComplete(tx);
  const value = await contentRevision(tx);
  await done;
  return value;
}

/** Counts puts and deletes on the birthdays store while `run` runs. */
async function countWrites(
  run: () => Promise<unknown>,
): Promise<{ puts: number; deletes: number }> {
  const put = IDBObjectStore.prototype.put;
  const remove = IDBObjectStore.prototype.delete;
  const counts = { puts: 0, deletes: 0 };
  const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    if (this.name === STORE_NAMES.birthdays) counts.puts += 1;
    return put.apply(this, args);
  });
  const deleteSpy = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    if (this.name === STORE_NAMES.birthdays) counts.deletes += 1;
    return remove.apply(this, args);
  });
  try {
    await run();
  } finally {
    putSpy.mockRestore();
    deleteSpy.mockRestore();
  }
  return counts;
}

describe('desktop birthday records', () => {
  it('creates, edits and removes with the shared stamp rule and keeps createdAt', async () => {
    const { birthdays, advance } = setup();
    const created = await birthdays.create(input({ name: '  妈妈  ', note: '  ' }));
    expect(created).toEqual({
      id: 'birthday-1',
      schemaVersion: 1,
      deleted: false,
      createdAt: stamp(0),
      updatedAt: stamp(0),
      name: '妈妈',
      month: 3,
      day: 5,
      birthYear: null,
      wish: '生日快乐',
      note: null,
      wishReminder: false,
    });
    expect(await birthdays.list()).toEqual({ birthdays: [created], invalidCount: 0 });

    advance(60_000);
    const edited = await birthdays.update(created.id, input({ wish: '妈妈生日快乐\n身体健康' }));
    expect(edited).toMatchObject({ createdAt: stamp(0), updatedAt: stamp(1) });
    expect(edited.wish).toBe('妈妈生日快乐\n身体健康');

    // A clock behind the stored stamp still moves the stamp forward by one millisecond.
    advance(-3_600_000);
    const behind = await birthdays.update(created.id, input({ wishReminder: true }));
    expect(behind.updatedAt).toBe(new Date(Date.parse(stamp(1)) + 1).toISOString());

    advance(3_660_000);
    await birthdays.remove(created.id);
    expect((await birthdays.list()).birthdays).toEqual([]);
    expect((await birthdays.getReplica()).entries).toEqual([tomb(created.id, stamp(2))]);
  });

  it('refuses a missing or removed id and invalid input with short Chinese messages', async () => {
    const { birthdays, repository } = setup();
    await expect(birthdays.update('birthday-absent', input())).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: '这个生日已删除。',
    });
    const created = await birthdays.create(input());
    await birthdays.remove(created.id);
    await expect(birthdays.update(created.id, input())).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: '这个生日已删除。',
    });
    const before = await revision(repository);
    await expect(birthdays.create(input({ name: '   ' }))).rejects.toMatchObject({
      code: 'INVALID_DATA',
      message: '请填写名字。',
    });
    await expect(birthdays.create(input({ month: 2, day: 30 }))).rejects.toMatchObject({
      code: 'INVALID_DATA',
      message: '2月没有30日。',
    });
    expect(await revision(repository)).toBe(before);
    expect(await rawRows(repository)).toHaveLength(1);
  });

  it('reuses a tombstoned id with a stamp after the tombstone and refuses a live one', async () => {
    const { birthdays, repository } = setup(['birthday-one', 'birthday-one', 'birthday-one']);
    await putRows(repository, [tomb('birthday-one', stamp(30))]);
    const created = await birthdays.create(input());
    expect(created.updatedAt).toBe(new Date(Date.parse(stamp(30)) + 1).toISOString());
    await expect(birthdays.create(input())).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses the 501st live birthday inside the write and writes nothing', async () => {
    const { birthdays, repository } = setup();
    const rows = Array.from({ length: MAX_LIVE_BIRTHDAYS }, (_, index) =>
      live(`seed-${padded(index)}`, stamp(-10)),
    );
    await putRows(repository, [...rows, tomb('seed-removed', stamp(-5))]);
    const before = await revision(repository);
    await expect(birthdays.create(input())).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '生日已有 500 个，不能再添加。',
    });
    expect(await rawRows(repository)).toHaveLength(MAX_LIVE_BIRTHDAYS + 1);
    expect(await revision(repository)).toBe(before);
    await birthdays.remove('seed-0000');
    await expect(birthdays.create(input())).resolves.toMatchObject({ name: '妈妈' });
  });

  it('moves the content revision on every write and never on a no-op or failed write', async () => {
    const { birthdays, repository } = setup();
    const revisions = [await revision(repository)];
    const changed = async (run: () => Promise<unknown>) => {
      await run();
      const next = await revision(repository);
      expect(revisions).not.toContain(next);
      revisions.push(next);
    };
    const noop = async (run: () => Promise<unknown>) => {
      // Awaited directly: a no-op that rejected would fail the test here.
      await run();
      expect(await revision(repository)).toBe(revisions.at(-1));
    };
    const refused = async (run: () => Promise<unknown>, code: string) => {
      await expect(run()).rejects.toMatchObject({ code });
      expect(await revision(repository)).toBe(revisions.at(-1));
    };
    let id = '';
    await changed(async () => {
      id = (await birthdays.create(input())).id;
    });
    await changed(() => birthdays.update(id, input({ name: 'Alex' })));
    await noop(() => birthdays.update(id, input({ name: ' Alex ' })));
    await changed(() => birthdays.setFeature(true));
    await noop(() => birthdays.setFeature(true));
    await changed(() => birthdays.setReminders({ dailyTime: '08:30', wishLeadMinutes: 10 }));
    await noop(() => birthdays.setReminders({ dailyTime: '08:30' }));
    await refused(() => birthdays.setReminders({ wishLeadMinutes: 0 }), 'INVALID_DATA');
    await changed(() => birthdays.remove(id));
    await noop(() => birthdays.remove(id));
    await noop(() => birthdays.remove('birthday-absent'));
    await refused(() => birthdays.update('birthday-absent', input()), 'NOT_FOUND');
    await noop(() => birthdays.discardUnreadable());

    const original = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (this.name === STORE_NAMES.birthdays)
        throw new DOMException('Synthetic disk failure', 'QuotaExceededError');
      return original.apply(this, args);
    });
    await expect(birthdays.create(input())).rejects.toMatchObject({
      code: 'TRANSACTION_FAILED',
    });
    vi.restoreAllMocks();
    expect(await revision(repository)).toBe(revisions.at(-1));
    expect((await birthdays.list()).birthdays).toEqual([]);
  });

  it('keeps the two settings registers and validates reminder changes', async () => {
    const { birthdays, advance } = setup();
    expect(await birthdays.getSettings()).toEqual(DEFAULT_BIRTHDAY_SETTINGS);
    const on = await birthdays.setFeature(true);
    expect(on.feature).toEqual({ enabled: true, updatedAt: stamp(0) });
    expect(on.reminders).toEqual(DEFAULT_BIRTHDAY_SETTINGS.reminders);
    advance(60_000);
    const rules = await birthdays.setReminders({ dailyTime: '07:45', weekBefore: false });
    expect(rules.feature).toEqual(on.feature);
    expect(rules.reminders).toEqual({
      dailyTime: '07:45',
      dayBefore: true,
      weekBefore: false,
      wishLeadMinutes: 5,
      updatedAt: stamp(1),
    });
    await expect(birthdays.setReminders({ dailyTime: '25:00' })).rejects.toMatchObject({
      code: 'INVALID_DATA',
      message: '提醒设置无效。',
    });
    expect(await birthdays.getSettings()).toEqual(rules);
  });

  it('skips and counts unreadable rows, and reads an unreadable settings row as the defaults', async () => {
    const { birthdays, repository } = setup();
    const kept = live('birthday-kept', stamp(0));
    await putRows(repository, [
      kept,
      { id: 'birthday-broken', schemaVersion: 1 },
      { ...live('birthday-blank', stamp(0)), name: '' },
      { id: BIRTHDAY_SETTINGS_ROW_ID, settings: { version: 9 } },
    ]);
    // The settings row counts too: the full backup refuses it like the two entries.
    expect(await birthdays.list()).toEqual({ birthdays: [kept], invalidCount: 3 });
    expect((await birthdays.getReplica()).entries).toEqual([kept]);
    expect(await birthdays.getSettings()).toEqual(DEFAULT_BIRTHDAY_SETTINGS);
    await expect(birthdays.update('birthday-broken', input())).rejects.toMatchObject({
      code: 'INVALID_DATA',
    });
  });

  it('counts a settings row with one unreadable register although it reads as partly default', async () => {
    const { birthdays, repository } = setup();
    const feature = { enabled: true, updatedAt: stamp(0) };
    await putRows(repository, [
      {
        id: BIRTHDAY_SETTINGS_ROW_ID,
        settings: { version: 1, feature, reminders: { dailyTime: '9 点' } },
      },
    ]);
    expect(await birthdays.getSettings()).toEqual({ ...DEFAULT_BIRTHDAY_SETTINGS, feature });
    expect(await birthdays.list()).toEqual({ birthdays: [], invalidCount: 1 });
    await putRows(repository, [
      { id: BIRTHDAY_SETTINGS_ROW_ID, settings: { ...DEFAULT_BIRTHDAY_SETTINGS, feature } },
    ]);
    expect(await birthdays.list()).toEqual({ birthdays: [], invalidCount: 0 });
  });

  it('removes a row that no longer reads by leaving a tombstone after its stamp', async () => {
    const { birthdays, repository } = setup();
    await putRows(repository, [
      { id: 'birthday-broken', schemaVersion: 1, deleted: false, updatedAt: stamp(30) },
      { id: 'birthday-garbled', schemaVersion: 1, updatedAt: 'yesterday' },
    ]);
    const before = await revision(repository);
    await birthdays.remove('birthday-broken');
    await birthdays.remove('birthday-garbled');
    expect(await birthdays.list()).toEqual({ birthdays: [], invalidCount: 0 });
    expect((await birthdays.getReplica()).entries).toEqual([
      tomb('birthday-broken', new Date(Date.parse(stamp(30)) + 1).toISOString()),
      tomb('birthday-garbled', stamp(0)),
    ]);
    expect(await revision(repository)).not.toBe(before);
    await expect(repository.exportData()).resolves.toMatchObject({ schemaVersion: 12 });
  });

  it('discards unreadable rows in one write so the full backup exports again', async () => {
    const { birthdays, repository } = setup();
    const kept = live('birthday-kept', stamp(0));
    const removed = tomb('birthday-removed', stamp(1));
    const feature = { enabled: true, updatedAt: stamp(2) };
    await putRows(repository, [
      kept,
      removed,
      { id: 'birthday-broken', schemaVersion: 1, deleted: false },
      { id: 42, schemaVersion: 1 },
      { id: BIRTHDAY_SETTINGS_ROW_ID, settings: { version: 1, feature, reminders: null } },
    ]);
    expect((await birthdays.list()).invalidCount).toBe(3);
    await expect(repository.exportData()).rejects.toMatchObject({ code: 'INVALID_DATA' });
    const settings = await birthdays.getSettings();
    const before = await revision(repository);

    expect(await birthdays.discardUnreadable()).toBe(3);
    const after = await revision(repository);
    expect(after).not.toBe(before);
    expect(await birthdays.list()).toEqual({ birthdays: [kept], invalidCount: 0 });
    // No tombstone for the discarded row, so a readable copy from the phone can come back.
    expect(await birthdays.getReplica()).toEqual({
      version: 1,
      entries: [kept, removed],
      settings,
    });
    expect(settings.feature).toEqual(feature);
    const backup = await repository.exportData();
    expect(backup.birthdays).toEqual([kept, removed]);
    expect(backup.birthdaySettings).toEqual(settings);

    const replay = await countWrites(async () => {
      expect(await birthdays.discardUnreadable()).toBe(0);
    });
    expect(replay).toEqual({ puts: 0, deletes: 0 });
    expect(await revision(repository)).toBe(after);
  });

  it('returns the whole replica, tombstones included, in id order', async () => {
    const { birthdays, repository } = setup(['birthday-two', 'birthday-one']);
    const two = await birthdays.create(input({ name: '小林' }));
    const one = await birthdays.create(input());
    await birthdays.remove(two.id);
    await birthdays.setFeature(true);
    const replica = await birthdays.getReplica();
    expect(replica).toEqual({
      version: 1,
      entries: [one, tomb(two.id, new Date(Date.parse(two.updatedAt) + 1).toISOString())],
      settings: await birthdays.getSettings(),
    });
    expect(await rawRows(repository)).toHaveLength(3);
  });
});

describe('merging another device replica', () => {
  it('writes only what changed and nothing for a replay', async () => {
    const { birthdays, repository } = setup();
    const ours = await birthdays.create(input());
    const theirs = live('birthday-phone', stamp(5), { name: 'Alex' });
    const newer = { ...ours, updatedAt: stamp(10), wish: '新的祝福' };
    const settings = {
      ...DEFAULT_BIRTHDAY_SETTINGS,
      feature: { enabled: true, updatedAt: stamp(3) },
    };
    const before = await revision(repository);
    let result: BirthdayReplicaMerge | undefined;
    const first = await countWrites(async () => {
      result = await birthdays.mergeReplica([theirs, newer], settings);
    });
    expect(result).toEqual({ merged: 2, rejectedIds: [], tombstones: [], changed: true });
    expect(first).toEqual({ puts: 3, deletes: 0 });
    expect(await revision(repository)).not.toBe(before);
    expect((await birthdays.list()).birthdays).toEqual([newer, theirs]);
    expect((await birthdays.getSettings()).feature).toEqual(settings.feature);

    const after = await revision(repository);
    const replay = await countWrites(async () => {
      result = await birthdays.mergeReplica([theirs, newer, ours], settings);
    });
    expect(result).toEqual({ merged: 2, rejectedIds: [], tombstones: [], changed: false });
    expect(replay).toEqual({ puts: 0, deletes: 0 });
    expect(await revision(repository)).toBe(after);
  });

  it('deletes the tombstones pruning removed', async () => {
    const { birthdays, repository } = setup();
    await putRows(
      repository,
      Array.from({ length: 500 }, (_, index) => tomb(`old-${padded(index)}`, stamp(-600 + index))),
    );
    const writes = await countWrites(() =>
      birthdays.mergeReplica([tomb('new-tombstone', stamp(0))], null),
    );
    expect(writes).toEqual({ puts: 1, deletes: 1 });
    const ids = (await birthdays.getReplica()).entries.map((entry) => entry.id);
    expect(ids).toHaveLength(500);
    expect(ids).not.toContain('old-0000');
    expect(ids).toContain('new-tombstone');
  });

  it('returns the stored tombstones that beat an incoming entry, and only those', async () => {
    const { birthdays, repository } = setup();
    const gone = tomb('birthday-gone', stamp(10));
    const older = tomb('birthday-older', stamp(4));
    await putRows(repository, [gone, older, tomb('birthday-untouched', stamp(9))]);
    const result = await birthdays.mergeReplica(
      [
        live('birthday-gone', stamp(2), { name: 'Alex' }),
        tomb('birthday-gone', stamp(3)),
        live('birthday-older', stamp(6)),
        live('birthday-new', stamp(1)),
      ],
      null,
    );
    expect(result.tombstones).toEqual([gone]);
    expect(result.merged).toBe(3);
    const replay = await birthdays.mergeReplica([gone], null);
    expect(replay.tombstones).toEqual([]);
  });

  it('hands the phone a deletion that later batches prune before the pull', async () => {
    const { birthdays } = setup();
    const created = await birthdays.create(input({ name: '妈妈' }));
    await birthdays.remove(created.id);
    const deletion = (await birthdays.getReplica()).entries.find(
      (entry) => entry.id === created.id,
    );
    expect(deletion?.deleted).toBe(true);
    const phoneCopy = { ...created, updatedAt: stamp(-1000), wish: '手机上的旧祝福' };
    const first = await birthdays.mergeReplica([phoneCopy], null);
    expect(first.tombstones).toEqual([deletion]);
    for (let batch = 0; batch < 10; batch += 1) {
      await birthdays.mergeReplica(
        Array.from({ length: 50 }, (_, index) =>
          tomb(`later-${padded(batch * 50 + index)}`, stamp(5000 + batch * 50 + index)),
        ),
        null,
      );
    }
    const ids = (await birthdays.getReplica()).entries.map((entry) => entry.id);
    expect(ids).not.toContain(created.id);
    expect((await birthdays.list()).birthdays).toEqual([]);
  });

  it('refuses newly live ids beyond the accepted limit and keeps everything else', async () => {
    const { birthdays, repository } = setup();
    await putRows(
      repository,
      Array.from({ length: MAX_ACCEPTED_LIVE_BIRTHDAYS }, (_, index) =>
        live(`local-${padded(index)}`, stamp(-10)),
      ),
    );
    const before = await revision(repository);
    const incoming: BirthdayEntry[] = [
      live('phone-c', stamp(1)),
      live('phone-a', stamp(1)),
      live('local-0001', stamp(2), { name: 'Alex' }),
    ];
    expect(await birthdays.mergeReplica(incoming, null)).toEqual({
      merged: 1,
      rejectedIds: ['phone-a', 'phone-c'],
      tombstones: [],
      changed: true,
    });
    const list = await birthdays.list();
    expect(list.birthdays).toHaveLength(MAX_ACCEPTED_LIVE_BIRTHDAYS);
    expect(list.birthdays.find((entry) => entry.id === 'local-0001')?.name).toBe('Alex');
    expect(await revision(repository)).not.toBe(before);
  });

  it('checks the sync epoch inside the write and writes nothing when it changed', async () => {
    const { birthdays, repository } = setup();
    const epoch = await new SyncRepository(repository, {
      legacyLoader: async () => undefined,
    }).getEpoch();
    const before = await revision(repository);
    await expect(
      birthdays.mergeReplica([live('birthday-phone', stamp(1))], null, 'other-epoch'),
    ).rejects.toBeInstanceOf(SyncEpochError);
    expect(await rawRows(repository)).toEqual([]);
    expect(await revision(repository)).toBe(before);
    await expect(
      birthdays.mergeReplica([live('birthday-phone', stamp(1))], null, epoch),
    ).resolves.toMatchObject({ merged: 1, changed: true });
  });

  it('checks the sync epoch inside the replica read when one is given', async () => {
    const { birthdays, repository } = setup();
    const epoch = await new SyncRepository(repository, {
      legacyLoader: async () => undefined,
    }).getEpoch();
    const created = await birthdays.create(input());
    await expect(birthdays.getReplica('other-epoch')).rejects.toBeInstanceOf(SyncEpochError);
    expect(await birthdays.getReplica(epoch)).toEqual(await birthdays.getReplica());
    expect((await birthdays.getReplica(epoch)).entries).toEqual([created]);
  });

  it('refuses entries and settings that fail the shared readers', async () => {
    const { birthdays } = setup();
    const broken = { ...live('birthday-phone', stamp(1)), name: '' };
    await expect(birthdays.mergeReplica([broken], null)).rejects.toMatchObject({
      code: 'INVALID_DATA',
    });
    await expect(
      birthdays.mergeReplica([], { ...DEFAULT_BIRTHDAY_SETTINGS, version: 2 } as never),
    ).rejects.toMatchObject({ code: 'INVALID_DATA' });
  });
});
