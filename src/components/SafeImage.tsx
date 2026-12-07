import { useState } from 'react';
import { Disc3 } from 'lucide-react';

interface SafeImageProps {
  src: string;
  alt: string;
  className?: string;
}

export function SafeImage({ src, alt, className = '' }: SafeImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;

  if (failed || !src) {
    return (
      <div
        role="img"
        aria-label={alt}
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#1C232B] via-[#2D3844] to-[#11151A] text-[#CBD5E1] select-none ${className}`}
      >
        <Disc3 className="w-7 h-7 opacity-60 mb-1.5" aria-hidden="true" />
        <span className="text-[11px] font-medium px-2 text-center truncate max-w-full opacity-80">
          {alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
      className={className}
    />
  );
}
