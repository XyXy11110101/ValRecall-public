import type { DesktopSyncPort } from './service';
import { DesktopSyncService } from './service';
import { isRecord, probeResponse } from './protocol';

/**
 * Wake open dashboards after any push, including a partially committed, lost-response batch, and
 * after a birthdays request that changed the store. `onBirthdaysChanged` also runs then, so the
 * birthday reminders follow what the phone sent.
 */
export function desktopSyncDependencies(
  port: DesktopSyncPort,
  notify: () => void,
  onBirthdaysChanged: () => void = () => undefined,
) {
  // The clock, zone and id generator keep their defaults.
  const service = new DesktopSyncService(port, undefined, undefined, undefined, () => {
    notify();
    onBirthdaysChanged();
  });
  return {
    getEpoch: () => port.getEpoch(),
    onSync: async ({ deviceId, request }: { deviceId: string; request: unknown }) => {
      if (isRecord(request) && request.version === 1 && request.type === 'probe')
        return probeResponse(request);
      try {
        return await service.handle(deviceId, request);
      } finally {
        if (isRecord(request) && request.version === 2 && request.type === 'push') notify();
      }
    },
  };
}
