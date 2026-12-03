// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_ACCEPTED_LIVE_BIRTHDAYS,
  type BirthdayInput,
  type BirthdayRecord,
  type BirthdayTombstone,
} from '../models/birthday';
import { DEFAULT_BIRTHDAY_SETTINGS } from '../models/birthday-replica';
import { BIRTHDAY_SETTINGS_ROW_ID, BirthdayRepository } from './birthdays';
import { requestResult, transactionComplete } from './idb';
import { STORE_NAMES } from './migrations';
import { ValRecallRepository } from './repository';
import { SyncRepository } from './sync-repository';
import { contentRevision } from './sync-revision';
import type { ValRecallExport } from './types';
import { SYNC_EPOCH_KEY } from './wallet';

const START = Date.parse('2026-11-14T09:00:00.000Z');
const opened: ValRecallRepository[] = [];
let databases = 0;

afterEach(() => {
  opened.splice(0).forEach((repository) => repository.close());
});

function setup(ids: string[] = ['birthday-one', 'birthday-two', 'birthday-three']) {
  let now = START;
  let serial = 0;
  const repository = new ValRecallRepository({
    indexedDBFactory: new IDBFactory(),
    databaseName: `birthday-backup-${++databases}`,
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
    advance: (minutes: number) => {
      now += minutes * 60_000;
    },
  };
}

function input(name: string): BirthdayInput {
  return {
    name,
    month: 3,
    day: 5,
    birthYear: 1960,
    wish: `${name}生日快乐`,
    note: null,
    wishReminder: true,
  };
}

function stamp(offsetMinutes: number): string {
  return new Date(START + offsetMinutes * 60_000).toISOString();
}

function live(id: string, updatedAt: string, name = '小林'): BirthdayRecord {
  return {
    id,
    schemaVersion: 1,
    deleted: false,
    createdAt: updatedAt,
    updatedAt,
    name,
    month: 7,
    day: 1,
    birthYear: null,
    wish: '',
    note: null,
    wishReminder: false,
  };
}

function tomb(id: string, updatedAt: string): BirthdayTombstone {
  return { id, schemaVersion: 1, deleted: true, updatedAt };
}

async function backupOf(repository: ValRecallRepository): Promise<ValRecallExport> {
  return JSON.parse(JSON.stringify(await repository.exportData())) as ValRecallExport;
}

function asVersion11(backup: ValRecallExport): Record<string, unknown> {
  const old: Record<string, unknown> = { ...structuredClone(backup), schemaVersion: 11 };
  Reflect.deleteProperty(old, 'birthdays');
  Reflect.deleteProperty(old, 'birthdaySettings');
  return old;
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

async function epochRow(repository: ValRecallRepository): Promise<unknown> {
  const tx = (await repository.open()).transaction(STORE_NAMES.wallet, 'readonly');
  const done = transactionComplete(tx);
  const row: unknown = await requestResult(tx.objectStore(STORE_NAMES.wallet).get(SYNC_EPOCH_KEY));
  await done;
  return row;
}

async function state(fixture: ReturnType<typeof setup>) {
  return {
    rows: await rawRows(fixture.repository),
    tasks: await fixture.repository.listTasks(),
  };
}

describe('birthdays in the version 12 backup', () => {
  it('round-trips records, tombstones and settings in replace and merge mode', async () => {
    const source = setup();
    await source.birthdays.create(input('妈妈'));
    const removed = await source.birthdays.create(input('小林'));
    await source.birthdays.remove(removed.id);
    await source.birthdays.setFeature(true);
    await source.birthdays.setReminders({ dailyTime: '08:00' });
    const replica = await source.birthdays.getReplica();
    const backup = await backupOf(source.repository);
    expect(backup.schemaVersion).toBe(12);
    expect(backup.birthdays).toEqual(replica.entries);
    expect(backup.birthdays.map((entry) => entry.deleted)).toEqual([false, true]);
    expect(backup.birthdaySettings).toEqual(replica.settings);

    for (const mode of ['replace', 'merge'] as const) {
      const target = setup();
      await expect(target.repository.importData(backup, mode)).resolves.toMatchObject({
        birthdays: 1,
      });
      expect(await target.birthdays.getReplica()).toEqual(replica);
    }
  });

  it('still accepts a version 11 backup and leaves the birthdays and settings alone', async () => {
    const fixture = setup();
    const kept = await fixture.birthdays.create(input('妈妈'));
    const settings = await fixture.birthdays.setFeature(true);
    await fixture.repository.createTask({ title: '买蛋糕', kind: 'routine', recurrence: 'daily' });
    const old = asVersion11(await backupOf(fixture.repository));
    for (const mode of ['replace', 'merge'] as const) {
      await expect(fixture.repository.importData(old, mode)).resolves.toMatchObject({
        tasks: 1,
        birthdays: 0,
      });
      expect((await fixture.birthdays.list()).birthdays).toEqual([kept]);
      expect(await fixture.birthdays.getSettings()).toEqual(settings);
    }
    // An older backup made from a current export still carries the empty collections.
    const empty = { ...(await backupOf(setup().repository)), schemaVersion: 11 };
    await expect(fixture.repository.importData(empty, 'merge')).resolves.toBeDefined();
  });

  it('rejects a version 11 backup that carries birthdays or changed settings, writing nothing', async () => {
    const fixture = setup();
    await fixture.birthdays.create(input('妈妈'));
    await fixture.repository.createTask({ title: '买蛋糕', kind: 'routine', recurrence: 'daily' });
    const current = await backupOf(fixture.repository);
    const before = await state(fixture);
    const revisionBefore = await revision(fixture.repository);
    const withBirthdays = { ...asVersion11(current), birthdays: current.birthdays };
    const withSettings = {
      ...asVersion11(current),
      birthdays: [],
      birthdaySettings: {
        ...DEFAULT_BIRTHDAY_SETTINGS,
        feature: { enabled: true, updatedAt: stamp(1) },
      },
    };
    for (const backup of [withBirthdays, withSettings]) {
      for (const mode of ['replace', 'merge'] as const) {
        await expect(fixture.repository.importData(backup, mode)).rejects.toMatchObject({
          code: 'INVALID_DATA',
          message: '生日记录需要版本 12 备份。',
        });
      }
    }
    expect(await state(fixture)).toEqual(before);
    expect(await revision(fixture.repository)).toBe(revisionBefore);
  });

  it('replaces the birthdays and restamps a restored record this desktop had deleted', async () => {
    const fixture = setup();
    const mother = await fixture.birthdays.create(input('妈妈'));
    const friend = await fixture.birthdays.create(input('小林'));
    const backup = await backupOf(fixture.repository);
    fixture.advance(10);
    await fixture.birthdays.remove(mother.id);
    const deleted = (await fixture.birthdays.getReplica()).entries.find(
      (entry) => entry.id === mother.id,
    );
    expect(deleted).toEqual(tomb(mother.id, stamp(10)));
    await fixture.birthdays.create(input('Alex'));
    await fixture.birthdays.setFeature(true);
    fixture.advance(10);

    await fixture.repository.importData(backup, 'replace');
    const replica = await fixture.birthdays.getReplica();
    expect(replica.entries).toEqual([{ ...mother, updatedAt: stamp(20) }, friend]);
    expect(replica.settings).toEqual(DEFAULT_BIRTHDAY_SETTINGS);

    // The phone still holds the older deletion. Merging it does not delete the restored record.
    await fixture.birthdays.mergeReplica([tomb(mother.id, stamp(10))], null);
    expect((await fixture.birthdays.list()).birthdays.map((entry) => entry.id)).toEqual([
      mother.id,
      friend.id,
    ]);
  });

  it('merges per id: keeps a newer local edit, restores a deleted record and adds new ones', async () => {
    const fixture = setup();
    const mother = await fixture.birthdays.create(input('妈妈'));
    const friend = await fixture.birthdays.create(input('小林'));
    const backup = await backupOf(fixture.repository);
    backup.birthdays.push(live('birthday-alex', stamp(-30), 'Alex'));
    backup.birthdaySettings = {
      ...backup.birthdaySettings,
      reminders: { ...backup.birthdaySettings.reminders, dailyTime: '07:30', updatedAt: stamp(1) },
    };
    fixture.advance(10);
    const edited = await fixture.birthdays.update(mother.id, {
      ...input('妈妈'),
      wish: '新的祝福',
    });
    await fixture.birthdays.remove(friend.id);
    const settings = await fixture.birthdays.setFeature(true);
    fixture.advance(10);
    const before = await revision(fixture.repository);

    await expect(fixture.repository.importData(backup, 'merge')).resolves.toMatchObject({
      birthdays: 3,
    });
    const replica = await fixture.birthdays.getReplica();
    expect(replica.entries).toEqual([
      live('birthday-alex', stamp(-30), 'Alex'),
      edited,
      { ...friend, updatedAt: stamp(20) },
    ]);
    expect(replica.settings).toEqual({
      version: 1,
      feature: settings.feature,
      reminders: backup.birthdaySettings.reminders,
    });
    const after = await revision(fixture.repository);
    expect(after).not.toBe(before);

    await fixture.repository.importData(backup, 'merge');
    expect(await fixture.birthdays.getReplica()).toEqual(replica);
    expect(await revision(fixture.repository)).toBe(after);
  });

  it('deletes every birthday row on clearAll without leaving a tombstone', async () => {
    const fixture = setup();
    const removed = await fixture.birthdays.create(input('妈妈'));
    await fixture.birthdays.create(input('小林'));
    await fixture.birthdays.remove(removed.id);
    await fixture.birthdays.setFeature(true);
    expect(await rawRows(fixture.repository)).toHaveLength(3);
    await fixture.repository.clearAll();
    expect(await rawRows(fixture.repository)).toEqual([]);
    expect(await fixture.birthdays.getReplica()).toEqual({
      version: 1,
      entries: [],
      settings: DEFAULT_BIRTHDAY_SETTINGS,
    });
  });

  it('fails the import before any write when an entry or the settings are invalid', async () => {
    const fixture = setup();
    await fixture.birthdays.create(input('妈妈'));
    await fixture.repository.createTask({ title: '买蛋糕', kind: 'routine', recurrence: 'daily' });
    const backup = await backupOf(fixture.repository);
    const before = await state(fixture);
    const revisionBefore = await revision(fixture.repository);
    const valid = live('birthday-new', stamp(1), 'Alex');
    const cases: [Record<string, unknown>, string][] = [
      [
        { ...backup, birthdays: [valid, { ...valid, id: 'birthday-bad', name: '' }] },
        '备份里的第 2 个生日无效。',
      ],
      [{ ...backup, birthdays: [valid, tomb('birthday-new', stamp(2))] }, '备份里有重复的生日。'],
      [{ ...backup, birthdays: undefined }, '备份缺少有效的生日记录。'],
      [{ ...backup, birthdays: {} }, '备份缺少有效的生日记录。'],
      [{ ...backup, birthdaySettings: undefined }, '生日设置无效。'],
      [
        {
          ...backup,
          birthdaySettings: { ...backup.birthdaySettings, feature: { enabled: 'yes' } },
        },
        '生日设置无效。',
      ],
    ];
    for (const [invalid, message] of cases) {
      for (const mode of ['replace', 'merge'] as const) {
        await expect(fixture.repository.importData(invalid, mode)).rejects.toMatchObject({
          code: 'INVALID_DATA',
          message,
        });
      }
    }
    expect(await state(fixture)).toEqual(before);
    expect(await revision(fixture.repository)).toBe(revisionBefore);
  });

  it('refuses a merge import past the accepted live limit and writes nothing', async () => {
    const fixture = setup();
    await fixture.repository.createTask({ title: '买蛋糕', kind: 'routine', recurrence: 'daily' });
    const backup = await backupOf(fixture.repository);
    backup.birthdays = [live('birthday-new', stamp(1), 'Alex')];
    await putRows(
      fixture.repository,
      Array.from({ length: MAX_ACCEPTED_LIVE_BIRTHDAYS }, (_, index) =>
        live(`local-${String(index).padStart(4, '0')}`, stamp(-10)),
      ),
    );
    const before = await state(fixture);
    const revisionBefore = await revision(fixture.repository);
    await expect(fixture.repository.importData(backup, 'merge')).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '有 1 个生日超出 1000 个的上限，备份没有导入。',
    });
    expect(before.rows).toHaveLength(MAX_ACCEPTED_LIVE_BIRTHDAYS);
    expect(await state(fixture)).toEqual(before);
    expect(await revision(fixture.repository)).toBe(revisionBefore);
  });

  it('refuses a replace import past the accepted live limit and the abort restores every store', async () => {
    const fixture = setup();
    await new SyncRepository(fixture.repository, {
      legacyLoader: async () => undefined,
    }).getEpoch();
    await fixture.birthdays.create(input('妈妈'));
    await fixture.birthdays.setFeature(true);
    await fixture.repository.createTask({ title: '买蛋糕', kind: 'routine', recurrence: 'daily' });
    const backup = await backupOf(fixture.repository);
    // Had the abort not restored the cleared stores, the task would be gone.
    backup.tasks = [];
    backup.birthdays = Array.from({ length: MAX_ACCEPTED_LIVE_BIRTHDAYS + 1 }, (_, index) =>
      live(`backup-${String(index).padStart(4, '0')}`, stamp(-10)),
    );
    const before = await state(fixture);
    const revisionBefore = await revision(fixture.repository);
    const epochBefore = await epochRow(fixture.repository);
    expect(epochBefore).toBeDefined();
    await expect(fixture.repository.importData(backup, 'replace')).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '有 1 个生日超出 1000 个的上限，备份没有导入。',
    });
    expect(await state(fixture)).toEqual(before);
    expect(before.tasks).toHaveLength(1);
    expect(await revision(fixture.repository)).toBe(revisionBefore);
    expect(await epochRow(fixture.repository)).toEqual(epochBefore);
  });

  it('stops the export with a clear message when a stored row is corrupt', async () => {
    for (const row of [
      { id: 'birthday-broken', schemaVersion: 1, deleted: false },
      { id: BIRTHDAY_SETTINGS_ROW_ID, settings: { version: 1, feature: { enabled: 'yes' } } },
    ]) {
      const fixture = setup();
      await fixture.birthdays.create(input('妈妈'));
      await putRows(fixture.repository, [row]);
      await expect(fixture.repository.exportData()).rejects.toMatchObject({
        code: 'INVALID_DATA',
        message: '生日数据有损坏，无法导出备份。',
      });
    }
  });

  it('exports the defaults when no settings row exists', async () => {
    const fixture = setup();
    const backup = await backupOf(fixture.repository);
    expect(backup.birthdays).toEqual([]);
    expect(backup.birthdaySettings).toEqual(DEFAULT_BIRTHDAY_SETTINGS);
  });
});
