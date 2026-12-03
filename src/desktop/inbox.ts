import { DatabaseError } from '../database/errors';
import { base64ToBlob } from '../database/backup';
import { itemFromPersisted } from '../database/mappers';
import { learningFingerprint } from '../database/learning-commits';
import type { ValRecallRepository } from '../database';
function object(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}
export async function ingestCapture(repo: ValRecallRepository, body: unknown) {
  if (!object(body) || body.version !== 1 || body.type !== 'capture')
    throw new DatabaseError('INVALID_DATA', '采集记录无效。');
  const item = itemFromPersisted(body.item);
  const fingerprint = await learningFingerprint(body);
  const commit = { id: 'inbox-' + item.id, kind: 'capture' as const, fingerprint };
  if (item.sourceType === 'text' && item.readingSource) {
    await repo.createTextItem(item, commit);
    return;
  }
  const shot = body.screenshot;
  if (
    item.sourceType !== 'video' ||
    item.videoOrigin === 'library' ||
    !object(shot) ||
    !['image/png', 'image/jpeg', 'image/webp'].includes(String(shot.mime)) ||
    typeof shot.data !== 'string'
  )
    throw new DatabaseError('INVALID_DATA', '采集截图无效。');
  await repo.createItem(
    {
      ...item,
      timestampSeconds: item.timestampSeconds ?? 0,
      timestampDisplay: item.timestampDisplay ?? '00:00',
    },
    base64ToBlob(shot.data, String(shot.mime), '截图', 12 * 1024 * 1024),
    commit,
  );
}
export function receiveCaptures(repo: ValRecallRepository, notify: () => void) {
  const host = window.valRecallDesktop;
  if (!host) return;
  let busy = false;
  window.addEventListener('valrecall-inbox-item', async (e) => {
    const data = (e as CustomEvent<unknown>).detail;
    if (
      busy ||
      !object(data) ||
      typeof data.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(data.digest)
    )
      return;
    busy = true;
    try {
      await ingestCapture(repo, data.body);
      host.receipt(data.digest, true);
      notify();
    } catch (error) {
      if (
        error instanceof DatabaseError &&
        ['CONFLICT', 'INVALID_DATA', 'NOT_FOUND'].includes(error.code)
      )
        host.receipt(data.digest, false);
      else console.warn('采集暂未入库，将重试。');
    } finally {
      busy = false;
    }
  });
  host.next();
  window.setInterval(() => {
    if (!busy) host.next();
  }, 5000);
}
