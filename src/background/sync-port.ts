import type { BirthdayRepository } from '../database/birthdays';
import type { SyncRepository } from '../database/sync-repository';
import type { DesktopSyncPort } from '../sync/service';

type TaskSide = Pick<
  SyncRepository,
  'getEpoch' | 'getSnapshot' | 'getChangeState' | 'applyOperations'
>;
type BirthdaySide = Pick<BirthdayRepository, 'mergeReplica' | 'getReplica'>;

/**
 * The desktop's sync port: tasks and the wallet from one repository, birthdays from the other.
 * Every method is named and calls its instance. A spread would copy only own properties, so the
 * class methods, and with them the change probe and birthday capabilities, would be lost.
 */
export function desktopSyncPort(
  tasks: TaskSide,
  birthdays: BirthdaySide,
): Required<DesktopSyncPort> {
  return {
    getEpoch: () => tasks.getEpoch(),
    getSnapshot: (timeZone) => tasks.getSnapshot(timeZone),
    getChangeState: (timeZone) => tasks.getChangeState(timeZone),
    applyOperations: (epoch, deviceId, operations, creationRewards) =>
      tasks.applyOperations(epoch, deviceId, operations, creationRewards),
    mergeBirthdays: (epoch, entries, settings) => birthdays.mergeReplica(entries, settings, epoch),
    getBirthdayReplica: (epoch) => birthdays.getReplica(epoch),
  };
}
