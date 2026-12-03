// @vitest-environment node

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';
import { desktopSyncPort } from '../background/sync-port';
import { BirthdayRepository } from '../database/birthdays';
import { MobileBirthdayRepository } from '../database/mobile-birthdays';
import { MobileRepository } from '../database/mobile-repository';
import { ValRecallRepository } from '../database/repository';
import { SyncRepository } from '../database/sync-repository';
import type { BirthdayInput } from '../models/birthday';
import { SyncClient } from '../mobile/sync-client';
import type { SyncRequest, SyncResponse } from './contracts';
import { DesktopSyncService, type DesktopSyncPort } from './service';

const T0 = '2026-11-14T09:00:00.000Z';
const connections: { close(): void }[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
});

/** Through real JSON and UTF-8, as the native transport carries it. */
function wire<T>(value: T): T {
  return JSON.parse(new TextDecoder().decode(new TextEncoder().encode(JSON.stringify(value)))) as T;
}

function input(changes: Partial<BirthdayInput> = {}): BirthdayInput {
  return {
    name: '妈妈',
    month: 3,
    day: 5,
    birthYear: 1970,
    wish: '生日快乐',
    note: null,
    wishReminder: true,
    ...changes,
  };
}

interface FixtureOptions {
  /** A desktop whose sync port has no birthday methods, as before birthdays existed. */
  oldDesktop?: boolean;
  /** A phone that never learns the birthday capability, as an app without birthdays. */
  oldPhone?: boolean;
}

async function fixture(options: FixtureOptions = {}) {
  let now = new Date(T0);
  const clock = () => new Date(now);
  const desktopData = new ValRecallRepository({
    indexedDBFactory: new IDBFactory(),
    databaseName: 'synthetic-desktop',
    clock,
  });
  const mobileData = new MobileRepository({
    indexedDBFactory: new IDBFactory(),
    databaseName: 'synthetic-mobile',
    clock,
  });
  connections.push(desktopData, mobileData);
  const tasks = new SyncRepository(desktopData, { clock, legacyLoader: async () => undefined });
  let desktopIds = 0;
  const desktop = new BirthdayRepository(desktopData, {
    clock,
    idGenerator: () => `desktop-${++desktopIds}`,
  });
  let phoneIds = 0;
  const phone = new MobileBirthdayRepository(mobileData, {
    clock,
    idGenerator: () => `phone-${++phoneIds}`,
  });
  const port: DesktopSyncPort = options.oldDesktop
    ? {
        getEpoch: () => tasks.getEpoch(),
        getSnapshot: (zone) => tasks.getSnapshot(zone),
        getChangeState: (zone) => tasks.getChangeState(zone),
        applyOperations: (...args) => tasks.applyOperations(...args),
      }
    : desktopSyncPort(tasks, desktop);
  const service = new DesktopSyncService(
    port,
    () => now.getTime(),
    () => 'Asia/Shanghai',
  );
  let pairedEpoch = await tasks.getEpoch();
  const requests: SyncRequest[] = [];
  const pages: string[] = [];
  const request = async (sent: SyncRequest): Promise<unknown> => {
    requests.push(wire(sent));
    const response: SyncResponse = wire(await service.handle('synthetic-phone', wire(sent)));
    if (response.type === 'page') pages.push(response.chunk);
    if (options.oldPhone && response.type === 'capabilities') {
      const shown: Record<string, unknown> = { ...response };
      delete shown.birthdays;
      return shown;
    }
    return response;
  };
  const client = new SyncClient(mobileData, {
    request,
    clock: () => now.getTime(),
    pairStatus: async () => ({ paired: true, deviceId: 'synthetic-phone', epoch: pairedEpoch }),
  });
  return {
    desktopData,
    mobileData,
    desktop,
    phone,
    client,
    requests,
    pages,
    at(minutes: number) {
      now = new Date(Date.parse(T0) + minutes * 60_000);
      return now.toISOString();
    },
    async rePair() {
      pairedEpoch = await tasks.getEpoch();
      return pairedEpoch;
    },
    types() {
      return requests.map((sent) => sent.type);
    },
  };
}

describe('birthdays between a real desktop and a phone', () => {
  it('carries a phone edit to the desktop and a desktop edit back', async () => {
    const test = await fixture();
    await test.client.sync();
    await test.phone.setFeature(true);
    const created = await test.phone.create(input());
    test.at(1);
    await test.client.sync();
    expect((await test.desktop.list()).birthdays).toEqual([created]);
    expect((await test.desktop.getSettings()).feature).toEqual({ enabled: true, updatedAt: T0 });

    test.at(2);
    const edited = await test.desktop.update(created.id, input({ wish: '电脑上写的祝福' }));
    await test.phone.setReminders({ dailyTime: '08:00' });
    const summary = await test.client.sync();
    expect((await test.phone.load()).birthdays).toEqual([edited]);
    expect((await test.desktop.getSettings()).reminders.dailyTime).toBe('08:00');
    expect(summary).toMatchObject({ birthdayPending: 0, birthdayRefused: 0 });
    expect(await test.phone.load()).toMatchObject({ pendingCount: 0 });
  });

  it('resolves a concurrent edit and delete by the later stamp', async () => {
    const test = await fixture();
    await test.client.sync();
    const mother = await test.phone.create(input());
    const lin = await test.phone.create(input({ name: '小林', month: 7, day: 1 }));
    await test.client.sync();

    // The desktop deletes first and the phone edits later: the edit wins on both.
    test.at(1);
    await test.desktop.remove(mother.id);
    test.at(2);
    const kept = await test.phone.update(mother.id, input({ wish: '手机上改的' }));
    // The phone edits first and the desktop deletes later: the deletion wins on both.
    test.at(3);
    await test.phone.update(lin.id, input({ name: '小林', month: 7, day: 1, note: '晚了' }));
    test.at(4);
    await test.desktop.remove(lin.id);

    await test.client.sync();
    expect((await test.desktop.list()).birthdays).toEqual([kept]);
    expect((await test.phone.load()).birthdays).toEqual([kept]);
    expect((await test.desktop.getReplica()).entries).toContainEqual({
      id: lin.id,
      schemaVersion: 1,
      deleted: true,
      updatedAt: test.at(4),
    });
    expect(await test.phone.load()).toMatchObject({ pendingCount: 0 });
    test.requests.splice(0);
    await test.client.sync();
    expect(test.types()).toEqual(['capabilities', 'pull']);
  });

  it('brings the whole phone list and the switch back after the desktop deletes everything', async () => {
    const test = await fixture();
    await test.client.sync();
    await test.phone.setFeature(true);
    const mother = await test.phone.create(input());
    const alex = await test.phone.create(input({ name: 'Alex', month: 12, day: 31 }));
    await test.client.sync();
    expect((await test.desktop.list()).birthdays).toHaveLength(2);

    test.at(5);
    await test.desktopData.clearAll();
    expect((await test.desktop.list()).birthdays).toEqual([]);
    expect((await test.desktop.getSettings()).feature.enabled).toBe(false);
    const epoch = await test.rePair();
    await expect(test.client.sync()).rejects.toMatchObject({
      code: 'EPOCH_CHANGED',
      newEpoch: epoch,
    });
    await test.mobileData.acceptNewEpoch(epoch);
    expect(await test.phone.load()).toMatchObject({ epoch, pendingCount: 3 });

    await test.client.sync();
    expect((await test.desktop.list()).birthdays).toEqual([mother, alex]);
    expect((await test.desktop.getSettings()).feature.enabled).toBe(true);
    expect(await test.phone.load()).toMatchObject({ pendingCount: 0, birthdays: [mother, alex] });
  });

  it('settles a replace import by stamp: a newer backup tombstone wins, an older one loses', async () => {
    const test = await fixture();
    await test.client.sync();
    const mother = await test.phone.create(input());
    const lin = await test.phone.create(input({ name: '小林' }));
    await test.client.sync();
    test.at(1);
    await test.desktop.remove(mother.id);
    await test.desktop.remove(lin.id);
    const backup: unknown = JSON.parse(JSON.stringify(await test.desktopData.exportData()));
    test.at(2);
    const edited = await test.phone.update(lin.id, input({ name: '小林', wish: '备份之后改的' }));
    await test.desktopData.importData(backup, 'replace');

    const epoch = await test.rePair();
    await expect(test.client.sync()).rejects.toMatchObject({ code: 'EPOCH_CHANGED' });
    await test.mobileData.acceptNewEpoch(epoch);
    await test.client.sync();
    expect((await test.desktop.list()).birthdays).toEqual([edited]);
    expect((await test.phone.load()).birthdays).toEqual([edited]);
    expect(await test.phone.pending(epoch)).toMatchObject({ entries: [] });
  });

  it('leaves birthdays out with a desktop that does not sync them', async () => {
    const test = await fixture({ oldDesktop: true });
    await test.client.sync();
    await test.phone.create(input());
    await test.client.sync();
    expect(test.types()).toEqual(['capabilities', 'pull', 'capabilities', 'pull']);
    expect(test.requests.some((sent) => 'birthdays' in sent)).toBe(false);
    expect(await test.phone.load()).toMatchObject({ pendingCount: 1 });
    expect((await test.desktop.list()).birthdays).toEqual([]);
  });

  it('keeps the sync of a phone without birthdays as it was', async () => {
    const test = await fixture({ oldPhone: true });
    await test.desktop.create(input());
    await test.client.sync();
    await test.mobileData.createTask({ title: '读书', recurrence: 'daily' });
    await test.client.sync();
    expect(test.types()).toEqual(['capabilities', 'pull', 'capabilities', 'push', 'pull']);
    expect(test.requests.some((sent) => 'birthdays' in sent)).toBe(false);
    expect(test.pages.every((chunk) => !('birthdays' in (JSON.parse(chunk) as object)))).toBe(true);
    expect((await test.desktopData.listTasks()).map((task) => task.title)).toEqual(['读书']);
    expect((await test.phone.load()).birthdays).toEqual([]);
    expect((await test.desktop.list()).birthdays).toHaveLength(1);
  });
});
