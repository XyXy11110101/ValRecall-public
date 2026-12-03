import { type PersonalCompanion, type PersonalPose, newCompanion } from './personal';
export function PersonalPortrait({
  profile,
  pose,
  message,
  small = false,
}: {
  profile: PersonalCompanion | null;
  pose: PersonalPose;
  message?: string | undefined;
  small?: boolean;
}) {
  const p = profile ?? newCompanion();
  if (!p.enabled) return null;
  const src = p.images[pose] || p.images.idle,
    size = small ? 38 : 80;
  return (
    <span
      className={small ? 'mobile-companion-head' : 'companion personal-portrait'}
      aria-label={p.name}
    >
      {src ? (
        <img width={size} height={size} style={{ borderRadius: '50%' }} src={src} alt={p.name} />
      ) : (
        <svg role="img" aria-label={p.name} width={size} height={size} viewBox="0 0 128 128">
          <g fill="#b37654">
            <ellipse cx="64" cy="69" rx="48" ry="45" />
            <circle cx="35" cy="36" r="15" />
            <circle cx="93" cy="36" r="15" />
          </g>
          <g fill="#e5b99b">
            <circle cx="35" cy="35" r="8" />
            <circle cx="93" cy="35" r="8" />
          </g>
          <ellipse cx="65" cy="83" rx="23" ry="15" fill="#f6dfba" />
          <g fill="#422e28">
            <circle cx="46" cy="68" r="4" />
            <circle cx="82" cy="68" r="4" />
            <ellipse cx="64" cy="78" rx="5" ry="3.5" />
          </g>
        </svg>
      )}
      {!small && (p.lines[pose] || message) && <span>{p.lines[pose] || message}</span>}
    </span>
  );
}
