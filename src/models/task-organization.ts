import type { DailyTask, TaskPriority } from './daily-task';

export type TaskAdjustment =
  | { action: 'priority'; taskId: string; priority: TaskPriority }
  | { action: 'move'; taskId: string; anchorId: string; side: 'before' | 'after' }
  | { action: 'automatic'; taskId: string };

const priorityWeight = { high: 0, normal: 1, low: 2 };

export function datedOrderGroups(rows: { date: string; task: DailyTask }[]) {
  const dates = new Map<string, DailyTask[]>();
  for (const { date, task } of rows) {
    const group = dates.get(date) ?? [];
    group.push(task);
    dates.set(date, group);
  }
  return [...dates]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, tasks]) => ({ label, tasks: tasks.sort(compareTaskOrder) }));
}

export function compareTaskOrder(a: DailyTask, b: DailyTask): number {
  return (
    (a.manualRank ?? Infinity) - (b.manualRank ?? Infinity) ||
    priorityWeight[a.priority] - priorityWeight[b.priority] ||
    (a.scheduledTime ?? '99:99').localeCompare(b.scheduledTime ?? '99:99') ||
    a.title.localeCompare(b.title, 'zh-CN') ||
    a.id.localeCompare(b.id, 'en')
  );
}

/** Only return changed rows. Replay a move against the current live tasks, never a stale list. */
export function adjustedTasks(tasks: DailyTask[], change: TaskAdjustment): DailyTask[] {
  if (change.action === 'automatic') {
    return tasks
      .filter((t) => t.manualRank !== undefined)
      .map((t) => {
        const copy = { ...t };
        delete copy.manualRank;
        return copy;
      });
  }
  const task = tasks.find((t) => t.id === change.taskId && !t.archived);
  if (!task) return [];
  if (change.action === 'priority')
    return task.priority === change.priority ? [] : [{ ...task, priority: change.priority }];
  const ordered = tasks.filter((t) => !t.archived && t.id !== task.id).sort(compareTaskOrder);
  const index = ordered.findIndex((t) => t.id === change.anchorId);
  if (index < 0) return [];
  ordered.splice(index + Number(change.side === 'after'), 0, task);
  return ordered.flatMap((t, manualRank) =>
    t.manualRank === manualRank ? [] : [{ ...t, manualRank }],
  );
}
