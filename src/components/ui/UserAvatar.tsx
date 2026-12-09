import { useEffect, useState } from 'react';
import { User } from 'lucide-react';
import { getAvatarInitials, isSafeAvatarImageSrc } from '../../../shared/security.ts';

interface UserAvatarProps {
  src?: string | null;
  name?: string | null;
  isAuthenticated?: boolean;
  alt?: string;
  sizeClassName?: string;
  textClassName?: string;
  iconClassName?: string;
  authenticatedClassName?: string;
  guestClassName?: string;
  imageContainerClassName?: string;
  className?: string;
}

export function UserAvatar({
  src,
  name,
  isAuthenticated,
  alt,
  sizeClassName = 'w-9 h-9',
  textClassName = 'text-xs font-extrabold tracking-tight',
  iconClassName = 'w-4 h-4',
  authenticatedClassName = 'bg-[#0B3B22] text-white border border-emerald-700/30',
  guestClassName = 'bg-slate-100 border border-slate-200 text-slate-700',
  imageContainerClassName = 'bg-white border border-slate-200',
  className = '',
}: UserAvatarProps) {
  const [imgError, setImgError] = useState(false);

  const safeSrc = isSafeAvatarImageSrc(src) ? src!.trim() : '';

  useEffect(() => {
    setImgError(false);
  }, [safeSrc]);

  const initials = getAvatarInitials(name);
  const resolvedAuth = isAuthenticated ?? Boolean(initials);
  const showImage = Boolean(safeSrc && !imgError);
  const showInitials = !showImage && resolvedAuth && Boolean(initials);

  const surfaceClass = showImage
    ? imageContainerClassName
    : showInitials
    ? authenticatedClassName
    : guestClassName;

  const accessibleAlt = (alt || name || 'User avatar').trim();

  return (
    <span
      className={`${sizeClassName} rounded-full overflow-hidden flex items-center justify-center shrink-0 select-none ${surfaceClass} ${className}`}
    >
      {showImage ? (
        <img
          src={safeSrc}
          alt={accessibleAlt}
          loading="eager"
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="w-full h-full object-cover"
        />
      ) : showInitials ? (
        <span aria-hidden="true" className={textClassName}>
          {initials}
        </span>
      ) : (
        <User aria-hidden="true" className={iconClassName} />
      )}
    </span>
  );
}
