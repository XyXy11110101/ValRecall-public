import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ValRecallRepository } from '../database';
import { BirthdayRepository, type BirthdayList } from '../database/birthdays';
import { DatabaseError } from '../database/errors';
import type { BirthdayInput, BirthdayRecord } from '../models/birthday';
import { DISCARD_AND_LEAVE_QUESTION } from '../shared/edit-protection';
import { BirthdaysView, type BirthdaysRepository } from './BirthdaysView';
import type { TaskFormDraft } from './TaskForm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Saturday 14 November 2026, 10:00 local time, in any zone. */
const NOW = new Date(2026, 10, 14, 10, 0);
const clock = () => new Date(NOW);
const opened: ValRecallRepository[] = [];

function store() {
  let serial = 0;
  const database = new ValRecallRepository({
    indexedDBFactory: new IDBFactory(),
    databaseName: 'birthdays-view',
    clock,
  });
  opened.push(database);
  return new BirthdayRepository(database, { clock, idGenerator: () => `birthday-${++serial}` });
}

function input(changes: Partial<BirthdayInput> = {}): BirthdayInput {
  return {
    name: '妈妈',
    month: 11,
    day: 21,
    birthYear: 1970,
    wish: '生日快乐',
    note: '爱吃蛋糕',
    wishReminder: true,
    ...changes,
  };
}

function record(id: string, changes: Partial<BirthdayRecord> = {}): BirthdayRecord {
  return {
    id,
    schemaVersion: 1,
    deleted: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...input(),
    ...changes,
  };
}

describe('BirthdaysView', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    opened.splice(0).forEach((database) => database.close());
    vi.restoreAllMocks();
  });

  async function waitFor(check: () => void) {
    for (let attempt = 0; ; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
      try {
        check();
        return;
      } catch (error) {
        if (attempt >= 200) throw error;
      }
    }
  }

  async function render(
    repository: BirthdaysRepository,
    props: Partial<Parameters<typeof BirthdaysView>[0]> = {},
  ) {
    const handlers = {
      onChanged: vi.fn(),
      onCreateTask: vi.fn<(draft: TaskFormDraft) => void>(),
      onFocusRequestConsumed: vi.fn(),
    };
    const draw = (extra: Partial<Parameters<typeof BirthdaysView>[0]> = {}) =>
      root.render(
        <BirthdaysView
          revision={0}
          repository={repository}
          clock={clock}
          {...handlers}
          {...props}
          {...extra}
        />,
      );
    await act(async () => draw());
    return {
      ...handlers,
      redraw: (extra: Partial<Parameters<typeof BirthdaysView>[0]>) => act(async () => draw(extra)),
    };
  }

  const button = (label: string, scope: ParentNode = container) =>
    [...scope.querySelectorAll('button')].find((node) => node.textContent === label);
  const row = (name: string) =>
    [...container.querySelectorAll<HTMLElement>('.birthday-row')].find(
      (node) => node.querySelector('h3')?.textContent === name,
    );
  const field = (label: string) =>
    [...container.querySelectorAll('label')]
      .find((node) => node.querySelector('span')?.textContent === label)
      ?.querySelector<HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement>(
        'input, select, textarea',
      ) ?? null;
  const status = () => container.querySelector('[role="status"][aria-live="polite"]')?.textContent;

  function setValue(
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    value: string,
  ) {
    const prototype =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    act(() => {
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
      element.dispatchEvent(
        new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
      );
    });
  }

  function fill(
    values: Partial<
      Record<'名字' | '月' | '日' | '出生年份（可选）' | '祝福语（可选）' | '备注（可选）', string>
    >,
  ) {
    for (const [label, value] of Object.entries(values)) setValue(field(label)!, value ?? '');
  }

  function key(target: Element, init: KeyboardEventInit) {
    act(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));
    });
  }

  it('starts empty, and adds a birthday with everything the form holds', async () => {
    const birthdays = store();
    const view = await render(birthdays);
    await waitFor(() => expect(container.textContent).toContain('还没有生日。'));
    expect(container.querySelector('h2.dashboard-page-heading')?.textContent).toBe('生日');
    expect(container.querySelector('h2')?.getAttribute('tabindex')).toBe('-1');

    const add = button('添加生日')!;
    act(() => add.click());
    expect(document.activeElement).toBe(field('名字'));
    expect(container.querySelector('.birthday-form h3')?.textContent).toBe('添加生日');
    fill({
      名字: '妈妈',
      月: '11',
      日: '21',
      '出生年份（可选）': '1970',
      '祝福语（可选）': '妈妈生日快乐\n身体健康',
      '备注（可选）': '爱吃蛋糕',
    });
    const tick = [...container.querySelectorAll('label')].find((node) =>
      node.textContent?.startsWith('卡点提醒'),
    )!;
    expect(tick.textContent).toBe('卡点提醒前一晚 23:55');
    act(() => tick.querySelector('input')!.click());
    await act(async () => button('保存')!.click());

    await waitFor(() => expect(row('妈妈')).toBeDefined());
    const saved = row('妈妈')!;
    expect(saved.textContent).toContain('11月21日');
    expect(saved.textContent).toContain('还有 7 天');
    expect(saved.textContent).toContain('满 56 岁');
    expect(saved.textContent).toContain('卡点提醒 前一晚 23:55');
    expect(saved.querySelector('.birthday-note')?.textContent).toBe('爱吃蛋糕');
    expect(saved.querySelector('.birthday-wish')?.textContent).toBe('妈妈生日快乐\n身体健康');
    expect(container.querySelector('.birthday-form')).toBeNull();
    expect(document.activeElement).toBe(add);
    expect(status()).toBe('已保存。');
    expect(view.onChanged).toHaveBeenCalledOnce();
    expect((await birthdays.list()).birthdays).toEqual([
      expect.objectContaining({
        name: '妈妈',
        month: 11,
        day: 21,
        birthYear: 1970,
        wish: '妈妈生日快乐\n身体健康',
        note: '爱吃蛋糕',
        wishReminder: true,
      }),
    ]);
  });

  it('lists every birthday by how soon it comes, with the current wish time', async () => {
    const birthdays = store();
    await birthdays.create(input({ name: '小林', month: 1, day: 3, birthYear: null, note: null }));
    await birthdays.create(
      input({ name: 'Alex', month: 11, day: 14, wish: '', wishReminder: false }),
    );
    await birthdays.create(input({ name: '妈妈', month: 11, day: 15 }));
    await render(birthdays, { wishLeadMinutes: 10 });
    await waitFor(() => expect(container.querySelectorAll('.birthday-row')).toHaveLength(3));
    expect(
      [...container.querySelectorAll('.birthday-row h3')].map((heading) => heading.textContent),
    ).toEqual(['Alex', '妈妈', '小林']);
    expect(row('Alex')!.textContent).toContain('今天');
    expect(row('妈妈')!.textContent).toContain('明天');
    expect(row('妈妈')!.textContent).toContain('卡点提醒 前一晚 23:50');
    expect(row('小林')!.textContent).toContain('还有 50 天');
    expect(row('小林')!.textContent).not.toContain('岁');
    expect(row('小林')!.querySelector('.birthday-note')).toBeNull();
    expect(row('Alex')!.querySelector('.birthday-wish')).toBeNull();
    expect(button('复制祝福语', row('Alex')!)?.disabled).toBe(true);
  });

  it('shows the shared rules for anything that cannot be saved', async () => {
    const birthdays = store();
    const create = vi.spyOn(birthdays, 'create');
    await render(birthdays);
    await waitFor(() => expect(button('添加生日')?.disabled).toBe(false));
    act(() => button('添加生日')!.click());
    await act(async () => button('保存')!.click());
    expect(container.querySelector('.birthday-form-issues')?.textContent).toBe(
      '请填写名字。月份无效。',
    );
    fill({ 名字: '妈妈', 月: '2', 日: '30', '出生年份（可选）': '19x' });
    await act(async () => button('保存')!.click());
    expect(
      [...container.querySelectorAll('.birthday-form-issues li')].map((item) => item.textContent),
    ).toEqual(['2月没有30日。', '出生年份要在 1900 到 2100 之间。']);
    fill({ 日: '21', 月: '11', '出生年份（可选）': '2026' });
    await act(async () => button('保存')!.click());
    expect(container.querySelector('.birthday-form-issues')?.textContent).toBe(
      '出生日期不能晚于今天。',
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('saves on Enter, but not while composing or inside a text area, and Esc cancels', async () => {
    const birthdays = store();
    const create = vi.spyOn(birthdays, 'create');
    await render(birthdays);
    await waitFor(() => expect(button('添加生日')?.disabled).toBe(false));
    const add = button('添加生日')!;
    act(() => add.click());
    fill({ 名字: '小林', 月: '1', 日: '3' });
    key(field('名字')!, { key: 'Enter', isComposing: true });
    key(field('名字')!, { key: 'Enter', keyCode: 229 });
    key(field('祝福语（可选）')!, { key: 'Enter' });
    expect(create).not.toHaveBeenCalled();
    key(field('日')!, { key: 'Enter' });
    await waitFor(() => expect(row('小林')).toBeDefined());
    expect(create).toHaveBeenCalledOnce();

    act(() => add.click());
    key(field('名字')!, { key: 'Escape' });
    expect(container.querySelector('.birthday-form')).toBeNull();
    expect(document.activeElement).toBe(add);
  });

  it('asks before throwing away typed changes, and protects them on leaving', async () => {
    const birthdays = store();
    await render(birthdays);
    await waitFor(() => expect(button('添加生日')?.disabled).toBe(false));
    act(() => button('添加生日')!.click());
    fill({ 名字: 'Alex' });
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    key(field('名字')!, { key: 'Escape' });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(DISCARD_AND_LEAVE_QUESTION);
    expect(field('名字')?.value).toBe('Alex');
    confirm.mockReturnValue(true);
    act(() => button('取消')!.click());
    expect(container.querySelector('.birthday-form')).toBeNull();
    expect(document.activeElement).toBe(button('添加生日'));
  });

  it('edits a birthday and gives focus back to its 编辑 button', async () => {
    const birthdays = store();
    const created = await birthdays.create(input());
    const view = await render(birthdays);
    await waitFor(() => expect(row('妈妈')).toBeDefined());
    const edit = button('编辑', row('妈妈')!)!;
    expect(edit.getAttribute('aria-describedby')).toBe(`birthday-name-${created.id}`);
    act(() => edit.click());
    expect(container.querySelector('.birthday-form h3')?.textContent).toBe('编辑生日');
    expect(field('名字')?.value).toBe('妈妈');
    expect(field('月')?.value).toBe('11');
    expect(field('日')?.value).toBe('21');
    expect(field('出生年份（可选）')?.value).toBe('1970');
    expect(field('备注（可选）')?.value).toBe('爱吃蛋糕');
    fill({ '祝福语（可选）': '妈妈，生日快乐！' });
    await act(async () => button('保存')!.click());
    await waitFor(() =>
      expect(row('妈妈')?.querySelector('.birthday-wish')?.textContent).toBe('妈妈，生日快乐！'),
    );
    expect(document.activeElement).toBe(button('编辑', row('妈妈')!));
    expect(view.onChanged).toHaveBeenCalledOnce();
    expect((await birthdays.list()).birthdays[0]).toMatchObject({
      id: created.id,
      wish: '妈妈，生日快乐！',
      createdAt: created.createdAt,
    });
  });

  it('moves focus to 名字 each time another editor opens over an open form', async () => {
    const birthdays = store();
    await birthdays.create(input());
    await birthdays.create(input({ name: '小林', month: 1, day: 3 }));
    await render(birthdays);
    await waitFor(() => expect(row('小林')).toBeDefined());
    act(() => button('添加生日')!.click());
    expect(document.activeElement).toBe(field('名字'));

    act(() => button('编辑', row('妈妈')!)!.focus());
    act(() => button('编辑', row('妈妈')!)!.click());
    expect(container.querySelector('.birthday-form h3')?.textContent).toBe('编辑生日');
    expect(field('名字')?.value).toBe('妈妈');
    expect(document.activeElement).toBe(field('名字'));

    act(() => button('编辑', row('小林')!)!.click());
    expect(field('名字')?.value).toBe('小林');
    expect(document.activeElement).toBe(field('名字'));
    key(field('名字')!, { key: 'Escape' });
    expect(document.activeElement).toBe(button('编辑', row('小林')!));
  });

  it('deletes only after the person agrees, then puts focus on the heading', async () => {
    const birthdays = store();
    await birthdays.create(input());
    await birthdays.create(input({ name: '小林', month: 1, day: 3 }));
    const view = await render(birthdays);
    await waitFor(() => expect(row('妈妈')).toBeDefined());
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => button('删除', row('妈妈')!)!.click());
    expect(confirm).toHaveBeenCalledExactlyOnceWith('删除「妈妈」的生日？');
    expect((await birthdays.list()).birthdays).toHaveLength(2);

    confirm.mockReturnValue(true);
    await act(async () => button('删除', row('妈妈')!)!.click());
    await waitFor(() => expect(row('妈妈')).toBeUndefined());
    expect(row('小林')).toBeDefined();
    expect(document.activeElement).toBe(container.querySelector('h2'));
    expect(status()).toBe('已删除。');
    expect(view.onChanged).toHaveBeenCalledOnce();
    expect((await birthdays.getReplica()).entries).toContainEqual(
      expect.objectContaining({ deleted: true }),
    );
  });

  it('copies the wish and says so, and says when it could not', async () => {
    const birthdays = store();
    await birthdays.create(input({ wish: '生日快乐\n天天开心' }));
    const copyText = vi.fn(async (_text: string) => undefined);
    await render(birthdays, { copyText });
    await waitFor(() => expect(row('妈妈')).toBeDefined());
    await act(async () => button('复制祝福语', row('妈妈')!)!.click());
    expect(copyText).toHaveBeenCalledExactlyOnceWith('生日快乐\n天天开心');
    expect(status()).toBe('已复制。');
    copyText.mockRejectedValueOnce(new Error('denied'));
    await act(async () => button('复制祝福语', row('妈妈')!)!.click());
    expect(container.querySelector('.notice.error')?.textContent).toBe('祝福语没复制，请重试。');
  });

  it('fills a todo three days ahead for 加待办', async () => {
    const birthdays = store();
    await birthdays.create(input());
    const view = await render(birthdays);
    await waitFor(() => expect(row('妈妈')).toBeDefined());
    act(() => button('加待办', row('妈妈')!)!.click());
    expect(view.onCreateTask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        title: '给妈妈准备生日',
        kind: 'one_off',
        recurrence: 'specific_date',
        scheduledDate: '2026-11-18',
      }),
    );
  });

  it('opens at the birthday a wish reminder points to, once', async () => {
    const birthdays = store();
    await birthdays.create(input());
    const second = await birthdays.create(input({ name: '小林', month: 1, day: 3 }));
    const view = await render(birthdays, { focusRequest: { key: 1, birthdayId: second.id } });
    await waitFor(() => expect(document.activeElement).toBe(row('小林')));
    expect(view.onFocusRequestConsumed).toHaveBeenCalledOnce();

    act(() => (container.querySelector('h2') as HTMLElement).focus());
    await view.redraw({ revision: 1, focusRequest: { key: 1, birthdayId: second.id } });
    await waitFor(() => expect(row('小林')).toBeDefined());
    expect(document.activeElement).toBe(container.querySelector('h2'));
    expect(view.onFocusRequestConsumed).toHaveBeenCalledOnce();
    expect(container.querySelector('.notice')).toBeNull();
  });

  it('opens the list and says so when the reminder points to a birthday that is gone', async () => {
    const birthdays = store();
    await birthdays.create(input());
    const view = await render(birthdays, { focusRequest: { key: 1, birthdayId: 'birthday-gone' } });
    await waitFor(() => expect(view.onFocusRequestConsumed).toHaveBeenCalledOnce());
    expect(row('妈妈')).toBeDefined();
    expect(container.querySelector('.notice.warning')?.textContent).toBe('这个生日已变化。');
  });

  it('reports unreadable rows and clears them after asking', async () => {
    let invalidCount = 2;
    const repository: BirthdaysRepository = {
      list: vi.fn(async (): Promise<BirthdayList> => ({ birthdays: [], invalidCount })),
      discardUnreadable: vi.fn(async () => {
        invalidCount = 0;
        return 2;
      }),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    };
    const view = await render(repository);
    await waitFor(() => expect(container.textContent).toContain('有 2 条生日读取失败。'));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => button('清除')!.click());
    expect(confirm).toHaveBeenCalledExactlyOnceWith('清除这 2 条读取失败的生日？');
    expect(repository.discardUnreadable).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => button('清除')!.click());
    await waitFor(() => expect(container.textContent).not.toContain('读取失败'));
    expect(repository.discardUnreadable).toHaveBeenCalledOnce();
    expect(status()).toBe('已清除。');
    expect(view.onChanged).toHaveBeenCalledOnce();
    // The pressed button is gone with its notice, so focus goes to the heading.
    expect(document.activeElement).toBe(container.querySelector('h2'));
  });

  it('says when the list did not load and loads it again on 重试', async () => {
    const birthdays = store();
    await birthdays.create(input());
    vi.spyOn(birthdays, 'list').mockRejectedValueOnce(new Error('db'));
    await render(birthdays);
    await waitFor(() => expect(container.textContent).toContain('生日没加载出来。'));
    expect(container.textContent).not.toContain('还没有生日。');
    act(() => button('重试')!.focus());
    await act(async () => button('重试')!.click());
    await waitFor(() => expect(row('妈妈')).toBeDefined());
    expect(container.textContent).not.toContain('生日没加载出来。');
    expect(document.activeElement).toBe(container.querySelector('h2'));
  });

  it.each([
    [
      new DatabaseError('CONFLICT', '生日已有 500 个，不能再添加。'),
      '生日已有 500 个，不能再添加。',
    ],
    [new DatabaseError('NOT_FOUND', '这个生日已删除。'), '这个生日已删除。'],
    [new DatabaseError('TRANSACTION_FAILED', '生日没有保存，请重试。'), '生日没保存，请重试。'],
    [new Error('quota'), '生日没保存，请重试。'],
  ])('keeps the form and shows why a save failed: %s', async (error, message) => {
    const birthdays = store();
    vi.spyOn(birthdays, 'create').mockRejectedValueOnce(error);
    await render(birthdays);
    await waitFor(() => expect(button('添加生日')?.disabled).toBe(false));
    act(() => button('添加生日')!.click());
    fill({ 名字: '妈妈', 月: '11', 日: '21' });
    await act(async () => button('保存')!.click());
    await waitFor(() =>
      expect(container.querySelector('.birthday-form .notice.error')?.textContent).toBe(message),
    );
    expect(field('名字')?.value).toBe('妈妈');
  });

  it('says plainly that a birthday deleted elsewhere is gone when its edit is saved', async () => {
    const birthdays = store();
    const created = await birthdays.create(input());
    await render(birthdays);
    await waitFor(() => expect(row('妈妈')).toBeDefined());
    act(() => button('编辑', row('妈妈')!)!.click());
    fill({ '祝福语（可选）': '生日快乐！' });
    await birthdays.remove(created.id);
    await act(async () => button('保存')!.click());
    await waitFor(() =>
      expect(container.querySelector('.birthday-form .notice.error')?.textContent).toBe(
        '这个生日已删除。',
      ),
    );
  });

  it('outlines a row only for keyboard or scripted focus, and keeps a wide Home row short', () => {
    const css = readFileSync(resolve('src/dashboard/birthdays.css'), 'utf8');
    // Every row takes focus, so a click on its text must not draw the reminder outline.
    expect(css).not.toMatch(/\.birthday-row:focus\s*\{/);
    expect(css).toMatch(/\.birthday-row:focus-visible\s*\{\s*outline: 3px solid var\(--accent\);/);
    // A card that takes the whole Home row keeps each name near its countdown.
    expect(css).toMatch(
      /\.home-support-grid > \.home-birthdays-card:nth-child\(odd\):last-child \.home-birthday-list \{\s*max-width: 28rem;/,
    );
  });

  it('does not open the form once 500 birthdays exist', async () => {
    const full: BirthdayList = {
      birthdays: Array.from({ length: 500 }, (_, index) =>
        record(`birthday-${index}`, { name: `Alex ${index}` }),
      ),
      invalidCount: 0,
    };
    const repository: BirthdaysRepository = {
      list: vi.fn(async () => full),
      discardUnreadable: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    };
    await render(repository);
    await waitFor(() => expect(container.querySelectorAll('.birthday-row')).toHaveLength(500));
    act(() => button('添加生日')!.click());
    expect(container.querySelector('.birthday-form')).toBeNull();
    expect(container.querySelector('.notice.error')?.textContent).toBe(
      '生日已有 500 个，不能再添加。',
    );
  });
});
