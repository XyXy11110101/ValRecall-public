import { BirthdayRepository, ValRecallRepository } from '../database';
import { FsrsService, type FsrsSchedulerConfiguration, type ShortTermReviewMode } from '../fsrs';
import { createBirthdayFeatureStore } from '../shared/birthday-feature';
import type { Card, Rating, ReviewLog } from 'ts-fsrs';

export const repository = new ValRecallRepository();
export const birthdayRepository = new BirthdayRepository(repository);
/** The birthday switch as this page knows it. */
export const birthdayFeature = createBirthdayFeatureStore(() => birthdayRepository.getSettings());
const fsrsServices = new Map<ShortTermReviewMode, FsrsService>();

export function fsrsServiceForMode(mode: ShortTermReviewMode): FsrsService {
  const existing = fsrsServices.get(mode);
  if (existing) return existing;
  const service = new FsrsService(repository, { shortTermReviewMode: mode });
  fsrsServices.set(mode, service);
  return service;
}

export interface SchedulingDiagnostic {
  itemId: string;
  card: Card;
  latestRating: Rating;
  latestLog: ReviewLog;
  configuration: FsrsSchedulerConfiguration;
}

export async function loadMostRecentSchedulingDiagnostic(
  mode: ShortTermReviewMode,
): Promise<SchedulingDiagnostic | null> {
  const items = await repository.listItems();
  // The repository returns each item's history newest first.
  let latest: SchedulingDiagnostic | null = null;
  let latestTime = -Infinity;
  for (const item of items) {
    const review = item.reviewHistory[0];
    if (!review || review.reviewedAt.getTime() <= latestTime) continue;
    latestTime = review.reviewedAt.getTime();
    latest = {
      itemId: item.id,
      card: item.fsrsCard,
      latestRating: review.log.rating,
      latestLog: review.log,
      configuration: fsrsServiceForMode(mode).getConfiguration(),
    };
  }
  return latest;
}
