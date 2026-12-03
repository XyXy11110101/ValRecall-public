import { useRef, useState, type PointerEvent } from 'react';
import { isTaskPriority, type DailyTask } from '../models/daily-task';
import type { TaskAdjustment } from '../models/task-organization';
import './task-organizer.css';

export interface OrderGroup {
  label: string;
  tasks: DailyTask[];
}

export function TaskOrganizer({
  groups,
  save,
}: {
  groups: OrderGroup[];
  save: (change: TaskAdjustment) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const drag = useRef<{ id: string; group: string; pointer: number } | null>(null);
  const saving = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [target, setTarget] = useState('');
  const firstTask = groups.find((group) => group.tasks.length > 0)?.tasks[0];

  async function apply(change: TaskAdjustment) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await save(change);
      setNotice('已保存。');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '没有保存，请重试。');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  function dropTarget(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    const row = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('[data-order-task]');
    if (
      row?.dataset.orderGroup !== active.group ||
      !row?.dataset.orderTask ||
      row.dataset.orderTask === active.id
    )
      return;
    const box = row.getBoundingClientRect();
    return {
      action: 'move',
      taskId: active.id,
      anchorId: row.dataset.orderTask,
      side: event.clientY < box.top + box.height / 2 ? 'before' : 'after',
    } as const;
  }
  function endDrag() {
    drag.current = null;
    setTarget('');
  }
  return (
    <>
      <button
        type="button"
        className="task-organize-open"
        disabled={!firstTask}
        onClick={() => {
          setNotice('');
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        整理待办
      </button>
      <dialog
        className="task-organizer"
        ref={dialog}
        aria-label="整理待办"
        onClose={() => {
          endDrag();
          setOpen(false);
        }}
      >
        <header>
          <h2>整理待办</h2>
          <button type="button" onClick={() => dialog.current?.close()}>
            完成
          </button>
        </header>
        <div className="organize-scroll">
          {open &&
            groups
              .filter((g) => g.tasks.length)
              .map((g) => (
                <section key={g.label}>
                  <h3>{g.label}</h3>
                  {g.tasks.map((task, index) => {
                    const move = (anchor: DailyTask | undefined, side: 'before' | 'after') =>
                      anchor &&
                      void apply({ action: 'move', taskId: task.id, anchorId: anchor.id, side });
                    return (
                      <div
                        className="organize-row"
                        data-order-task={task.id}
                        data-order-group={g.label}
                        data-drop={target === task.id || undefined}
                        key={task.id}
                      >
                        <button
                          type="button"
                          className="drag-task"
                          aria-label={'拖动' + task.title}
                          disabled={busy || g.tasks.length < 2}
                          onPointerDown={(e) => {
                            if (!e.isPrimary || e.button !== 0) return;
                            drag.current = { id: task.id, group: g.label, pointer: e.pointerId };
                            e.currentTarget.setPointerCapture(e.pointerId);
                          }}
                          onPointerMove={(e) => {
                            if (!drag.current) return;
                            const list = e.currentTarget.closest('.organize-scroll');
                            const box = list?.getBoundingClientRect();
                            if (list && box) {
                              if (e.clientY < box.top + 32) list.scrollTop -= 16;
                              else if (e.clientY > box.bottom - 32) list.scrollTop += 16;
                            }
                            setTarget(dropTarget(e)?.anchorId ?? '');
                          }}
                          onPointerUp={(e) => {
                            const change = dropTarget(e);
                            endDrag();
                            if (change) void apply(change);
                          }}
                          onLostPointerCapture={endDrag}
                          onPointerCancel={endDrag}
                        >
                          ⠿
                        </button>
                        <span>{task.title}</span>
                        <select
                          aria-label={task.title + '的优先级'}
                          value={task.priority}
                          disabled={busy}
                          onChange={(e) => {
                            const priority = e.target.value;
                            if (isTaskPriority(priority))
                              void apply({ action: 'priority', taskId: task.id, priority });
                          }}
                        >
                          <option value="high">高</option>
                          <option value="normal">普通</option>
                          <option value="low">低</option>
                        </select>
                        <div className="organize-moves">
                          <button
                            type="button"
                            disabled={busy || index === 0}
                            onClick={() => move(g.tasks[0], 'before')}
                          >
                            移到顶部
                          </button>
                          <button
                            type="button"
                            disabled={busy || index === 0}
                            onClick={() => move(g.tasks[index - 1], 'before')}
                          >
                            上移
                          </button>
                          <button
                            type="button"
                            disabled={busy || index === g.tasks.length - 1}
                            onClick={() => move(g.tasks[index + 1], 'after')}
                          >
                            下移
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </section>
              ))}
        </div>
        <footer>
          <span role="status">{notice}</span>
          <button
            type="button"
            disabled={busy || !firstTask}
            onClick={() => {
              if (firstTask && window.confirm('两端的所有待办都恢复按优先级和时间排序？'))
                void apply({ action: 'automatic', taskId: firstTask.id });
            }}
          >
            恢复自动排序
          </button>
        </footer>
      </dialog>
    </>
  );
}
