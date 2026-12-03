import { describe, expect, it } from 'vitest';

import type { BirthdayEntry, BirthdayRecord, BirthdayTombstone } from './birthday';
import {
  BIRTHDAY_EPOCH_STAMP,
  DEFAULT_BIRTHDAY_SETTINGS,
  canonicalBirthdayJson,
  compareBirthdayEntries,
  mergeBirthdayEntries,
  mergeBirthdaySettings,
  mergeImportedBirthdays,
  nextBirthdayStamp,
  pruneBirthdayTombstones,
  readBirthdayReplica,
  readBirthdaySettings,
  setBirthdayFeature,
  setBirthdayReminders,
  type BirthdaySettings,
} from './birthday-replica';

function live(
  id: string,
  updatedAt: string,
  overrides: Partial<BirthdayRecord> = {},
): BirthdayRecord {
  return {
    id,
    schemaVersion: 1,
    deleted: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt,
    name: '妈妈',
    month: 3,
    day: 5,
    birthYear: null,
    wish: '',
    note: null,
    wishReminder: false,
    ...overrides,
  };
}

function tomb(id: string, updatedAt: string): BirthdayTombstone {
  return { id, schemaVersion: 1, deleted: true, updatedAt };
}

function at(minute: number, millisecond = 0): string {
  return new Date(Date.UTC(2026, 10, 14, 9, minute, 0, millisecond)).toISOString();
}

/** A tiny deterministic generator, so the property checks replay the same histories. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('empty choice');
  return item;
}

const STAMPS = [
  '2026-11-14T09:00:00Z',
  '2026-11-14T09:00:00.000Z',
  '2026-11-14T09:00:00.001Z',
  '2026-11-14T09:00:00.002Z',
  '2026-11-14T09:05:00.000Z',
];

function randomReplica(random: () => number): BirthdayEntry[] {
  const entries: BirthdayEntry[] = [];
  for (const id of ['birthday-one', 'birthday-two', 'birthday-three', 'birthday-four']) {
    const roll = random();
    if (roll < 0.25) continue;
    const updatedAt = pick(random, STAMPS);
    if (roll < 0.5) entries.push(tomb(id, updatedAt));
    else {
      entries.push(
        live(id, updatedAt, {
          name: pick(random, ['妈妈', '小林', 'Alex']),
          day: pick(random, [1, 5, 29]),
          wishReminder: random() < 0.5,
        }),
      );
    }
  }
  return entries;
}

function merged(a: readonly BirthdayEntry[], b: readonly BirthdayEntry[]): BirthdayEntry[] {
  return mergeBirthdayEntries(a, b).entries;
}

function liveOf(entries: readonly BirthdayEntry[]): BirthdayEntry[] {
  return entries.filter((entry) => !entry.deleted);
}

const MAX_STAMP = '9999-12-31T23:59:59.999Z';

describe('birthday stamps', () => {
  const now = new Date('2026-11-14T09:30:00.000Z');

  it('uses the clock when there is no previous stamp or it is older', () => {
    expect(nextBirthdayStamp(null, now)).toBe('2026-11-14T09:30:00.000Z');
    expect(nextBirthdayStamp('2026-11-14T09:00:00Z', now)).toBe('2026-11-14T09:30:00.000Z');
  });

  it('follows a future previous stamp by one millisecond instead of refusing it', () => {
    expect(nextBirthdayStamp('2030-01-01T00:00:00.000Z', now)).toBe('2030-01-01T00:00:00.001Z');
    expect(nextBirthdayStamp('2026-11-14T09:30:00.000Z', now)).toBe('2026-11-14T09:30:00.001Z');
  });

  it('still moves forward when the clock went backwards', () => {
    const first = nextBirthdayStamp(null, now);
    const second = nextBirthdayStamp(first, new Date('2026-11-14T08:00:00.000Z'));
    expect(second).toBe('2026-11-14T09:30:00.001Z');
    expect(compareBirthdayEntries(live('birthday-one', second), live('birthday-one', first))).toBe(
      1,
    );
  });

  it('refuses an invalid clock or previous stamp', () => {
    expect(() => nextBirthdayStamp(null, new Date(Number.NaN))).toThrow('时间无效。');
    expect(() => nextBirthdayStamp('yesterday', now)).toThrow('时间无效。');
    expect(() => nextBirthdayStamp(null, new Date(Date.UTC(10000, 0, 1)))).toThrow('时间无效。');
  });

  it('stays at the largest stamp instead of failing', () => {
    expect(nextBirthdayStamp(MAX_STAMP, now)).toBe(MAX_STAMP);
    expect(nextBirthdayStamp('9999-12-31T23:59:59.998Z', now)).toBe(MAX_STAMP);
  });
});

describe('birthday entry order', () => {
  it('writes canonical JSON with sorted keys', () => {
    expect(canonicalBirthdayJson(tomb('birthday-one', at(0)))).toBe(
      '{"deleted":true,"id":"birthday-one","schemaVersion":1,"updatedAt":"2026-11-14T09:00:00.000Z"}',
    );
    const json = canonicalBirthdayJson(live('birthday-one', at(0)));
    expect(Object.keys(JSON.parse(json) as object)).toEqual([
      'birthYear',
      'createdAt',
      'day',
      'deleted',
      'id',
      'month',
      'name',
      'note',
      'schemaVersion',
      'updatedAt',
      'wish',
      'wishReminder',
    ]);
  });

  it('lets the later stamp win, then a tombstone, then the larger canonical JSON', () => {
    expect(compareBirthdayEntries(live('birthday-one', at(1)), tomb('birthday-one', at(0)))).toBe(
      1,
    );
    expect(compareBirthdayEntries(tomb('birthday-one', at(0)), live('birthday-one', at(1)))).toBe(
      -1,
    );
    expect(compareBirthdayEntries(tomb('birthday-one', at(0)), live('birthday-one', at(0)))).toBe(
      1,
    );
    // The same millisecond written two ways is still a tie on time.
    expect(
      compareBirthdayEntries(
        tomb('birthday-one', '2026-11-14T09:00:00Z'),
        live('birthday-one', '2026-11-14T09:00:00.000Z'),
      ),
    ).toBe(1);
    const alex = live('birthday-one', at(0), { name: 'Alex' });
    const mom = live('birthday-one', at(0), { name: '妈妈' });
    expect(compareBirthdayEntries(mom, alex)).toBe(1);
    expect(compareBirthdayEntries(alex, mom)).toBe(-1);
    expect(compareBirthdayEntries(alex, { ...alex })).toBe(0);
  });

  it('is a total order on generated entries', () => {
    const random = lcg(7);
    const pool: BirthdayEntry[] = [];
    for (let round = 0; round < 12; round += 1) pool.push(...randomReplica(random));
    for (const a of pool) {
      for (const b of pool) {
        const ab = Math.sign(compareBirthdayEntries(a, b));
        expect(ab + Math.sign(compareBirthdayEntries(b, a))).toBe(0);
        expect(ab === 0).toBe(canonicalBirthdayJson(a) === canonicalBirthdayJson(b));
        for (const c of pool.slice(0, 12)) {
          if (ab > 0 && compareBirthdayEntries(b, c) > 0) {
            expect(compareBirthdayEntries(a, c)).toBeGreaterThan(0);
          }
        }
      }
    }
  });
});

describe('birthday merge', () => {
  it('keeps the winner per id and sorts the output by id', () => {
    const local = [live('birthday-two', at(0)), live('birthday-one', at(0))];
    const incoming = [live('birthday-one', at(1), { name: '小林' }), live('birthday-three', at(0))];
    const result = mergeBirthdayEntries(local, incoming);
    expect(result.entries.map((entry) => entry.id)).toEqual([
      'birthday-one',
      'birthday-three',
      'birthday-two',
    ]);
    expect(result.entries[0]).toEqual(live('birthday-one', at(1), { name: '小林' }));
    expect(result.changed).toBe(true);
    expect(result.rejectedIds).toEqual([]);
  });

  it('reports no change when the incoming side adds nothing new', () => {
    const local = [live('birthday-one', at(2)), tomb('birthday-two', at(2))];
    const result = mergeBirthdayEntries(local, [
      live('birthday-one', at(1)),
      live('birthday-two', at(1)),
    ]);
    expect(result.changed).toBe(false);
    expect(result.entries).toEqual(local);
    expect(mergeBirthdayEntries(local, local).changed).toBe(false);
    expect(mergeBirthdayEntries([...local, local[0] as BirthdayEntry], []).changed).toBe(true);
  });

  it('lets a later edit beat a delete and a later delete beat an edit', () => {
    const deleted = tomb('birthday-one', at(1));
    const editedLater = live('birthday-one', at(2), { name: '小林' });
    expect(merged([deleted], [editedLater])).toEqual([editedLater]);
    expect(merged([editedLater], [deleted])).toEqual([editedLater]);

    const edited = live('birthday-one', at(1), { name: '小林' });
    const deletedLater = tomb('birthday-one', at(2));
    expect(merged([edited], [deletedLater])).toEqual([deletedLater]);
    expect(merged([deletedLater], [edited])).toEqual([deletedLater]);
  });

  it('lets a tombstone win when the stamps are equal', () => {
    const edited = live('birthday-one', at(1));
    const deleted = tomb('birthday-one', at(1));
    expect(merged([edited], [deleted])).toEqual([deleted]);
    expect(merged([deleted], [edited])).toEqual([deleted]);
  });

  it('is commutative, associative and idempotent on seeded histories', () => {
    const random = lcg(20261114);
    for (let round = 0; round < 300; round += 1) {
      const a = randomReplica(random);
      const b = randomReplica(random);
      const c = randomReplica(random);
      expect(merged(a, b)).toEqual(merged(b, a));
      expect(merged(merged(a, b), c)).toEqual(merged(a, merged(b, c)));
      expect(merged(a, a)).toEqual(merged(a, []));
      const ab = merged(a, b);
      expect(merged(ab, b)).toEqual(ab);
      expect(merged(ab, a)).toEqual(ab);
      expect(mergeBirthdayEntries(ab, ab).changed).toBe(false);
    }
  });

  it('shows the documented result when one device runs five minutes fast', () => {
    const synced = live('birthday-one', '2026-11-14T09:00:00.000Z');
    // Real 10:00: the phone, five minutes fast, edits the record.
    const phoneEdit = live(
      'birthday-one',
      nextBirthdayStamp(synced.updatedAt, new Date('2026-11-14T10:05:00.000Z')),
      {
        name: '小林',
      },
    );
    // Real 10:02: the desktop deletes it without having seen the edit.
    const desktopDelete = tomb(
      'birthday-one',
      nextBirthdayStamp(synced.updatedAt, new Date('2026-11-14T10:02:00.000Z')),
    );
    // The concurrent edit wins although the delete happened later in real time.
    expect(merged([desktopDelete], [phoneEdit])).toEqual([phoneEdit]);
    expect(merged([phoneEdit], [desktopDelete])).toEqual([phoneEdit]);
    // After seeing the edit, a delete at real 10:03 is stamped after it and wins.
    const deleteAfterSync = tomb(
      'birthday-one',
      nextBirthdayStamp(phoneEdit.updatedAt, new Date('2026-11-14T10:03:00.000Z')),
    );
    expect(deleteAfterSync.updatedAt).toBe('2026-11-14T10:05:00.001Z');
    expect(merged([phoneEdit], [deleteAfterSync])).toEqual([deleteAfterSync]);

    // The feature switch behaves the same way.
    const phoneOn = setBirthdayFeature(
      DEFAULT_BIRTHDAY_SETTINGS,
      true,
      new Date('2026-11-14T10:05:00.000Z'),
    );
    const desktopOff = setBirthdayFeature(
      DEFAULT_BIRTHDAY_SETTINGS,
      false,
      new Date('2026-11-14T10:02:00.000Z'),
    );
    expect(mergeBirthdaySettings(phoneOn, desktopOff).feature.enabled).toBe(true);
    const offAfterSync = setBirthdayFeature(phoneOn, false, new Date('2026-11-14T10:03:00.000Z'));
    expect(mergeBirthdaySettings(phoneOn, offAfterSync).feature).toEqual({
      enabled: false,
      updatedAt: '2026-11-14T10:05:00.001Z',
    });
  });

  it('prunes the oldest tombstones, which lets an old record come back', () => {
    const tombstones = Array.from({ length: 501 }, (_, index) =>
      tomb(`birthday-${String(index).padStart(3, '0')}`, at(0, index)),
    );
    const pruned = mergeBirthdayEntries(tombstones, []);
    expect(pruned.changed).toBe(true);
    expect(pruned.entries).toHaveLength(500);
    expect(pruned.entries.some((entry) => entry.id === 'birthday-000')).toBe(false);

    const oldCopy = live('birthday-000', '2026-11-01T00:00:00.000Z');
    // While the tombstone exists it wins, and it outlives the limit in the merge it wins.
    const contested = merged(tombstones, [oldCopy]);
    expect(contested.find((entry) => entry.id === 'birthday-000')).toEqual(tombstones[0]);
    expect(contested).toHaveLength(501);
    expect(merged(pruned.entries, [oldCopy]).find((entry) => entry.id === 'birthday-000')).toEqual(
      oldCopy,
    );
  });

  it('gives the same result when the same batch arrives twice at the tombstone limit', () => {
    const desktop: BirthdayEntry[] = [
      tomb('birthday-x', at(0, 100)),
      ...Array.from({ length: 499 }, (_, index) =>
        tomb(`birthday-${String(index).padStart(3, '0')}`, at(0, 101 + index)),
      ),
    ];
    const batch = [live('birthday-x', at(0, 50)), tomb('birthday-y', at(0, 900))];
    const first = mergeBirthdayEntries(desktop, batch);
    expect(first.entries.find((entry) => entry.id === 'birthday-x')).toEqual(desktop[0]);
    const again = mergeBirthdayEntries(first.entries, batch);
    expect(again.entries).toEqual(first.entries);
    expect(again.changed).toBe(false);
    // The device that sent the old copy then receives the deletion.
    expect(
      merged([live('birthday-x', at(0, 50))], first.entries).find(
        (entry) => entry.id === 'birthday-x',
      ),
    ).toEqual(desktop[0]);
    // A later merge that does not contest it prunes it.
    const later = mergeBirthdayEntries(first.entries, [tomb('birthday-z', at(0, 950))]);
    expect(later.entries.some((entry) => entry.id === 'birthday-x')).toBe(false);
    expect(later.entries.filter((entry) => entry.deleted)).toHaveLength(500);
  });

  it('stays commutative and keeps the live records on redelivery at the tombstone limit', () => {
    // 499 shared tombstones newer than the generated early stamps and older than 09:05.
    const base = Array.from({ length: 499 }, (_, index) =>
      tomb(`base-${String(index).padStart(3, '0')}`, at(0, 3 + index)),
    );
    const random = lcg(5);
    for (let round = 0; round < 200; round += 1) {
      const a = [...base, ...randomReplica(random)];
      const b = randomReplica(random);
      const ab = merged(a, b);
      expect(ab).toEqual(merged(b, a));
      expect(liveOf(merged(ab, b))).toEqual(liveOf(ab));
      expect(liveOf(merged(ab, a))).toEqual(liveOf(ab));
      expect(liveOf(merged(b, ab))).toEqual(liveOf(ab));
    }
  });

  it('keeps live records and the newest tombstones when pruning', () => {
    const entries = [
      tomb('birthday-one', at(3)),
      live('birthday-two', at(0)),
      tomb('birthday-three', at(1)),
    ];
    expect(pruneBirthdayTombstones(entries, 1)).toEqual([entries[0], entries[1]]);
    expect(pruneBirthdayTombstones(entries, 0)).toEqual([entries[1]]);
    expect(pruneBirthdayTombstones(entries)).toEqual(entries);
    expect(() => pruneBirthdayTombstones(entries, -1)).toThrow();
  });

  it('refuses newly live ids beyond 1000 and keeps every locally live id', () => {
    const local: BirthdayEntry[] = Array.from({ length: 999 }, (_, index) =>
      live(`birthday-${String(index + 1).padStart(4, '0')}`, at(0)),
    );
    local.push(tomb('birthday-1002', at(0)));
    const incoming = [
      live('birthday-1003', at(1)),
      live('birthday-1001', at(1)),
      live('birthday-1002', at(1)),
      live('birthday-0001', at(1), { name: '小林' }),
    ];
    const result = mergeBirthdayEntries(local, incoming);
    expect(result.rejectedIds).toEqual(['birthday-1002', 'birthday-1003']);
    expect(result.entries.filter((entry) => !entry.deleted)).toHaveLength(1000);
    expect(result.entries.find((entry) => entry.id === 'birthday-1001')).toEqual(incoming[1]);
    expect(result.entries.find((entry) => entry.id === 'birthday-1002')).toEqual(
      tomb('birthday-1002', at(0)),
    );
    expect(result.entries.some((entry) => entry.id === 'birthday-1003')).toBe(false);
    expect(result.entries.find((entry) => entry.id === 'birthday-0001')).toEqual(incoming[3]);
    expect(result.changed).toBe(true);
  });
});

describe('birthday backup import', () => {
  const now = new Date('2026-11-14T09:30:00.000Z');

  it('restamps an imported record over a local tombstone so both devices bring it back', () => {
    const desktop = [tomb('birthday-one', '2026-11-14T10:00:00.000Z')];
    const phone = [tomb('birthday-one', '2026-11-14T10:00:00.000Z')];
    const backup = [live('birthday-one', '2026-11-14T08:00:00.000Z')];
    const restored = mergeImportedBirthdays(desktop, backup, now);
    expect(restored.changed).toBe(true);
    expect(restored.entries).toEqual([live('birthday-one', '2026-11-14T10:00:00.001Z')]);
    // A plain merge would have kept the deletion.
    expect(merged(desktop, backup)).toEqual(desktop);
    expect(merged(phone, restored.entries)).toEqual(restored.entries);
  });

  it('uses the clock when it is later than both stamps', () => {
    const restored = mergeImportedBirthdays(
      [tomb('birthday-one', '2026-11-14T08:00:00.000Z')],
      [live('birthday-one', '2026-11-14T09:00:00.000Z')],
      now,
    );
    expect(restored.entries[0]?.updatedAt).toBe('2026-11-14T09:30:00.000Z');
  });

  it('imports the other rows when a local tombstone holds the largest stamp', () => {
    const restored = mergeImportedBirthdays(
      [tomb('birthday-one', MAX_STAMP)],
      [live('birthday-one', at(0)), live('birthday-two', at(0))],
      now,
    );
    // The restamp cannot pass the largest stamp, so the tombstone keeps winning the tie.
    expect(restored.entries).toEqual([
      tomb('birthday-one', MAX_STAMP),
      live('birthday-two', at(0)),
    ]);
    expect(restored.changed).toBe(true);
  });

  it('merges live against live and imported tombstones in the normal order', () => {
    const newer = live('birthday-one', at(2), { name: '小林' });
    const older = live('birthday-one', at(1));
    expect(mergeImportedBirthdays([newer], [older], now)).toEqual({
      entries: [newer],
      changed: false,
      rejectedIds: [],
    });
    expect(mergeImportedBirthdays([older], [newer], now).entries).toEqual([newer]);
    expect(mergeImportedBirthdays([newer], [tomb('birthday-one', at(1))], now).entries).toEqual([
      newer,
    ]);
    expect(mergeImportedBirthdays([older], [tomb('birthday-one', at(2))], now).entries).toEqual([
      tomb('birthday-one', at(2)),
    ]);
    expect(mergeImportedBirthdays([], [older], now).entries).toEqual([older]);
  });
});

describe('birthday replica reader', () => {
  it('never throws on garbage', () => {
    const empty = { version: 1, entries: [], settings: null, droppedCount: 0 };
    for (const value of [null, undefined, 0, 42, 'x', true, [], [1, 2], () => 1]) {
      expect(readBirthdayReplica(value)).toEqual(empty);
    }
    expect(readBirthdayReplica({ version: 1, entries: 'x' })).toEqual(empty);
    expect(
      readBirthdayReplica({ version: 1, entries: { 0: live('birthday-one', at(0)) } }),
    ).toEqual(empty);
    const exploding = Object.defineProperty({}, 'entries', {
      get() {
        throw new Error('boom');
      },
    });
    expect(readBirthdayReplica(exploding)).toEqual(empty);
  });

  it('drops and counts every unreadable entry', () => {
    const throwing = Object.defineProperty({ schemaVersion: 1 }, 'id', {
      get() {
        throw new Error('boom');
      },
    });
    const replica = readBirthdayReplica({
      version: 1,
      entries: [
        null,
        1,
        'x',
        {},
        [],
        { nested: { deep: [live('birthday-two', at(0))] } },
        throwing,
        live('birthday-one', at(0)),
      ],
      settings: 'junk',
    });
    expect(replica).toEqual({
      version: 1,
      entries: [live('birthday-one', at(0))],
      settings: null,
      droppedCount: 7,
    });
  });

  it('keeps the readable parts when a getter throws', () => {
    const one = live('birthday-one', at(0));
    const two = live('birthday-two', at(0));
    const throwingSettings = Object.defineProperty(
      { version: 1, entries: [one, two] },
      'settings',
      {
        enumerable: true,
        get() {
          throw new Error('boom');
        },
      },
    );
    expect(readBirthdayReplica(throwingSettings)).toEqual({
      version: 1,
      entries: [one, two],
      settings: null,
      droppedCount: 0,
    });
    const entries: unknown[] = [one, null, two];
    Object.defineProperty(entries, 1, {
      get() {
        throw new Error('boom');
      },
    });
    expect(readBirthdayReplica({ version: 1, entries })).toEqual({
      version: 1,
      entries: [one, two],
      settings: null,
      droppedCount: 1,
    });
  });

  it('keeps the winner of duplicate ids and counts the loser', () => {
    const replica = readBirthdayReplica({
      version: 1,
      entries: [
        live('birthday-one', at(2)),
        tomb('birthday-one', at(1)),
        live('birthday-one', at(0)),
      ],
    });
    expect(replica.entries).toEqual([live('birthday-one', at(2))]);
    expect(replica.droppedCount).toBe(2);
  });

  it('keeps the first 1000 live records by id and every tombstone', () => {
    const records = Array.from({ length: 1001 }, (_, index) =>
      live(`birthday-${String(1000 - index).padStart(4, '0')}`, at(0)),
    );
    const tombstones = [tomb('birthday-9999', at(0)), tomb('birthday-0000a', at(0))];
    const replica = readBirthdayReplica({ version: 1, entries: [...records, ...tombstones] });
    expect(replica.droppedCount).toBe(1);
    expect(replica.entries.filter((entry) => !entry.deleted)).toHaveLength(1000);
    expect(replica.entries.some((entry) => entry.id === 'birthday-1000')).toBe(false);
    expect(replica.entries.some((entry) => entry.id === 'birthday-0000')).toBe(true);
    expect(replica.entries.filter((entry) => entry.deleted)).toHaveLength(2);
  });

  it('ignores a block of another version and reads valid settings', () => {
    expect(readBirthdayReplica({ version: 2, entries: [live('birthday-one', at(0))] })).toEqual({
      version: 1,
      entries: [],
      settings: null,
      droppedCount: 1,
    });
    const settings = setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, new Date(at(5)));
    expect(readBirthdayReplica({ version: 1, entries: [], settings }).settings).toEqual(settings);
  });
});

describe('birthday settings', () => {
  const now = new Date('2026-11-14T09:30:00.000Z');

  it('defaults to switched off with the 09:00, 1-day, 7-day and 5-minute rules', () => {
    expect(DEFAULT_BIRTHDAY_SETTINGS).toEqual({
      version: 1,
      feature: { enabled: false, updatedAt: BIRTHDAY_EPOCH_STAMP },
      reminders: {
        dailyTime: '09:00',
        dayBefore: true,
        weekBefore: true,
        wishLeadMinutes: 5,
        updatedAt: BIRTHDAY_EPOCH_STAMP,
      },
    });
    expect(BIRTHDAY_EPOCH_STAMP).toBe('1970-01-01T00:00:00.000Z');
  });

  it('reads each register on its own and drops unknown keys', () => {
    const valid: BirthdaySettings = {
      version: 1,
      feature: { enabled: true, updatedAt: at(1) },
      reminders: {
        dailyTime: '23:30',
        dayBefore: false,
        weekBefore: true,
        wishLeadMinutes: 60,
        updatedAt: at(2),
      },
    };
    expect(
      readBirthdaySettings({ ...valid, extra: 1, feature: { ...valid.feature, extra: 2 } }),
    ).toEqual(valid);
    expect(
      readBirthdaySettings({ ...valid, feature: { enabled: 'yes', updatedAt: at(1) } }),
    ).toEqual({
      ...valid,
      feature: DEFAULT_BIRTHDAY_SETTINGS.feature,
    });
    for (const reminders of [
      { ...valid.reminders, dailyTime: '24:00' },
      { ...valid.reminders, wishLeadMinutes: 0 },
      { ...valid.reminders, wishLeadMinutes: 61 },
      { ...valid.reminders, wishLeadMinutes: 1.5 },
      { ...valid.reminders, dayBefore: 1 },
      { ...valid.reminders, updatedAt: 'today' },
      null,
    ]) {
      expect(readBirthdaySettings({ ...valid, reminders })).toEqual({
        ...valid,
        reminders: DEFAULT_BIRTHDAY_SETTINGS.reminders,
      });
    }
    expect(
      readBirthdaySettings({ ...valid, reminders: { ...valid.reminders, wishLeadMinutes: 1 } })
        ?.reminders.wishLeadMinutes,
    ).toBe(1);
    expect(readBirthdaySettings(null)).toBeNull();
    expect(readBirthdaySettings({ ...valid, version: 2 })).toBeNull();
    expect(readBirthdaySettings({ version: 1 })).toEqual(DEFAULT_BIRTHDAY_SETTINGS);
  });

  it('reads each settings field once and falls back when a register cannot be read', () => {
    let reads = 0;
    const feature = Object.defineProperty({ enabled: true }, 'updatedAt', {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? at(1) : 'later';
      },
    });
    expect(readBirthdaySettings({ version: 1, feature, reminders: null })?.feature).toEqual({
      enabled: true,
      updatedAt: at(1),
    });
    const throwing = () => {
      throw new Error('boom');
    };
    const brokenFeature = Object.defineProperty(
      { version: 1, reminders: { ...DEFAULT_BIRTHDAY_SETTINGS.reminders, dailyTime: '08:00' } },
      'feature',
      { enumerable: true, get: throwing },
    );
    expect(readBirthdaySettings(brokenFeature)).toEqual({
      version: 1,
      feature: DEFAULT_BIRTHDAY_SETTINGS.feature,
      reminders: { ...DEFAULT_BIRTHDAY_SETTINGS.reminders, dailyTime: '08:00' },
    });
    expect(
      readBirthdaySettings(Object.defineProperty({}, 'version', { get: throwing })),
    ).toBeNull();
    expect(readBirthdaySettings(Object.create({ version: 1 }))).toBeNull();
  });

  it('keeps a register with the largest stamp writable', () => {
    const locked = readBirthdaySettings({
      version: 1,
      feature: { enabled: true, updatedAt: MAX_STAMP },
      reminders: { ...DEFAULT_BIRTHDAY_SETTINGS.reminders, updatedAt: MAX_STAMP },
    });
    if (locked === null) throw new Error('settings were not read');
    expect(setBirthdayFeature(locked, false, now).feature).toEqual({
      enabled: false,
      updatedAt: MAX_STAMP,
    });
    expect(setBirthdayReminders(locked, { dailyTime: '08:00' }, now).reminders).toEqual({
      ...DEFAULT_BIRTHDAY_SETTINGS.reminders,
      dailyTime: '08:00',
      updatedAt: MAX_STAMP,
    });
  });

  it('stamps each register after its previous stamp and leaves the other alone', () => {
    const on = setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, now);
    expect(on.feature).toEqual({ enabled: true, updatedAt: now.toISOString() });
    expect(on.reminders).toEqual(DEFAULT_BIRTHDAY_SETTINGS.reminders);
    const future = { ...on, feature: { enabled: true, updatedAt: '2030-01-01T00:00:00.000Z' } };
    expect(setBirthdayFeature(future, false, now).feature.updatedAt).toBe(
      '2030-01-01T00:00:00.001Z',
    );

    const changed = setBirthdayReminders(on, { dailyTime: '23:30', wishLeadMinutes: 10 }, now);
    expect(changed.reminders).toEqual({
      dailyTime: '23:30',
      dayBefore: true,
      weekBefore: true,
      wishLeadMinutes: 10,
      updatedAt: now.toISOString(),
    });
    expect(changed.feature).toEqual(on.feature);
    expect(() => setBirthdayReminders(on, { wishLeadMinutes: 61 }, now)).toThrow('提醒设置无效。');
    expect(() => setBirthdayReminders(on, { dailyTime: '9:00' }, now)).toThrow('提醒设置无效。');
  });

  it('merges the two registers independently', () => {
    const phone = setBirthdayFeature(DEFAULT_BIRTHDAY_SETTINGS, true, new Date(at(2)));
    const desktop = setBirthdayReminders(
      DEFAULT_BIRTHDAY_SETTINGS,
      { dailyTime: '08:00' },
      new Date(at(3)),
    );
    const result = mergeBirthdaySettings(phone, desktop);
    expect(result.feature).toEqual(phone.feature);
    expect(result.reminders).toEqual(desktop.reminders);
    expect(mergeBirthdaySettings(desktop, phone)).toEqual(result);
    expect(mergeBirthdaySettings(result, result)).toEqual(result);
  });

  it('breaks an equal stamp with the larger canonical JSON on both sides', () => {
    const a = { ...DEFAULT_BIRTHDAY_SETTINGS, feature: { enabled: true, updatedAt: at(1) } };
    const b = { ...DEFAULT_BIRTHDAY_SETTINGS, feature: { enabled: false, updatedAt: at(1) } };
    // {"enabled":true,...} sorts after {"enabled":false,...}.
    expect(mergeBirthdaySettings(a, b).feature.enabled).toBe(true);
    expect(mergeBirthdaySettings(b, a).feature.enabled).toBe(true);
  });
});
