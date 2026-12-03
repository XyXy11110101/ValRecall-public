import { compareCodeUnits, type BirthdayEntry } from '../models/birthday';
import type { BirthdaySettings } from '../models/birthday-replica';
import {
  readSyncRequest,
  type ReceivedBirthdaysRequest,
  type SyncBirthdayMerge,
  type SyncBirthdayReplica,
  type SyncOperation,
  type SyncReceipt,
  type SyncResponse,
  type SyncSnapshot,
  type SyncChangeState,
} from './contracts';
import { SyncDataError, SyncEpochError } from './protocol';
import {
  computerTimeZone,
  isRecord,
  isSyncId,
  SYNC_MAX_SNAPSHOT_CHARACTERS,
  SYNC_PAGE_CHARACTERS,
} from './protocol';

export interface DesktopSyncPort {
  getEpoch(): Promise<string>;
  getSnapshot(timeZone: string): Promise<SyncSnapshot>;
  getChangeState?(timeZone: string): Promise<SyncChangeState>;
  applyOperations(
    epoch: string,
    deviceId: string,
    operations: SyncOperation[],
    creationRewards?: boolean,
  ): Promise<SyncReceipt[]>;
  /**
   * Merges a phone's birthday entries and settings in one write that also checks `epoch`, and
   * throws SyncEpochError when it changed. Birthdays sync only when both birthday methods exist.
   */
  mergeBirthdays?(
    epoch: string,
    entries: readonly BirthdayEntry[],
    settings: BirthdaySettings | null,
  ): Promise<SyncBirthdayMerge>;
  /**
   * Every stored birthday entry, tombstones included, and the settings, read in one transaction
   * that also checks `epoch` and throws SyncEpochError when it changed.
   */
  getBirthdayReplica?(epoch: string): Promise<SyncBirthdayReplica>;
}

const EPOCH_CHANGED_MESSAGE = '电脑已恢复或重建数据，请重新配对。旧待同步记录不会自动重放。';

/** Only one bounded immutable snapshot lives in memory; no raw data is logged or persisted here. */
export class DesktopSyncService {
  private snapshot: {
    deviceId: string;
    epoch: string;
    token: string;
    json: string;
    expires: number;
  } | null = null;
  constructor(
    private readonly port: DesktopSyncPort,
    private readonly clock = () => Date.now(),
    private readonly zone = computerTimeZone,
    private readonly id = () => crypto.randomUUID(),
    /** Called after a birthdays request changed the desktop's store. */
    private readonly onBirthdaysChanged: () => void = () => undefined,
  ) {}

  private supportsBirthdays(): boolean {
    return Boolean(this.port.mergeBirthdays && this.port.getBirthdayReplica);
  }

  private async mergeBirthdays(
    epoch: string,
    request: ReceivedBirthdaysRequest,
  ): Promise<SyncResponse> {
    if (!this.port.mergeBirthdays || !this.port.getBirthdayReplica)
      throw new SyncDataError('电脑不支持生日同步，请更新。');
    const result = await this.port.mergeBirthdays(
      epoch,
      request.replica.entries,
      request.replica.settings,
    );
    if (result.changed) this.onBirthdaysChanged();
    const skipped = [...new Set([...request.skipped, ...result.rejectedIds])].sort(
      compareCodeUnits,
    );
    return {
      version: 2,
      type: 'birthdays',
      epoch,
      merged: result.merged,
      skipped,
      tombstones: result.tombstones,
    };
  }

  /**
   * The task snapshot JSON with the whole birthday replica appended under `birthdays`. Read after
   * the task snapshot and under the same epoch, so one pull carries both. Left out when the result
   * would not fit or the replica cannot be read, so the tasks still sync; an absent block changes
   * no phone row. An epoch change still fails the pull.
   */
  private async withBirthdays(snapshot: SyncSnapshot, json: string): Promise<string> {
    if (!this.port.getBirthdayReplica || !this.port.mergeBirthdays) return json;
    let replica: SyncBirthdayReplica;
    try {
      replica = await this.port.getBirthdayReplica(snapshot.epoch);
    } catch (error) {
      if (error instanceof SyncEpochError) throw error;
      return json;
    }
    const extended = JSON.stringify({ ...snapshot, birthdays: replica });
    return extended.length > SYNC_MAX_SNAPSHOT_CHARACTERS ? json : extended;
  }

  async handle(deviceId: string, input: unknown): Promise<SyncResponse> {
    if (isRecord(input) && input.version === 1)
      return {
        version: 1,
        type: 'error',
        code: 'INVALID_REQUEST',
        message: '请升级手机 App 后再同步。',
      };
    let request;
    try {
      if (
        !isSyncId(deviceId) ||
        new TextEncoder().encode(JSON.stringify(input)).length > 256 * 1024
      )
        throw new Error();
      request = readSyncRequest(input);
    } catch {
      return {
        version: 2,
        type: 'error',
        code: 'INVALID_REQUEST',
        message: '同步请求无效，请重试。',
      };
    }
    try {
      if (request.type === 'change-state') {
        if (!this.port.getChangeState) throw new SyncDataError('电脑不支持变化检查，请更新。');
        const state = await this.port.getChangeState(this.zone());
        if (state.epoch !== request.epoch)
          return { version: 2, type: 'error', code: 'EPOCH_CHANGED', message: '电脑数据已更换。' };
        return { version: 2, type: 'change-state', ...state };
      }
      const epoch = await this.port.getEpoch();
      if (request.epoch !== epoch) {
        this.snapshot = null;
        return {
          version: 2,
          type: 'error',
          code: 'EPOCH_CHANGED',
          message: EPOCH_CHANGED_MESSAGE,
        };
      }
      if (request.type === 'capabilities')
        return {
          version: 2,
          type: 'capabilities',
          epoch,
          protocol: 2,
          wallet: 2,
          taskCreationReward: 5,
          taskOrganization: 1,
          ...(this.port.getChangeState ? { changeProbe: 1 as const } : {}),
          ...(this.supportsBirthdays() ? { birthdays: 1 as const } : {}),
        };
      if (request.type === 'push') {
        const receipts = await this.port.applyOperations(
          epoch,
          deviceId,
          request.operations,
          request.taskCreationReward === 5,
        );
        return { version: 2, type: 'receipts', epoch, receipts };
      }
      if (request.type === 'birthdays') return await this.mergeBirthdays(epoch, request);
      if (request.token === null) {
        const snapshot = await this.port.getSnapshot(this.zone());
        // Restore may have occurred between the epoch read and atomic snapshot.
        if (snapshot.epoch !== epoch)
          return {
            version: 2,
            type: 'error',
            code: 'EPOCH_CHANGED',
            message: '电脑数据已更换，请重新配对。',
          };
        let tasks = JSON.stringify(snapshot);
        if (tasks.length > SYNC_MAX_SNAPSHOT_CHARACTERS && snapshot.personalCompanion) {
          tasks = JSON.stringify({ ...snapshot, personalCompanion: undefined });
        }
        if (tasks.length > SYNC_MAX_SNAPSHOT_CHARACTERS)
          return {
            version: 2,
            type: 'error',
            code: 'TOO_LARGE',
            message: '任务快照超过手机版容量限制，请保留数据并在电脑检查。',
          };
        const json = request.birthdays === 1 ? await this.withBirthdays(snapshot, tasks) : tasks;
        this.snapshot = {
          deviceId,
          epoch,
          token: this.id(),
          json,
          expires: this.clock() + 120_000,
        };
      }
      const snapshot = this.snapshot;
      if (
        !snapshot ||
        snapshot.deviceId !== deviceId ||
        snapshot.epoch !== epoch ||
        snapshot.expires <= this.clock() ||
        (request.token !== null && request.token !== snapshot.token) ||
        request.cursor >= snapshot.json.length ||
        request.cursor % SYNC_PAGE_CHARACTERS !== 0
      ) {
        return {
          version: 2,
          type: 'error',
          code: 'SNAPSHOT_EXPIRED',
          message: '这次快照已过期，请重新同步。',
        };
      }
      const end = Math.min(request.cursor + SYNC_PAGE_CHARACTERS, snapshot.json.length);
      return {
        version: 2,
        type: 'page',
        epoch,
        token: snapshot.token,
        cursor: request.cursor,
        chunk: snapshot.json.slice(request.cursor, end),
        nextCursor: end < snapshot.json.length ? end : null,
      };
    } catch (error) {
      if (error instanceof SyncEpochError) {
        this.snapshot = null;
        return { version: 2, type: 'error', code: 'EPOCH_CHANGED', message: EPOCH_CHANGED_MESSAGE };
      }
      return {
        version: 2,
        type: 'error',
        code: error instanceof SyncDataError ? 'INVALID_DATA' : 'UNAVAILABLE',
        message:
          error instanceof SyncDataError
            ? '电脑同步数据需要检查，请在电脑打开 ValRecall。'
            : '电脑还没确认，请稍后重试。',
      };
    }
  }
}
