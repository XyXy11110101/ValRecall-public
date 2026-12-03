import { useEffect, useRef, useState } from 'react';

import type { BirthdayRepository } from '../database/birthdays';
import { LiveStatus, Notice } from '../shared/components';
import { useEditProtection } from '../shared/edit-protection';
import { useOperation } from '../shared/use-operation';

export type BirthdayRepairRepository = Pick<BirthdayRepository, 'list' | 'discardUnreadable'>;

/**
 * Unreadable birthday rows stop the full backup, so the data page offers to clear them, whether
 * the birthday switch is on or off. Nothing shows while every row reads, or when the read fails:
 * the export then says what went wrong.
 */
export function BirthdayRepairNotice({
  repository,
  revision,
  onRepaired,
}: {
  repository: BirthdayRepairRepository;
  /** Read again when this changes, such as after an import. */
  revision: number;
  /** After a clear; the 清除 button is gone by then, so the page moves focus. */
  onRepaired: () => void;
}) {
  const [invalidCount, setInvalidCount] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; seq: number } | null>(null);
  const sequence = useRef(0);
  const active = useRef(true);
  const operation = useOperation();
  useEditProtection({ dirty: false, busy: () => operation.pending.current });

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    void repository.list().then(
      (list) => {
        if (current) setInvalidCount(list.invalidCount);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [attempt, repository, revision]);

  async function discard() {
    if (operation.pending.current) return;
    if (!window.confirm(`清除这 ${invalidCount} 条读取失败的生日？`)) return;
    if (!operation.begin()) return;
    setError(null);
    try {
      await repository.discardUnreadable();
      if (!active.current) return;
      setInvalidCount(0);
      setStatus({ text: '已清除。', seq: ++sequence.current });
      setAttempt((value) => value + 1);
      onRepaired();
    } catch {
      if (active.current) setError('读取失败的生日没清除，请重试。');
    } finally {
      operation.finish();
    }
  }

  return (
    <>
      <LiveStatus text={status?.text ?? null} seq={status?.seq ?? 0} />
      {invalidCount > 0 && (
        <Notice tone="warning">
          有 {invalidCount} 条生日读取失败。{' '}
          <button
            className="button secondary small-button"
            disabled={operation.busy}
            onClick={() => void discard()}
          >
            清除
          </button>
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </>
  );
}
