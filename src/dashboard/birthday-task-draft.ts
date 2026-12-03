import { birthdayTaskPlan, type BirthdayRecord } from '../models/birthday';
import { createDefaultTaskDraft, type TaskFormDraft } from './TaskForm';

export { BIRTHDAY_TASK_LEAD_DAYS } from '../models/birthday';

/**
 * 加待办 from a birthday: a one-off todo a few days before the next occurrence, never in the past.
 * It only fills the todo form; saving it there follows the normal todo rules.
 */
export function birthdayTaskDraft(
  record: Pick<BirthdayRecord, 'name' | 'month' | 'day' | 'birthYear'>,
  today: string,
): TaskFormDraft {
  const { title, date } = birthdayTaskPlan(record, today);
  return {
    ...createDefaultTaskDraft(today),
    title,
    scheduledDate: date,
  };
}
