import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseError } from '../database/errors';
import { DataView } from './DataView';
import { repository } from './services';

vi.mock('./services', () => ({
  repository: { exportData: vi.fn(), importData: vi.fn(), clearAllData: vi.fn() },
}));
vi.mock('../intake/LegacyNotesArchive', () => ({ LegacyNotesArchive: () => null }));
vi.mock('../edition/pending-capture-clear', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../edition/pending-capture-clear')>()),
  reloadDataPageAfterDelete: vi.fn(),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('DataView operations', () => {
  it.each([9, 8])(
    'only restores wallet after explicit replace opt-in for schema %s',
    async (schemaVersion) => {
      vi.mocked(repository.importData).mockResolvedValue({
        items: 0,
        notes: 0,
        categories: 0,
        reviews: 0,
        screenshots: 0,
        tasks: 0,
        taskCompletions: 0,
        intakeReceipts: 0,
        birthdays: 0,
      });
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const onChanged = vi.fn();
      const container = document.createElement('div');
      const root = createRoot(container);
      const parsed = { schemaVersion };
      async function upload() {
        const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
        Object.defineProperty(input, 'files', {
          configurable: true,
          value: [{ text: async () => JSON.stringify(parsed) }],
        });
        await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
      }
      try {
        act(() =>
          root.render(<DataView onChanged={onChanged} onBackToSettings={() => undefined} />),
        );
        await upload();
        expect(repository.importData).toHaveBeenLastCalledWith(parsed, 'merge');
        const select = container.querySelector('select')!;
        act(() => {
          select.value = 'replace';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await upload();
        expect(repository.importData).toHaveBeenLastCalledWith(parsed, 'replace', {
          restoreWallet: false,
        });
        act(() => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
        await upload();
        expect(repository.importData).toHaveBeenLastCalledWith(parsed, 'replace', {
          restoreWallet: schemaVersion === 9,
        });
        expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('零花钱也会替换'));
        expect(onChanged).toHaveBeenCalledTimes(3);
        expect(container.textContent).toContain(
          schemaVersion === 9 ? '零花钱已按备份恢复' : '这份备份不含零花钱',
        );
        confirm.mockReturnValueOnce(false);
        await upload();
        expect(onChanged).toHaveBeenCalledTimes(3);
      } finally {
        act(() => root.unmount());
        confirm.mockRestore();
        vi.clearAllMocks();
      }
    },
  );

  it('starts only one export and releases the lock after a failure', async () => {
    let reject!: (error: Error) => void;
    vi.mocked(repository.exportData).mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      act(() =>
        root.render(<DataView onChanged={() => undefined} onBackToSettings={() => undefined} />),
      );
      const button = [...container.querySelectorAll('button')].find(
        (node) => node.textContent === '导出全部数据',
      )!;
      act(() => {
        button.click();
        button.click();
      });
      expect(repository.exportData).toHaveBeenCalledTimes(1);
      expect(button.disabled).toBe(true);
      await act(async () => reject(new Error('export failed')));
      expect(button.disabled).toBe(false);
      expect(container.textContent).toContain('export failed');
    } finally {
      act(() => root.unmount());
      vi.clearAllMocks();
    }
  });

  describe('birthdays', () => {
    async function mount() {
      const container = document.createElement('div');
      document.body.append(container);
      const root = createRoot(container);
      await act(async () =>
        root.render(<DataView onChanged={() => undefined} onBackToSettings={() => undefined} />),
      );
      return {
        container,
        done() {
          act(() => root.unmount());
          container.remove();
          vi.restoreAllMocks();
          vi.clearAllMocks();
        },
      };
    }
    async function upload(container: HTMLElement, backup: unknown) {
      const input = container.querySelector<HTMLInputElement>('input[type=file]')!;
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [{ text: async () => JSON.stringify(backup) }],
      });
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    }
    const click = (container: HTMLElement, label: string) =>
      act(async () => {
        [...container.querySelectorAll('button')]
          .find((node) => node.textContent === label)
          ?.click();
      });

    it('says what happens to birthdays before a merge or a replace', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      const page = await mount();
      try {
        await upload(page.container, { schemaVersion: 12 });
        expect(confirm).toHaveBeenLastCalledWith(
          '合并导入这份备份？相同 ID 的条目会被更新，生日保留较新的一份。',
        );
        const select = page.container.querySelector('select')!;
        act(() => {
          select.value = 'replace';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await upload(page.container, { schemaVersion: 12 });
        expect(confirm).toHaveBeenLastCalledWith(
          '用这份备份替换全部学习和待办数据？备份含生日时，本机生日也会替换。请先在手机上完成同步。',
        );
        act(() => page.container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
        await upload(page.container, { schemaVersion: 12 });
        expect(confirm).toHaveBeenLastCalledWith(
          '用这份备份替换全部学习和待办数据？备份含生日时，本机生日也会替换。零花钱也会替换。请先在手机上完成同步。',
        );
        expect(repository.importData).not.toHaveBeenCalled();
      } finally {
        page.done();
      }
    });

    it('names birthdays when deleting everything, and the phone keeping its own', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
      const page = await mount();
      try {
        expect(page.container.querySelector('.danger-zone')?.textContent).toContain(
          '永久删除回忆题、待办、生日和复习记录。零花钱会保留。',
        );
        await click(page.container, '删除全部学习数据');
        expect(confirm).toHaveBeenCalledExactlyOnceWith(
          '删除本机全部学习数据和生日？零花钱会保留，手机上的生日会留着。没有备份将无法恢复。',
        );
        expect(repository.clearAllData).not.toHaveBeenCalled();
      } finally {
        page.done();
      }
    });

    it('shows why a backup with a damaged birthday could not be exported', async () => {
      vi.mocked(repository.exportData).mockRejectedValueOnce(
        new DatabaseError('INVALID_DATA', '生日数据有损坏，无法导出备份。'),
      );
      const page = await mount();
      try {
        await click(page.container, '导出全部数据');
        expect(page.container.querySelector('.notice.error')?.textContent).toBe(
          '生日数据有损坏，无法导出备份。',
        );
      } finally {
        page.done();
      }
    });

    it('offers to clear unreadable birthdays where the backup fails, switch on or off', async () => {
      let invalidCount = 2;
      const birthdayRepair = {
        list: vi.fn(async () => ({ birthdays: [], invalidCount })),
        discardUnreadable: vi.fn(async () => {
          invalidCount = 0;
          return 2;
        }),
      };
      vi.mocked(repository.exportData).mockRejectedValueOnce(
        new DatabaseError('INVALID_DATA', '生日数据有损坏，无法导出备份。'),
      );
      const onChanged = vi.fn();
      const container = document.createElement('div');
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(
            <DataView
              onChanged={onChanged}
              onBackToSettings={() => undefined}
              birthdayRepair={birthdayRepair}
            />,
          ),
        );
        await act(async () => undefined);
        expect(container.querySelector('.notice.warning')?.textContent).toBe(
          '有 2 条生日读取失败。 清除',
        );
        await click(container, '导出全部数据');
        expect(container.querySelector('.notice.error')?.textContent).toBe(
          '生日数据有损坏，无法导出备份。',
        );

        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        await click(container, '清除');
        expect(confirm).toHaveBeenCalledExactlyOnceWith('清除这 2 条读取失败的生日？');
        expect(birthdayRepair.discardUnreadable).not.toHaveBeenCalled();
        confirm.mockReturnValue(true);
        await click(container, '清除');
        await act(async () => undefined);
        expect(birthdayRepair.discardUnreadable).toHaveBeenCalledOnce();
        expect(container.querySelector('.notice.warning')).toBeNull();
        expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe('已清除。');
        expect(onChanged).toHaveBeenCalledOnce();
        // The 清除 button is gone, so focus goes back to the export it unblocked.
        expect(document.activeElement?.textContent).toBe('导出全部数据');
      } finally {
        act(() => root.unmount());
        container.remove();
        vi.restoreAllMocks();
        vi.clearAllMocks();
      }
    });

    it('says when unreadable birthdays could not be cleared, and nothing when all read', async () => {
      const failing = {
        list: vi.fn(async () => ({ birthdays: [], invalidCount: 1 })),
        discardUnreadable: vi.fn(async () => {
          throw new Error('db');
        }),
      };
      const container = document.createElement('div');
      document.body.append(container);
      let root = createRoot(container);
      const draw = (birthdayRepair: typeof failing) =>
        act(async () =>
          root.render(
            <DataView
              onChanged={() => undefined}
              onBackToSettings={() => undefined}
              birthdayRepair={birthdayRepair}
            />,
          ),
        );
      try {
        vi.spyOn(window, 'confirm').mockReturnValue(true);
        await draw(failing);
        await act(async () => undefined);
        await click(container, '清除');
        expect(container.querySelector('.notice.error')?.textContent).toBe(
          '读取失败的生日没清除，请重试。',
        );
        expect(container.querySelector('.notice.warning')).not.toBeNull();

        act(() => root.unmount());
        root = createRoot(container);
        await draw({ ...failing, list: vi.fn(async () => ({ birthdays: [], invalidCount: 0 })) });
        await act(async () => undefined);
        expect(container.textContent).not.toContain('读取失败');
        expect(container.querySelector('.notice')).toBeNull();
      } finally {
        act(() => root.unmount());
        container.remove();
        vi.restoreAllMocks();
        vi.clearAllMocks();
      }
    });

    it.each([
      ['生日记录需要版本 12 备份。', 'INVALID_DATA'],
      ['有 1 个生日超出 1000 个的上限，备份没有导入。', 'CONFLICT'],
      ['备份里的第 2 个生日无效。', 'INVALID_DATA'],
    ] as const)('shows the import refusal %s', async (message, code) => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      vi.mocked(repository.importData).mockRejectedValueOnce(new DatabaseError(code, message));
      const page = await mount();
      try {
        await upload(page.container, { schemaVersion: 12 });
        expect(page.container.querySelector('.notice.error')?.textContent).toBe(message);
      } finally {
        page.done();
      }
    });
  });

  describe('工作中 card notes', () => {
    function stubStorage(remove = vi.fn(async () => undefined)) {
      vi.stubGlobal('chrome', { storage: { local: { get: vi.fn(), set: vi.fn(), remove } } });
      return remove;
    }
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    async function mount() {
      const container = document.createElement('div');
      document.body.append(container);
      const root = createRoot(container);
      await act(async () =>
        root.render(<DataView onChanged={() => undefined} onBackToSettings={() => undefined} />),
      );
      return { container, root };
    }
    const clearAll = (container: HTMLElement) =>
      act(async () => {
        [...container.querySelectorAll('button')]
          .find((node) => node.textContent === '删除全部学习数据')
          ?.click();
      });

    it('clears them with clear-all', async () => {
      const remove = stubStorage();
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      vi.mocked(repository.clearAllData).mockResolvedValue(undefined);
      const { container, root } = await mount();
      await clearAll(container);
      expect(repository.clearAllData).toHaveBeenCalledOnce();
      expect(remove).toHaveBeenCalledExactlyOnceWith('valrecall.workingCard');
      expect(container.textContent).toContain(
        '回忆题、截图、草稿、分类、待办、笔记和生日已删除。有些记录还留在这个浏览器里。',
      );
      act(() => root.unmount());
      container.remove();
      vi.clearAllMocks();
    });

    it('warns when they could not be cleared', async () => {
      stubStorage(vi.fn().mockRejectedValue(new Error('denied')));
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      vi.mocked(repository.clearAllData).mockResolvedValue(undefined);
      const { container, root } = await mount();
      await clearAll(container);
      expect(container.textContent).toContain('工作中卡片的内容没清除，请再试一次。');
      act(() => root.unmount());
      container.remove();
      vi.clearAllMocks();
    });
  });
});
