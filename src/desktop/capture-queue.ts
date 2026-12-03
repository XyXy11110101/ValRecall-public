import type { ValRecallRepository } from '../database';
import { itemToPersisted } from '../database/mappers';
import { blobToBase64 } from '../database/backup';

const alarm = 'valrecall.capture.delivery';
export function startCaptureDelivery(repo: ValRecallRepository) {
  let running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      const items = await repo.listItems({ includeReviewHistory: false });
      for (const item of items) {
        const key = 'runtime.desktop-delivery.' + item.id;
        let digest = await repo.getMeta<string>(key);
        if (digest) {
          const result: unknown = await chrome.runtime.sendNativeMessage('com.valrecall.capture', {
            version: 1,
            type: 'status',
            digest,
          });
          if (!result || typeof result !== 'object') continue;
          if ('saved' in result && result.saved === true) {
            await repo.deleteItem(item.id);
            await repo.setMeta(key, null);
            continue;
          }
          if (
            ('pending' in result && result.pending === true) ||
            ('rejected' in result && result.rejected === true)
          )
            continue;
        }
        {
          const shot =
            item.sourceType === 'video' && item.screenshotId
              ? await repo.getScreenshot(item.screenshotId)
              : undefined;
          const result: unknown = await chrome.runtime.sendNativeMessage('com.valrecall.capture', {
            version: 1,
            type: 'capture',
            item: itemToPersisted(item),
            screenshot: shot ? { mime: shot.type, data: await blobToBase64(shot) } : null,
          });
          if (
            !result ||
            typeof result !== 'object' ||
            !('digest' in result) ||
            typeof result.digest !== 'string' ||
            !/^[a-f0-9]{64}$/.test(result.digest)
          )
            throw Error('电脑尚未接收。');
          digest = result.digest;
          await repo.setMeta(key, digest);
        }
      }
    } catch {
      /* Durable captured items remain available on the next wake. */
    } finally {
      running = false;
    }
  }
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === alarm) void drain();
  });
  chrome.runtime.onMessage.addListener((m) => {
    if (m?.type === 'valrecall.capture.flush') void drain();
  });
  void chrome.alarms.create(alarm, { periodInMinutes: 1 });
  void drain();
}
