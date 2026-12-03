import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DraftRepository } from '../database/drafts';
import { MobileBirthdayRepository } from '../database/mobile-birthdays';
import { MobileRepository } from '../database/mobile-repository';
import type { NativeRequestType } from './bridge';
import { MobileApp } from './MobileApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const now = new Date('2026-11-14T08:00:00Z');

/**
 * The birthday pages over the real phone database: before the first snapshot of an accepted
 * computer, in a browser preview without the app, so the switch is written at once.
 */
describe('phone birthday pages over the phone database', () => {
  let container: HTMLDivElement;
  let root: Root;
  let mobile: MobileRepository;

  beforeEach(() => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    mobile = new MobileRepository({
      indexedDBFactory: new IDBFactory(),
      databaseName: 'phone-birthdays',
      clock: () => now,
    });
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    mobile.close();
    vi.restoreAllMocks();
  });

  async function settle(ms = 50) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  }
  async function until(condition: () => boolean, timeout = 4000) {
    for (let waited = 0; !condition(); waited += 50) {
      if (waited >= timeout) throw new Error('Timed out waiting for the phone');
      await settle();
    }
  }
  function button(name: string) {
    const found = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (element) =>
        !element.closest('[hidden]') &&
        (element.textContent === name || element.getAttribute('aria-label') === name),
    );
    if (!found) throw new Error('Missing visible button: ' + name);
    return found;
  }
  async function click(name: string) {
    await act(async () => button(name).click());
    await settle();
  }
  async function fill(name: string, value: string) {
    const input = container.querySelector<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >(`[name="${name}"]`)!;
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : input instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(
        new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
      );
    });
  }
  const row = () => container.querySelector('#mobile-birthday-birthday-one');

  it('adds, edits, deletes and switches off, all stored on the phone', async () => {
    await mobile.acceptNewEpoch('epoch-1');
    const birthdays = new MobileBirthdayRepository(mobile, {
      clock: () => now,
      idGenerator: () => 'birthday-one',
    });
    await birthdays.setFeature(true);
    const confirmAction = vi.fn(() => true);
    await act(async () =>
      root.render(
        <MobileApp
          services={{
            repository: mobile,
            client: {
              sync: vi.fn(async () => ({
                state: await mobile.load(),
                pushed: 0,
                remaining: 0,
                conflicts: 0,
                snapshotUpdated: false,
              })),
            },
            draftRepository: new DraftRepository(mobile, () => now),
            native: vi.fn(async (type: NativeRequestType) =>
              type === 'navigation.consume' ? null : {},
            ),
            birthdays: {
              repository: birthdays,
              access: { available: () => false, request: vi.fn() },
            },
          }}
          clock={() => now}
          confirmAction={confirmAction}
          localDate={() => '2026-11-14'}
        />,
      ),
    );
    await until(() => container.querySelector('.mobile-birthday-module') !== null);
    expect(container.textContent).toContain('先连接电脑。');
    expect(container.querySelector('.mobile-birthday-module')?.textContent).toContain(
      '还没有生日。',
    );

    await click('全部生日');
    await click('添加生日');
    await fill('birthday-name', '妈妈');
    await fill('birthday-month', '11');
    await fill('birthday-day', '16');
    await click('保存');
    await until(() => row() !== null && window.location.hash === '#birthdays');
    expect(row()?.textContent).toContain('还有 2 天');
    let stored = await birthdays.load();
    expect(stored.birthdays.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 'birthday-one', name: '妈妈' },
    ]);
    // The row and the switch both wait for the computer.
    expect(stored.pendingCount).toBe(2);

    await click('妈妈：编辑');
    await fill('birthday-wish', '生日快乐');
    await click('保存');
    await until(() => row()?.textContent?.includes('生日快乐') === true);
    expect((await birthdays.load()).birthdays[0]?.wish).toBe('生日快乐');

    await click('妈妈：删除');
    expect(confirmAction).toHaveBeenLastCalledWith('删除「妈妈」的生日？');
    await until(() => row() === null);
    stored = await birthdays.load();
    expect(stored.birthdays).toEqual([]);
    // The deletion is a tombstone the computer still has to receive.
    expect((await birthdays.pending('epoch-1')).entries).toMatchObject([
      { id: 'birthday-one', deleted: true },
    ]);

    await click('返回');
    await click('设置');
    await act(async () =>
      container.querySelector<HTMLInputElement>('[name="birthday-feature"]')!.click(),
    );
    await until(
      () =>
        container.querySelector<HTMLInputElement>('[name="birthday-feature"]')?.checked === false,
    );
    expect((await birthdays.load()).settings.feature.enabled).toBe(false);
    await click('待办');
    expect(container.querySelector('.mobile-birthday-module')).toBeNull();
  }, 15_000);
});
