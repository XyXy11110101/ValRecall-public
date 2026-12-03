import { afterEach, describe, expect, it, vi } from 'vitest';

import { MESSAGE_PROTOCOL_VERSION, MESSAGE_TYPES } from '../models/messages';
import { refreshBirthdayReminders, sendTestBirthdayReminder } from './extension';

function stubRuntime(sendMessage: (message: unknown) => Promise<unknown>) {
  const spy = vi.fn(sendMessage);
  vi.stubGlobal('chrome', { runtime: { id: 'valrecall-test', sendMessage: spy } });
  return spy;
}

afterEach(() => vi.unstubAllGlobals());

describe('birthday messages to the service worker', () => {
  it('sends the versioned, payload-free refresh and passes the answer on', async () => {
    const sendMessage = stubRuntime(async () => ({ ok: true }));
    await expect(refreshBirthdayReminders()).resolves.toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      type: MESSAGE_TYPES.refreshBirthdayReminders,
      version: MESSAGE_PROTOCOL_VERSION,
    });
    stubRuntime(async () => ({ ok: false, error: '数据库打不开。' }));
    await expect(refreshBirthdayReminders()).resolves.toEqual({
      ok: false,
      error: '数据库打不开。',
    });
  });

  it('sends the versioned, payload-free test and passes the answer on', async () => {
    const sendMessage = stubRuntime(async () => ({ ok: true }));
    await expect(sendTestBirthdayReminder()).resolves.toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      type: MESSAGE_TYPES.sendTestBirthdayReminder,
      version: MESSAGE_PROTOCOL_VERSION,
    });
  });

  it('turns a malformed answer or a failed send into a readable error', async () => {
    stubRuntime(async () => ({ ok: 'yes' }));
    await expect(refreshBirthdayReminders()).resolves.toEqual({
      ok: false,
      error: '生日提醒没刷新，请重试。',
    });
    await expect(sendTestBirthdayReminder()).resolves.toEqual({
      ok: false,
      error: '测试通知没发出，请重试。',
    });
    stubRuntime(() => Promise.reject(new Error('Receiving end does not exist.')));
    await expect(refreshBirthdayReminders()).resolves.toEqual({
      ok: false,
      error: 'Receiving end does not exist.',
    });
    stubRuntime(() => Promise.reject('no reason'));
    await expect(sendTestBirthdayReminder()).resolves.toEqual({
      ok: false,
      error: '测试通知没发出，请重试。',
    });
  });

  it('has nothing to refresh outside the extension, and says the test needs it', async () => {
    await expect(refreshBirthdayReminders()).resolves.toEqual({ ok: true });
    await expect(sendTestBirthdayReminder()).resolves.toEqual({
      ok: false,
      error: '测试通知只能在 Edge 扩展里发送。',
    });
  });
});
