import { useEffect, useState, type CSSProperties } from 'react';
import { Package } from 'lucide-react';

interface SafeImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  style?: CSSProperties;
  fallbackLabel?: string;
  loading?: 'lazy' | 'eager';
  fetchPriority?: 'high' | 'low' | 'auto';
}

export function SafeImage({
  src,
  alt,
  className = 'w-full h-full object-cover',
  style,
  fallbackLabel,
  loading = 'lazy',
  fetchPriority,
}: SafeImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        role="img"
        aria-label={alt}
        style={style}
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-slate-100 to-slate-200 text-slate-400 text-center overflow-hidden ${
          fallbackLabel ? 'p-2' : 'p-1'
        } ${className}`}
      >
        <Package
          className={
            fallbackLabel
              ? 'w-7 h-7 mb-1 opacity-60 shrink-0'
              : 'w-1/2 h-1/2 max-w-8 max-h-8 min-w-3.5 min-h-3.5 opacity-60 shrink-0'
          }
        />
        {fallbackLabel && (
          <span className="text-xs font-medium text-slate-500 line-clamp-2">{fallbackLabel}</span>
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      fetchPriority={fetchPriority}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      style={style}
      className={className}
    />
  );
}
