// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BirthdayRepository } from '../database/birthdays';
import { ValRecallRepository } from '../database/repository';
import { SyncRepository } from '../database/sync-repository';
import type { BirthdayRecord } from '../models/birthday';
import { DEFAULT_BIRTHDAY_SETTINGS } from '../models/birthday-replica';
import { readSyncSnapshot, type SyncResponse } from '../sync/contracts';
import { DesktopSyncService, type DesktopSyncPort } from '../sync/service';
import { desktopSyncPort } from './sync-port';

const AT = '2026-11-14T09:00:00.000Z';
const opened: ValRecallRepository[] = [];

afterEach(() => {
  opened.splice(0).forEach((repository) => repository.close());
});

function record(changes: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id: 'birthday-one',
    schemaVersion: 1,
    deleted: false,
    createdAt: AT,
    updatedAt: AT,
    name: '妈妈',
    month: 3,
    day: 5,
    birthYear: null,
    wish: '生日快乐',
    note: null,
    wishReminder: true,
    ...changes,
  };
}

function setup() {
  const repository = new ValRecallRepository({
    indexedDBFactory: new IDBFactory(),
    databaseName: 'sync-port',
  });
  opened.push(repository);
  const tasks = new SyncRepository(repository, { legacyLoader: async () => undefined });
  const birthdays = new BirthdayRepository(repository, { clock: () => new Date(AT) });
  const port = desktopSyncPort(tasks, birthdays);
  const service = new DesktopSyncService(
    port,
    () => Date.parse(AT),
    () => 'Europe/London',
  );
  return { repository, tasks, birthdays, port, service };
}

async function pullText(service: DesktopSyncService, epoch: string, flag: boolean) {
  const response = await service.handle('phone', {
    version: 2,
    type: 'pull',
    epoch,
    token: null,
    cursor: 0,
    ...(flag ? { birthdays: 1 } : {}),
  });
  if (response.type !== 'page' || response.nextCursor !== null)
    throw new Error('Expected a one-page snapshot.');
  return JSON.parse(response.chunk) as Record<string, unknown>;
}

async function revision(service: DesktopSyncService, epoch: string): Promise<string> {
  const response: SyncResponse = await service.handle('phone', {
    version: 2,
    type: 'change-state',
    epoch,
  });
  if (response.type !== 'change-state') throw new Error('Expected a change state.');
  return response.contentRevision;
}

describe('the desktop sync port', () => {
  it('passes every call to its own repository', async () => {
    const tasks = {
      getEpoch: vi.fn(async () => 'epoch'),
      getSnapshot: vi.fn(),
      getChangeState: vi.fn(),
      applyOperations: vi.fn(async () => []),
    };
    const birthdays = {
      mergeReplica: vi.fn(async () => ({
        merged: 1,
        rejectedIds: [],
        tombstones: [],
        changed: true,
      })),
      getReplica: vi.fn(),
    };
    const port = desktopSyncPort(tasks, birthdays);
    await port.getEpoch();
    await port.getSnapshot('Europe/London');
    await port.getChangeState('Asia/Shanghai');
    await port.applyOperations('epoch', 'phone', [], true);
    await port.mergeBirthdays('epoch', [record()], null);
    await port.getBirthdayReplica('epoch');
    expect(tasks.getEpoch).toHaveBeenCalledOnce();
    expect(tasks.getSnapshot).toHaveBeenCalledExactlyOnceWith('Europe/London');
    expect(tasks.getChangeState).toHaveBeenCalledExactlyOnceWith('Asia/Shanghai');
    expect(tasks.applyOperations).toHaveBeenCalledExactlyOnceWith('epoch', 'phone', [], true);
    expect(birthdays.mergeReplica).toHaveBeenCalledExactlyOnceWith([record()], null, 'epoch');
    expect(birthdays.getReplica).toHaveBeenCalledExactlyOnceWith('epoch');
  });

  it('keeps the class methods a spread would drop, so the phone sees both capabilities', async () => {
    const { tasks, birthdays, port, service } = setup();
    expect(Object.keys({ ...tasks, ...birthdays })).not.toContain('mergeReplica');
    expect(Object.keys({ ...tasks, ...birthdays })).not.toContain('getEpoch');
    const epoch = await port.getEpoch();
    expect(
      await service.handle('phone', { version: 2, type: 'capabilities', epoch }),
    ).toMatchObject({ changeProbe: 1, birthdays: 1 });
  });

  it('merges a phone batch, moves the probed revision and pulls the store after every merge', async () => {
    const { birthdays, port, service } = setup();
    const epoch = await port.getEpoch();
    const before = await revision(service, epoch);
    const settings = {
      ...DEFAULT_BIRTHDAY_SETTINGS,
      feature: { enabled: true, updatedAt: AT },
    };
    const request = {
      version: 2,
      type: 'birthdays',
      epoch,
      replica: { version: 1, entries: [record()], settings },
    };
    expect(await service.handle('phone', request)).toEqual({
      version: 2,
      type: 'birthdays',
      epoch,
      merged: 1,
      skipped: [],
      tombstones: [],
    });
    const after = await revision(service, epoch);
    expect(after).not.toBe(before);
    expect(await service.handle('phone', request)).toMatchObject({ merged: 1, skipped: [] });
    expect(await revision(service, epoch)).toBe(after);

    await birthdays.remove('birthday-one');
    // The phone sends its older live copy again; the desktop's deletion stays.
    await service.handle('phone', request);
    const flagged = await pullText(service, epoch, true);
    expect(flagged.birthdays).toEqual({
      version: 1,
      entries: [
        {
          id: 'birthday-one',
          schemaVersion: 1,
          deleted: true,
          updatedAt: '2026-11-14T09:00:00.001Z',
        },
      ],
      settings,
    });
    expect(readSyncSnapshot(flagged).epoch).toBe(epoch);
    expect(await pullText(service, epoch, false)).not.toHaveProperty('birthdays');
  });

  it('refuses a flagged pull whose epoch changed between the task snapshot and the birthdays', async () => {
    const source = setup();
    await source.birthdays.mergeReplica([record({ name: 'Alex' })], null);
    const backup: unknown = JSON.parse(JSON.stringify(await source.repository.exportData()));

    const { repository, port } = setup();
    // A replace import from another page commits right after the task snapshot was read.
    const racing: DesktopSyncPort = {
      ...port,
      getSnapshot: async (timeZone) => {
        const snapshot = await port.getSnapshot(timeZone);
        await repository.importData(backup, 'replace');
        return snapshot;
      },
    };
    const service = new DesktopSyncService(
      racing,
      () => Date.parse(AT),
      () => 'Europe/London',
    );
    const epoch = await port.getEpoch();
    const flagged = {
      version: 2,
      type: 'pull',
      epoch,
      token: null,
      cursor: 0,
      birthdays: 1,
    };
    expect(await service.handle('phone', flagged)).toMatchObject({
      type: 'error',
      code: 'EPOCH_CHANGED',
    });
    expect(await port.getEpoch()).not.toBe(epoch);
  });

  it('answers a batch sent under an old epoch with the epoch error and writes nothing', async () => {
    const { birthdays, port, service } = setup();
    await port.getEpoch();
    expect(
      await service.handle('phone', {
        version: 2,
        type: 'birthdays',
        epoch: 'old-epoch',
        replica: { version: 1, entries: [record()], settings: null },
      }),
    ).toMatchObject({ type: 'error', code: 'EPOCH_CHANGED' });
    expect((await birthdays.list()).birthdays).toEqual([]);
  });
});
