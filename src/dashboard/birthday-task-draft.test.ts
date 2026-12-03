import { describe, expect, it } from 'vitest';

import { birthdayTaskDraft } from './birthday-task-draft';
import { createDefaultTaskDraft } from './TaskForm';

const mother = { name: '妈妈', month: 11, day: 21, birthYear: 1970 };

describe('birthdayTaskDraft', () => {
  it('fills a one-off todo three days before the next birthday', () => {
    expect(birthdayTaskDraft(mother, '2026-11-14')).toEqual({
      ...createDefaultTaskDraft('2026-11-14'),
      title: '给妈妈准备生日',
      kind: 'one_off',
      recurrence: 'specific_date',
      scheduledDate: '2026-11-18',
    });
  });

  it('never dates the todo before today', () => {
    expect(birthdayTaskDraft(mother, '2026-11-19').scheduledDate).toBe('2026-11-19');
    expect(birthdayTaskDraft(mother, '2026-11-21').scheduledDate).toBe('2026-11-21');
    expect(birthdayTaskDraft(mother, '2026-11-18').scheduledDate).toBe('2026-11-18');
  });

  it('uses next year once this year has passed, across the new year', () => {
    expect(birthdayTaskDraft(mother, '2026-11-22').scheduledDate).toBe('2027-11-18');
    expect(
      birthdayTaskDraft({ name: '小林', month: 1, day: 2, birthYear: null }, '2026-12-28')
        .scheduledDate,
    ).toBe('2026-12-30');
  });

  it('follows February 29 onto February 28 in an ordinary year', () => {
    expect(
      birthdayTaskDraft({ name: 'Alex', month: 2, day: 29, birthYear: null }, '2027-02-01'),
    ).toMatchObject({ title: '给Alex准备生日', scheduledDate: '2027-02-25' });
  });
});
