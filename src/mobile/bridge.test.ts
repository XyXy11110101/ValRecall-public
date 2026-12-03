import { afterEach, describe, expect, it, vi } from 'vitest';
import { nativeRequest, nativeRequestTimeout, type NativeRequestType } from './bridge';

afterEach(() => {
  delete window.ValRecallNative;
  vi.useRealTimers();
});

describe('Android origin-bound bridge client', () => {
  it('fails explicitly in an ordinary browser without sending data', async () => {
    await expect(nativeRequest('pair.status')).rejects.toThrow('Android App');
  });
  it('matches response IDs and preserves typed native failure guidance', async () => {
    window.ValRecallNative = {
      request: (text) => {
        const message = JSON.parse(text) as { id: string };
        for (const detail of ['bad json', JSON.stringify({ id: 'other', ok: true })]) {
          window.dispatchEvent(new CustomEvent('valrecall-native-result', { detail }));
        }
        window.dispatchEvent(
          new CustomEvent('valrecall-native-result', {
            detail: JSON.stringify({
              id: message.id,
              ok: false,
              error: { code: 'PAIRING_REVOKED', message: '请重新配对。' },
            }),
          }),
        );
      },
    };
    await expect(nativeRequest('sync', { version: 1, type: 'probe' })).rejects.toMatchObject({
      code: 'PAIRING_REVOKED',
      message: '请重新配对。',
    });
  });
  it('times out without treating an unconfirmed request as successful', async () => {
    vi.useFakeTimers();
    window.ValRecallNative = { request: vi.fn() };
    const response = nativeRequest('sync');
    const rejection = expect(response).rejects.toThrow('连接超时');
    await vi.advanceTimersByTimeAsync(120_000);
    await rejection;
  });
  it('waits two minutes for dialogs and the network and ten seconds for quick requests', () => {
    const waits: Record<NativeRequestType, number> = {
      'pair.scan': 120_000,
      'pair.import': 120_000,
      'pair.status': 120_000,
      'pair.forget': 120_000,
      sync: 120_000,
      'notifications.request': 120_000,
      'widget.publish': 10_000,
      'navigation.consume': 10_000,
      'navigation.inputReady': 10_000,
      'birthdays.publish': 10_000,
      'notifications.status': 10_000,
      'notifications.test': 10_000,
      'notifications.settings': 10_000,
      'clipboard.write': 10_000,
    };
    for (const [type, wait] of Object.entries(waits))
      expect(nativeRequestTimeout(type as NativeRequestType)).toBe(wait);
  });
  it('gives up on a quick request after ten seconds and on a permission dialog after two minutes', async () => {
    vi.useFakeTimers();
    window.ValRecallNative = { request: vi.fn() };
    const copy = nativeRequest('clipboard.write', { text: '生日快乐' });
    const dialog = nativeRequest('notifications.request');
    let dialogSettled = false;
    void dialog.catch(() => {
      dialogSettled = true;
    });
    const copyRejection = expect(copy).rejects.toThrow('连接超时');
    await vi.advanceTimersByTimeAsync(10_000);
    await copyRejection;
    await vi.advanceTimersByTimeAsync(109_000);
    expect(dialogSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(dialog).rejects.toThrow('连接超时');
  });
});
