import type { UpcomingBirthday } from '../models/birthday';
import { birthdayCountdownLabel } from '../shared/birthday-copy';
import './birthdays.css';

/** Home looks this many days ahead. */
export const HOME_BIRTHDAY_WINDOW_DAYS = 30;
export const HOME_BIRTHDAY_ROWS = 3;

/** 近期生日 on Home: the nearest few, each with its countdown. The page shows nothing when empty. */
export function HomeBirthdays({
  birthdays,
  onOpenAll,
}: {
  birthdays: readonly UpcomingBirthday[];
  onOpenAll: () => void;
}) {
  return (
    <section
      className="card home-birthdays-card stack-tight"
      aria-labelledby="home-birthdays-heading"
    >
      <h3 id="home-birthdays-heading">近期生日</h3>
      <ul className="home-birthday-list">
        {birthdays.slice(0, HOME_BIRTHDAY_ROWS).map((birthday) => (
          <li key={birthday.record.id}>
            <span className="home-birthday-name">{birthday.record.name}</span>
            <span className={birthday.daysUntil === 0 ? 'home-birthday-today' : 'muted small'}>
              {birthdayCountdownLabel(birthday.daysUntil)}
            </span>
          </li>
        ))}
      </ul>
      <div className="cluster">
        <button className="button secondary small-button motion-press" onClick={onOpenAll}>
          全部生日
        </button>
      </div>
    </section>
  );
}
