// @vitest-environment node

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MobileBirthdayRepository } from '../database/mobile-birthdays';
import { MobileRepository } from '../database/mobile-repository';
import type { BirthdayEntry, BirthdayInput, BirthdayRecord } from '../models/birthday';
import {
  DEFAULT_BIRTHDAY_SETTINGS,
  mergeBirthdaySettings,
  type BirthdaySettings,
} from '../models/birthday-replica';
import { DEFAULT_ALLOWANCE } from '../shared/allowance';
import type { SyncRequest, SyncSnapshot } from '../sync/contracts';
import { SYNC_PAGE_CHARACTERS } from '../sync/protocol';
import { MOBILE_SYNC_REQUEST_BYTES, SyncClient } from './sync-client';

const T0 = '2026-11-14T09:00:00.000Z';
type BirthdaysRequest = Extract<SyncRequest, { type: 'birthdays' }>;
type PullRequest = Extract<SyncRequest, { type: 'pull' }>;

function snapshot(): SyncSnapshot {
  return {
    version: 2,
    sequence: 1,
    contentRevision: 'revision-1',
    epoch: 'epoch-1',
    generatedAt: T0,
    timeZone: 'Europe/London',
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
    wishReminder: true,
    ...changes,
  };
}

function record(changes: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id: 'birthday-desktop',
    schemaVersion: 1,
    deleted: false,
    createdAt: T0,
    updatedAt: T0,
    ...input({ name: '小林' }),
    ...changes,
  };
}

/** A computer that answers like the desktop service, with knobs for each test. */
class FakeComputer {
  state = snapshot();
  requests: SyncRequest[] = [];
  capabilities: Record<string, unknown> = { protocol: 2, wallet: 2, birthdays: 1 };
  entries = new Map<string, BirthdayEntry>();
  settings: BirthdaySettings = structuredClone(DEFAULT_BIRTHDAY_SETTINGS);
  /** Ids this computer refuses, as the live limit would. */
  skip = new Set<string>();
  /** False leaves the block out of a flagged pull, as an oversized one is. */
  includeBlock = true;
  reply: (request: BirthdaysRequest) => unknown = (request) => {
    const taken = request.replica.entries.filter((entry) => !this.skip.has(entry.id));
    for (const entry of taken) this.entries.set(entry.id, entry);
    if (request.replica.settings)
      this.settings = mergeBirthdaySettings(this.settings, request.replica.settings);
    return {
      version: 2,
      type: 'birthdays',
      epoch: request.epoch,
      merged: taken.length,
      skipped: request.replica.entries
        .filter((entry) => this.skip.has(entry.id))
        .map((entry) => entry.id),
      tombstones: [],
    };
  };

  handle = async (request: SyncRequest): Promise<unknown> => {
    this.requests.push(structuredClone(request));
    if (request.type === 'capabilities')
      return { version: 2, type: 'capabilities', epoch: request.epoch, ...this.capabilities };
    if (request.type === 'birthdays') return this.reply(request);
    if (request.type === 'change-state')
      return {
        version: 2,
        type: 'change-state',
        epoch: request.epoch,
        contentRevision: this.state.contentRevision,
        timeZone: this.state.timeZone,
      };
    if (request.type !== 'pull') throw new Error('Unexpected request');
    if (request.token === null) this.state.sequence += 1;
    const block = { version: 1, entries: [...this.entries.values()], settings: this.settings };
    const body =
      request.birthdays === 1 && this.includeBlock
        ? { ...this.state, birthdays: block }
        : this.state;
    const json = JSON.stringify(body);
    const end = Math.min(request.cursor + SYNC_PAGE_CHARACTERS, json.length);
    return {
      version: 2,
      type: 'page',
      epoch: request.epoch,
      token: 'snapshot-token',
      cursor: request.cursor,
      chunk: json.slice(request.cursor, end),
      nextCursor: end < json.length ? end : null,
    };
  };

  types(): string[] {
    return this.requests.map((request) => request.type);
  }

  birthdayRequests(): BirthdaysRequest[] {
    return this.requests.filter(
      (request): request is BirthdaysRequest => request.type === 'birthdays',
    );
  }

  pulls(): PullRequest[] {
    return this.requests.filter((request): request is PullRequest => request.type === 'pull');
  }
}

let repository: MobileRepository;
let birthdays: MobileBirthdayRepository;
let computer: FakeComputer;
let client: SyncClient;
let now: Date;

beforeEach(async () => {
  now = new Date(T0);
  let ids = 0;
  repository = new MobileRepository({
    indexedDBFactory: new IDBFactory(),
    databaseName: 'sync-birthdays',
    clock: () => now,
  });
  birthdays = new MobileBirthdayRepository(repository, {
    clock: () => now,
    idGenerator: () => `birthday-${String(++ids).padStart(3, '0')}`,
  });
  computer = new FakeComputer();
  client = new SyncClient(repository, {
    request: computer.handle,
    pairStatus: async () => ({ paired: true, deviceId: 'phone-1', epoch: 'epoch-1' }),
  });
  await repository.applySnapshot(snapshot());
});

afterEach(() => {
  repository.close();
});

describe('birthdays in the phone sync', () => {
  it('sends no birthdays and no flag to a computer without the capability', async () => {
    delete computer.capabilities.birthdays;
    await birthdays.create(input());
    await birthdays.setFeature(true);
    const summary = await client.sync();
    expect(computer.types()).toEqual(['capabilities', 'pull']);
    expect(computer.pulls().some((pull) => 'birthdays' in pull)).toBe(false);
    expect(client.birthdays).toBe(false);
    expect(summary).toMatchObject({ birthdayPending: 2, birthdayRefused: 0 });
    expect(summary).not.toHaveProperty('birthdayMerge');
    expect(await birthdays.load()).toMatchObject({ pendingCount: 2 });
  });

  it('refuses a capability value it does not know', async () => {
    computer.capabilities.birthdays = 2;
    await expect(client.sync()).rejects.toMatchObject({ code: 'UPGRADE_REQUIRED' });
    expect(computer.types()).toEqual(['capabilities']);
  });

  it('pushes pending rows in batches before the pull, then flags the pull', async () => {
    await birthdays.setFeature(true);
    for (let index = 0; index < 120; index += 1)
      await birthdays.create(input({ name: `Alex ${index}`, wish: '生日快乐 🎂\n'.repeat(30) }));
    const desktop = record();
    computer.entries.set(desktop.id, desktop);
    const summary = await client.sync();
    // The block makes the snapshot span more than one page.
    expect(computer.types()).toEqual([
      'capabilities',
      'birthdays',
      'birthdays',
      'birthdays',
      'pull',
      'pull',
    ]);
    const batches = computer.birthdayRequests();
    expect(batches.map((batch) => batch.replica.entries.length)).toEqual([50, 50, 20]);
    expect(batches.map((batch) => batch.replica.settings?.feature.enabled ?? null)).toEqual([
      true,
      null,
      null,
    ]);
    expect(
      batches.every(
        (batch) =>
          new TextEncoder().encode(JSON.stringify(batch)).length <= MOBILE_SYNC_REQUEST_BYTES,
      ),
    ).toBe(true);
    expect(
      new Set(batches.flatMap((batch) => batch.replica.entries.map(({ id }) => id))).size,
    ).toBe(120);
    expect(computer.pulls().every((pull) => pull.birthdays === 1)).toBe(true);
    expect(computer.settings.feature).toEqual({ enabled: true, updatedAt: T0 });
    const loaded = await birthdays.load();
    expect(loaded.birthdays).toHaveLength(121);
    expect(loaded.birthdays.find((entry) => entry.id === desktop.id)).toEqual(desktop);
    expect(summary).toMatchObject({
      birthdayPending: 0,
      birthdayRefused: 0,
      birthdayMerge: { merged: 1, rejectedIds: [], droppedCount: 0 },
    });
    computer.requests = [];
    await client.sync();
    expect(computer.types()).toEqual(['capabilities', 'pull', 'pull']);
  });

  it('marks skipped rows refused and does not send them again', async () => {
    const one = await birthdays.create(input());
    const two = await birthdays.create(input({ name: '小林' }));
    computer.skip.add(one.id);
    const summary = await client.sync();
    expect(computer.entries.has(two.id)).toBe(true);
    expect(summary).toMatchObject({ birthdayPending: 0, birthdayRefused: 1 });
    computer.requests = [];
    await client.sync();
    expect(computer.types()).toEqual(['capabilities', 'pull']);
    now = new Date('2026-11-14T10:00:00.000Z');
    await birthdays.update(one.id, input({ wish: '新年快乐' }));
    await client.sync();
    expect(computer.birthdayRequests().map((batch) => batch.replica.entries)).toEqual([
      [{ ...one, wish: '新年快乐', updatedAt: '2026-11-14T10:00:00.000Z' }],
    ]);
  });

  it('keeps a row edited during the request pending for the next sync only', async () => {
    const one = await birthdays.create(input());
    const reply = computer.reply;
    computer.reply = async (request) => {
      now = new Date('2026-11-14T10:00:00.000Z');
      await birthdays.update(one.id, input({ note: '同步时改的' }));
      computer.reply = reply;
      return reply(request);
    };
    const summary = await client.sync();
    expect(computer.types()).toEqual(['capabilities', 'birthdays', 'pull']);
    expect(summary.birthdayPending).toBe(1);
    computer.requests = [];
    await client.sync();
    expect(computer.birthdayRequests()[0]?.replica.entries).toMatchObject([{ note: '同步时改的' }]);
    expect((await birthdays.load()).pendingCount).toBe(0);
  });

  it('stores the tombstones the computer returns for sent rows', async () => {
    const one = await birthdays.create(input());
    computer.includeBlock = false;
    const deleted = {
      id: one.id,
      schemaVersion: 1,
      deleted: true,
      updatedAt: '2026-11-14T09:30:00.000Z',
    };
    computer.reply = (request) => ({
      version: 2,
      type: 'birthdays',
      epoch: request.epoch,
      merged: 1,
      skipped: [],
      tombstones: [
        deleted,
        { ...deleted, id: 'birthday-unsent' },
        { id: 'not a sync id', deleted: true },
      ],
    });
    await client.sync();
    expect(await birthdays.load()).toMatchObject({ birthdays: [], pendingCount: 0 });
    expect(await birthdays.pending('epoch-1')).toMatchObject({ entries: [] });
  });

  it.each([
    ['an error answer', { version: 2, type: 'error', code: 'INVALID_REQUEST', message: '无效' }],
    ['a busy computer', { version: 2, type: 'error', code: 'UNAVAILABLE', message: '忙' }],
    ['an unknown id in skipped', { skipped: ['birthday-other'] }],
    ['a count above the batch', { merged: 51 }],
  ])('tries a refused birthdays request once and still pulls: %s', async (_name, answer) => {
    for (let index = 0; index < 60; index += 1)
      await birthdays.create(input({ name: `Alex ${index}` }));
    computer.reply = (request) =>
      'type' in answer
        ? answer
        : {
            version: 2,
            type: 'birthdays',
            epoch: request.epoch,
            merged: 0,
            skipped: [],
            tombstones: [],
            ...answer,
          };
    const summary = await client.sync();
    expect(computer.types()).toEqual(['capabilities', 'birthdays', 'pull']);
    expect(summary).toMatchObject({ snapshotUpdated: true, birthdayPending: 60 });
  });

  it('stops the sync when the birthdays request meets a new computer epoch', async () => {
    await birthdays.create(input());
    computer.reply = () => ({
      version: 2,
      type: 'error',
      code: 'EPOCH_CHANGED',
      message: '已恢复',
    });
    await expect(client.sync()).rejects.toMatchObject({ code: 'EPOCH_CHANGED' });
    expect(computer.types()).toEqual(['capabilities', 'birthdays']);
    expect((await birthdays.load()).pendingCount).toBe(1);
  });

  it('propagates a transport failure of the birthdays request', async () => {
    await birthdays.create(input());
    computer.reply = () => {
      throw new Error('socket closed');
    };
    await expect(client.sync()).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(computer.types()).toEqual(['capabilities', 'birthdays']);
  });

  it('changes no row when a flagged pull leaves the block out', async () => {
    const one = await birthdays.create(input());
    await client.sync();
    expect((await birthdays.load()).pendingCount).toBe(0);
    // The computer loses the row; a pull without the block cannot tell.
    computer.entries.clear();
    computer.includeBlock = false;
    const summary = await client.sync();
    expect(summary).not.toHaveProperty('birthdayMerge');
    expect(await birthdays.pending('epoch-1')).toMatchObject({ entries: [] });
    computer.includeBlock = true;
    computer.requests = [];
    await client.sync();
    expect(computer.types()).toEqual(['capabilities', 'pull']);
    // The whole replica lacks a row it held, so the next sync sends it again.
    expect(await birthdays.pending('epoch-1')).toMatchObject({ entries: [one] });
    await client.sync();
    expect(computer.birthdayRequests().map((batch) => batch.replica.entries)).toEqual([[one]]);
    expect(computer.entries.get(one.id)).toEqual(one);
  });

  it('skips the change probe for pending birthdays only when the computer syncs them', async () => {
    computer.capabilities.changeProbe = 1;
    await client.sync();
    computer.requests = [];
    await client.checkForChanges();
    expect(computer.types()).toEqual(['change-state']);
    await birthdays.create(input());
    computer.requests = [];
    await client.checkForChanges();
    expect(computer.types()).toEqual(['capabilities', 'birthdays', 'pull']);

    delete computer.capabilities.birthdays;
    await client.sync();
    await birthdays.create(input({ name: '小林' }));
    computer.requests = [];
    const summary = await client.checkForChanges();
    // Only the small capability check is added; nothing is downloaded.
    expect(computer.types()).toEqual(['change-state', 'capabilities']);
    expect(summary).toMatchObject({ snapshotUpdated: false, birthdayPending: 1 });
  });

  it('sends birthdays written for an old computer once it is updated in place', async () => {
    computer.capabilities.changeProbe = 1;
    delete computer.capabilities.birthdays;
    await client.sync();
    expect(client.birthdays).toBe(false);
    const one = await birthdays.create(input());
    // The computer gains the capability with the same epoch and content revision.
    computer.capabilities.birthdays = 1;
    computer.requests = [];
    let synchronizing = 0;
    const summary = await client.checkForChanges(() => (synchronizing += 1));
    expect(computer.types()).toEqual(['change-state', 'capabilities', 'birthdays', 'pull']);
    expect(synchronizing).toBe(1);
    expect(client.birthdays).toBe(true);
    expect(computer.entries.get(one.id)).toEqual(one);
    expect(summary).toMatchObject({ snapshotUpdated: true, birthdayPending: 0 });
    computer.requests = [];
    await client.checkForChanges();
    expect(computer.types()).toEqual(['change-state']);
  });
});

describe('the default birthday rows of a sync client', () => {
  it('reads the same database as the repository it was given', async () => {
    const settings: BirthdaySettings = {
      ...DEFAULT_BIRTHDAY_SETTINGS,
      feature: { enabled: true, updatedAt: T0 },
    };
    const entries: BirthdayEntry[] = [record()];
    computer.entries.set(record().id, record());
    computer.settings = settings;
    await client.sync();
    expect(await birthdays.load()).toMatchObject({ birthdays: entries, settings, pendingCount: 0 });
  });
});
