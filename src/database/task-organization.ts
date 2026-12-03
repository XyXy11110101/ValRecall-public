import { adjustedTasks, type TaskAdjustment } from '../models/task-organization';
import { readSyncTask } from '../sync/contracts';
import { requestResult } from './idb';
import { STORE_NAMES } from './migrations';
import { bumpContentRevision } from './sync-revision';

export async function writeTaskAdjustment(
  tx: IDBTransaction,
  change: TaskAdjustment,
  at: string,
): Promise<boolean> {
  const store = tx.objectStore(STORE_NAMES.dailyTasks);
  // Moving a task or clearing ranks needs the whole order. Priority touches only one key.
  const rows = change.action === 'priority' ? store.getAll(change.taskId) : store.getAll();
  const tasks = (await requestResult<unknown[]>(rows)).map(readSyncTask);
  const live = (id: string) => tasks.some((task) => task.id === id && !task.archived);
  if (change.action !== 'automatic' && !live(change.taskId)) return false;
  if (change.action === 'move' && !live(change.anchorId)) return false;
  const changed = adjustedTasks(tasks, change);
  for (const task of changed)
    store.put(change.action === 'priority' ? { ...task, updatedAt: at } : task);
  if (changed.length) bumpContentRevision(tx);
  return true;
}
