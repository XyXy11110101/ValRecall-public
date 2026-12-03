import { IDBFactory } from 'fake-indexeddb';
import { expect, it } from 'vitest';
import { MobileRepository } from '../database/mobile-repository';
import { ValRecallRepository } from '../database/repository';
import { SyncRepository } from '../database/sync-repository';
import { groupMobileTasks } from '../mobile/task-presentation';
import { SyncClient } from '../mobile/sync-client';
import { compareTaskOrder } from '../models/task-organization';
import { DesktopSyncService } from './service';
import type { SyncRequest } from './contracts';

const day = '2026-11-29';
async function fixture() {
  const clock = () => new Date(day + 'T10:00:00Z');
  const desktop = new ValRecallRepository({ indexedDBFactory: new IDBFactory(), clock });
  const phone = new MobileRepository({ indexedDBFactory: new IDBFactory(), clock });
  const sync = new SyncRepository(desktop, { clock, legacyLoader: async () => undefined });
  const epoch = await sync.getEpoch();
  const service = new DesktopSyncService(
    sync,
    () => +clock(),
    () => 'UTC',
  );
  let supported = true;
  const requests: SyncRequest[] = [];
  const client = new SyncClient(phone, {
    clock: () => +clock(),
    pairStatus: async () => ({ paired: true, deviceId: 'qa', epoch }),
    request: async (req) => {
      requests.push(req);
      const result = await service.handle('qa', req);
      if (!supported && result.type === 'capabilities') delete result.taskOrganization;
      return result;
    },
  });
  for (const id of ['a', 'b', 'c'])
    await desktop.createTask({ id, title: id, kind: 'routine', recurrence: 'daily' });
  await client.sync();
  const order = async (date = day) =>
    groupMobileTasks(await phone.load(), date).open.map((x) => x.task.id);
  return {
    phone,
    desktop,
    sync,
    epoch,
    client,
    requests,
    order,
    support: (yes: boolean) => {
      supported = yes;
    },
  };
}
it('replays relative moves on the authoritative list and keeps the completion reward exactly once', async () => {
  const { phone, desktop, sync, epoch, client, order } = await fixture();
  await phone.organizeTask({ action: 'move', taskId: 'c', anchorId: 'a', side: 'before' });
  expect(await order()).toEqual(['c', 'a', 'b']);
  const op = (await phone.load()).outbox[0]!.operation;
  await phone.enqueueCompletion('b');
  await desktop.updateTask('b', { priority: 'high' });
  const before = (await sync.getSnapshot('UTC')).wallet.balance;
  const result = await client.sync();
  expect(result.state.snapshot!.wallet.balance).toBe(before + 5);
  expect(result.state.outbox).toHaveLength(0);
  expect(await order('2026-11-30')).toEqual(['b', 'c', 'a']);
  await desktop.organizeTask({ action: 'move', taskId: 'a', anchorId: 'b', side: 'before' });
  expect((await sync.applyOperations(epoch, 'qa', [op]))[0]!.reward).toBe(0);
  await client.sync();
  expect(await order('2026-11-30')).toEqual(['a', 'b', 'c']);
  await phone.enqueueTaskAction('undo-task', 'b', day);
  await client.sync();
  expect((await phone.load()).snapshot!.wallet.balance).toBe(before);
});
it('restores ranks from backup, appends new rows and can restore automatic order', async () => {
  const { desktop, phone, client, order } = await fixture();
  await desktop.organizeTask({ action: 'move', taskId: 'c', anchorId: 'a', side: 'before' });
  await desktop.createTask({
    id: 'd',
    title: 'd',
    kind: 'routine',
    recurrence: 'daily',
    priority: 'high',
  });
  const backup = await desktop.exportData();
  const restored = new ValRecallRepository({ indexedDBFactory: new IDBFactory() });
  await restored.importData(backup, 'replace');
  expect((await restored.listTasks()).sort(compareTaskOrder).map((t) => t.id)).toEqual([
    'c',
    'a',
    'b',
    'd',
  ]);
  await client.sync();
  await phone.organizeTask({ action: 'priority', taskId: 'b', priority: 'high' });
  expect(await order()).toEqual(['c', 'a', 'b', 'd']);
  await phone.organizeTask({ action: 'automatic', taskId: 'a' });
  await client.sync();
  expect(await order()).toEqual(['b', 'd', 'a', 'c']);
  expect((await desktop.listTasks()).every((t) => t.manualRank === undefined)).toBe(true);
});
it('keeps offline moves for an updated desktop while older peers still confirm other tasks', async () => {
  const { desktop, phone, client, order, support, requests } = await fixture();
  support(false);
  await phone.organizeTask({ action: 'move', taskId: 'c', anchorId: 'a', side: 'before' });
  await phone.enqueueCompletion('b');
  await client.sync();
  expect((await phone.load()).outbox.map((row) => row.operation.kind)).toEqual(['organize-task']);
  expect(await order()).toEqual(['c', 'a']);
  requests.length = 0;
  await client.checkForChanges();
  expect(requests.map((r) => r.type)).not.toContain('pull');
  support(true);
  await client.checkForChanges();
  expect((await phone.load()).outbox).toHaveLength(0);
  expect((await desktop.listTasks()).sort(compareTaskOrder).map((t) => t.id)).toEqual([
    'c',
    'a',
    'b',
  ]);
});
it('rejects a move if its anchor was deleted while the phone was offline', async () => {
  const { desktop, phone, client } = await fixture();
  await phone.organizeTask({ action: 'move', taskId: 'c', anchorId: 'a', side: 'before' });
  await desktop.deleteTask('a');
  await client.sync();
  expect((await phone.load()).outbox[0]?.status).toBe('conflict');
  expect((await desktop.listTasks()).map((t) => t.id).sort()).toEqual(['b', 'c']);
});
