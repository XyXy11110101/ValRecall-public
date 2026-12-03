/** Short labels for birthday lists on the desktop and the phone. */

const TODAY_NAMES_SHOWN = 3;

export function birthdayDateLabel(month: number, day: number): string {
  return `${month}月${day}日`;
}

export function birthdayCountdownLabel(daysUntil: number): string {
  if (daysUntil === 0) return '今天';
  if (daysUntil === 1) return '明天';
  return `还有 ${daysUntil} 天`;
}

/** Empty when the birth year is unknown or the age would be below one. */
export function birthdayAgeLabel(turningAge: number | null): string {
  return turningAge === null || turningAge < 1 ? '' : `满 ${turningAge} 岁`;
}

/**
 * When a ticked birthday's wish reminder goes off: the evening before, `wishLeadMinutes` before
 * midnight, as the reminder rules time it.
 */
export function birthdayWishTimeLabel(wishLeadMinutes: number): string {
  if (!Number.isInteger(wishLeadMinutes) || wishLeadMinutes < 1 || wishLeadMinutes > 60) {
    throw new Error('Wish lead must be an integer from 1 through 60.');
  }
  const minute = 24 * 60 - wishLeadMinutes;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `前一晚 ${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

/** Up to three names; with more, the total count follows them. Empty for no names. */
export function birthdayTodayLine(names: readonly string[]): string {
  if (names.length === 0) return '';
  const shown = names.slice(0, TODAY_NAMES_SHOWN).join('、');
  const more = names.length > TODAY_NAMES_SHOWN ? `等 ${names.length} 人` : '';
  return `今天是${shown}${more}的生日。`;
}
