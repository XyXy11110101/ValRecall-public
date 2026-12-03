// @vitest-environment node
import { IDBFactory } from 'fake-indexeddb';
import { createEmptyCard } from 'ts-fsrs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ValRecallRepository } from '../database';
import { itemToPersisted } from '../database/mappers';
import { SyncRepository } from '../database/sync-repository';
import { migrationIdentity } from '../database/desktop-migration';
import { newCompanion, PERSONAL_COMPANION_KEY, readCompanion } from '../companion/personal';
import { readSyncSnapshot } from '../sync/contracts';
import { ingestCapture } from './inbox';
import { prepareMigration } from './migration';

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => vi.unstubAllGlobals());
const now = new Date('2026-12-01T09:00:00Z');
const item = {
  id: 'reading-example',
  title: '阅读摘录',
  recallPrompt: '为什么？',
  referenceAnswer: '因为…',
  coreLesson: '因为…',
  itemType: 'Understand' as const,
  fsrsCard: createEmptyCard(now),
  readingSource: {
    schemaVersion: 1 as const,
    excerpt: '原文',
    bookTitle: '示例',
    location: '第二页',
  },
};
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
it('counts buffered captures before saving and after removing an acknowledged item', async () => {
  const buffer = new ValRecallRepository({ databaseName: 'count' });
  try {
    expect(await buffer.countItems()).toBe(0);
    const saved = await buffer.createTextItem(item);
    expect(await buffer.countItems()).toBe(1);
    await buffer.deleteItem(saved.id);
    expect(await buffer.countItems()).toBe(0);
  } finally {
    buffer.close();
  }
});
it('delivers reading and screenshot captures once, including after the desktop restarts', async () => {
  const src = new ValRecallRepository({ databaseName: 'buffer' });
  const dest = new ValRecallRepository({ databaseName: 'desktop' });
  const reading = await src.createTextItem(item);
  const video = await src.createItem(
    {
      ...item,
      id: 'video-example',
      platform: 'bilibili',
      sourceUrl: 'https://www.bilibili.com/video/BV1test',
      videoTitle: '测试视频',
      timestampSeconds: 34,
      timestampDisplay: '00:34',
    },
    new Blob([Uint8Array.from(atob(png), (s) => s.charCodeAt(0))], { type: 'image/png' }),
  );
  const messages = [
    { version: 1, type: 'capture', item: itemToPersisted(reading), screenshot: null },
    {
      version: 1,
      type: 'capture',
      item: itemToPersisted(video),
      screenshot: { mime: 'image/png', data: png },
    },
  ];
  for (const msg of messages) await ingestCapture(dest, msg);
  const first = await dest.exportData();
  dest.close();
  expect(first.wallet!.balance).toBeGreaterThan(0);
  for (const msg of messages) await ingestCapture(dest, msg);
  const after = await dest.exportData();
  expect(after.items).toEqual(first.items);
  expect(after.wallet).toEqual(first.wallet);
  expect(after.screenshots[0]?.dataBase64).toBe(png);
  await expect(
    ingestCapture(dest, { ...messages[0], item: { ...messages[0]!.item, title: '不同内容' } }),
  ).rejects.toMatchObject({ code: 'CONFLICT' });
  expect((await dest.exportData()).wallet).toEqual(first.wallet);
  src.close();
  dest.close();
});
it('validates a staged migration before activation and keeps the paired phone sequence', async () => {
  const source = new ValRecallRepository({ databaseName: 'source' });
  await source.createTextItem(item);
  const memory = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => memory.set(k, v),
  });
  vi.stubGlobal('location', { reload: vi.fn() });
  const sync = new SyncRepository(source);
  const before = await sync.getSnapshot('UTC');
  const data = await source.exportData();
  const identity = await migrationIdentity(source);
  const prepared = await prepareMigration({
    format: 'ValRecall desktop migration',
    version: 1,
    data,
    identity,
    settings: { 'valrecall.workingCard': { version: 1 }, arbitrary: 'ignored' },
  });
  expect(memory.size).toBe(0);
  prepared.activate();
  const name = memory.get('valrecall.desktop.library')!;
  expect(name).toMatch(/^valrecall-migration-/);
  const copy = new ValRecallRepository({ databaseName: name });
  const next = await new SyncRepository(copy).getSnapshot('UTC');
  expect(next.epoch).toEqual(before.epoch);
  expect(next.sequence).toBeGreaterThan(before.sequence);
  expect(next.contentRevision).not.toBe(before.contentRevision);
  expect((await copy.exportData()).items).toEqual(data.items);
  expect(memory.has(name + ':arbitrary')).toBe(false);
  await expect(prepareMigration({ ...data, items: [{}] })).rejects.toThrow();
  expect(memory.get('valrecall.desktop.library')).toBe(name);
  source.close();
  copy.close();
});
it('delivers an edited portrait on the next phone snapshot and propagates reset', async () => {
  const repo = new ValRecallRepository({ databaseName: 'profile' }),
    sync = new SyncRepository(repo);
  const original = await sync.getSnapshot('UTC');
  expect(original.personalCompanion).toBeUndefined();
  const profile = newCompanion();
  profile.images.idle = 'data:image/png;base64,' + png;
  profile.name = '松果';
  await repo.setMeta(PERSONAL_COMPANION_KEY, profile);
  const next = await sync.getSnapshot('UTC');
  expect(next.contentRevision).not.toEqual(original.contentRevision);
  expect(readSyncSnapshot(JSON.parse(JSON.stringify(next))).personalCompanion).toEqual(profile);
  const oversized = atob(png).slice(0, 16) + '\x00\x00\x10\x00' + atob(png).slice(20);
  expect(
    readCompanion({
      ...profile,
      images: { ...profile.images, idle: 'data:image/png;base64,' + btoa(oversized) },
    }),
  ).toBeNull();
  await repo.setMeta(PERSONAL_COMPANION_KEY, null);
  expect((await sync.getSnapshot('UTC')).personalCompanion).toBeUndefined();
  repo.close();
});
