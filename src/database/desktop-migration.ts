import { isRecord, isSyncId } from '../sync/protocol';
import { requestResult, transactionComplete } from './idb';
import { STORE_NAMES } from './migrations';
import { bumpContentRevision, contentRevision } from './sync-revision';
import { SyncRepository } from './sync-repository';
import { SYNC_EPOCH_KEY, SYNC_SEQUENCE_KEY, type DatabaseOpener } from './wallet';

export async function migrationIdentity(repo: DatabaseOpener) {
  await new SyncRepository(repo).getEpoch();
  const tx = (await repo.open()).transaction(STORE_NAMES.wallet, 'readonly'),
    done = transactionComplete(tx);
  const store = tx.objectStore(STORE_NAMES.wallet);
  const [identity, sequence, revision] = await Promise.all([
    requestResult(store.get(SYNC_EPOCH_KEY)),
    requestResult(store.get(SYNC_SEQUENCE_KEY)),
    contentRevision(tx),
  ]);
  await done;
  if (!isRecord(identity) || !isSyncId(identity.value)) throw Error('无法读取配对记录。');
  const last =
    sequence === undefined
      ? 0
      : isRecord(sequence) && sequence.epoch === identity.value
        ? sequence.value
        : null;
  if (typeof last !== 'number' || !Number.isSafeInteger(last) || last < 0)
    throw Error('无法读取手机同步序号。');
  return { epoch: identity.value, sequence: last, revision };
}
/** Only the fresh candidate opened by the migration wizard receives the source identity. */
export async function restoreMigrationIdentity(repo: DatabaseOpener, identity: unknown) {
  if (
    !isRecord(identity) ||
    !isSyncId(identity.epoch) ||
    typeof identity.sequence !== 'number' ||
    !Number.isSafeInteger(identity.sequence) ||
    identity.sequence < 0 ||
    identity.sequence >= Number.MAX_SAFE_INTEGER - 1
  )
    throw Error('迁移包的手机同步记录无效。');
  const tx = (await repo.open()).transaction(STORE_NAMES.wallet, 'readwrite'),
    done = transactionComplete(tx);
  const store = tx.objectStore(STORE_NAMES.wallet);
  store.put({ key: SYNC_EPOCH_KEY, value: identity.epoch });
  if (identity.sequence > 0)
    store.put({ key: SYNC_SEQUENCE_KEY, epoch: identity.epoch, value: identity.sequence });
  bumpContentRevision(tx);
  await done;
}
