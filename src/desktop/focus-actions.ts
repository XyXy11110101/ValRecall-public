import { localDateKey } from '../models/daily-task';
import { putDownWork, resolveWorkingRow } from '../models/working-card';
import { loadWorkingCard, saveWorkingCard } from '../shared/working-card-store';
import type { ValRecallRepository } from '../database';
export function registerFocusActions(repo: ValRecallRepository, notify: () => void) {
  let pending = false;
  window.addEventListener('valrecall-focus-command', (event) => {
    queueMicrotask(async () => {
      if (event.defaultPrevented || pending) return;
      const detail = (event as CustomEvent<{ key: string; command: string }>).detail;
      if (!detail || !['finish', 'release'].includes(detail.command)) return;
      pending = true;
      try {
        const now = new Date(),
          today = localDateKey(now);
        const current = await loadWorkingCard();
        const row = resolveWorkingRow(current, await repo.getHomeTaskOverview(today));
        if (!row || row.task.id + ':' + row.localDate !== detail.key) return;
        if (detail.command === 'finish')
          await repo.changeTaskCompletionAtomic(row.task.id, row.localDate, true, now);
        const latest = await loadWorkingCard();
        if (
          latest.current?.taskId === current.current?.taskId &&
          latest.current?.startedOn === current.current?.startedOn
        ) {
          await saveWorkingCard(putDownWork(latest, today));
          window.valRecallDesktop?.focus(null);
        }
        notify();
      } catch {
        window.alert('专注任务没有更新，请回到首页重试。');
      } finally {
        pending = false;
      }
    });
  });
}
