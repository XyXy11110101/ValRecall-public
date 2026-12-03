import { describe, expect, it } from 'vitest';

import {
  birthdayAgeLabel,
  birthdayCountdownLabel,
  birthdayDateLabel,
  birthdayTodayLine,
  birthdayWishTimeLabel,
} from './birthday-copy';

describe('birthday copy', () => {
  it('labels the date without leading zeros', () => {
    expect(birthdayDateLabel(3, 5)).toBe('3月5日');
    expect(birthdayDateLabel(12, 31)).toBe('12月31日');
    expect(birthdayDateLabel(2, 29)).toBe('2月29日');
  });

  it('counts down with 今天, 明天 and the number of days', () => {
    expect(birthdayCountdownLabel(0)).toBe('今天');
    expect(birthdayCountdownLabel(1)).toBe('明天');
    expect(birthdayCountdownLabel(2)).toBe('还有 2 天');
    expect(birthdayCountdownLabel(365)).toBe('还有 365 天');
  });

  it('shows the age only from one year on', () => {
    expect(birthdayAgeLabel(null)).toBe('');
    expect(birthdayAgeLabel(0)).toBe('');
    expect(birthdayAgeLabel(1)).toBe('满 1 岁');
    expect(birthdayAgeLabel(57)).toBe('满 57 岁');
  });

  it('names up to three people today and counts everyone after that', () => {
    expect(birthdayTodayLine([])).toBe('');
    expect(birthdayTodayLine(['妈妈'])).toBe('今天是妈妈的生日。');
    expect(birthdayTodayLine(['妈妈', '小林'])).toBe('今天是妈妈、小林的生日。');
    expect(birthdayTodayLine(['妈妈', '小林', 'Alex'])).toBe('今天是妈妈、小林、Alex的生日。');
    expect(birthdayTodayLine(['妈妈', '小林', 'Alex', '妈妈'])).toBe(
      '今天是妈妈、小林、Alex等 4 人的生日。',
    );
    expect(birthdayTodayLine(['妈妈🎂'])).toBe('今天是妈妈🎂的生日。');
  });

  it('gives the wish reminder time on the evening before', () => {
    expect(birthdayWishTimeLabel(5)).toBe('前一晚 23:55');
    expect(birthdayWishTimeLabel(1)).toBe('前一晚 23:59');
    expect(birthdayWishTimeLabel(60)).toBe('前一晚 23:00');
    expect(birthdayWishTimeLabel(15)).toBe('前一晚 23:45');
    for (const lead of [0, 61, 2.5, Number.NaN]) {
      expect(() => birthdayWishTimeLabel(lead)).toThrow();
    }
  });
});
