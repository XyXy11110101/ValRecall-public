import { useEffect, useState } from 'react';
import { repository } from '../dashboard/services';
import { PERSONAL_COMPANION_KEY, readCompanion, type PersonalCompanion } from './personal';

export function usePersonalCompanion() {
  const [value, setValue] = useState<PersonalCompanion | null>(null);
  useEffect(() => {
    let alive = true;
    let generation = 0;
    const load = () => {
      const token = ++generation;
      void Promise.resolve()
        .then(() => repository.getMeta(PERSONAL_COMPANION_KEY))
        .then((raw) => {
          if (alive && token === generation) setValue(readCompanion(raw));
        })
        .catch(() => undefined);
    };
    load();
    window.addEventListener('valrecall-personal-companion', load);
    return () => {
      alive = false;
      window.removeEventListener('valrecall-personal-companion', load);
    };
  }, []);
  return value;
}
