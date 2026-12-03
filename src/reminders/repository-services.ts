import type { BirthdayRepository, ValRecallRepository } from '../database';
import { loadPreferences } from '../shared/preferences';
import { createBirthdayChromePort } from './birthday-chrome-port';
import { BirthdayReminderService } from './birthday-reminder-service';
import { createChromeReminderPort } from './chrome-reminder-port';
import { createDailyPlanChromePort } from './daily-plan-chrome-port';
import { DailyPlanService } from './daily-plan-service';
import { ReminderService } from './reminder-service';

export function createRepositoryReminders(
  repository: ValRecallRepository,
  birthdays: BirthdayRepository,
) {
  return {
    service: new ReminderService(
      createChromeReminderPort(chrome, {
        loadPreferences,
        listItems: () => repository.listItems({ includeReviewHistory: false }),
      }),
    ),
    dailyPlanService: new DailyPlanService(
      createDailyPlanChromePort(chrome, {
        loadPreferences,
        countDueReviews: (now) => repository.countDueReviewItems(now),
        countRemainingTasks: (now) => repository.countRemainingTasksToday(now),
      }),
    ),
    birthdayService: new BirthdayReminderService(
      createBirthdayChromePort(chrome, {
        loadBirthdays: () => birthdays.getReplica(),
      }),
    ),
  };
}
