import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { catalogueAssetUrl } from '@/lib/tcgdex';

interface CardImageProps {
  imageBase: string | null;
  alt: string;
  size?: 'low' | 'high';
  className?: string;
  eager?: boolean;
}

/** Official catalogue card image with a clean fallback when the image is missing. */
export default function CardImage({ imageBase, alt, size = 'low', className = '', eager = false }: CardImageProps) {
  const [failed, setFailed] = useState(false);
  const [useHighFallback, setUseHighFallback] = useState(false);
  const effectiveSize = useHighFallback ? 'high' : size;
  const src = catalogueAssetUrl(imageBase, effectiveSize);

  useEffect(() => {
    setFailed(false);
    setUseHighFallback(false);
  }, [imageBase, size]);

  const baseClass = `aspect-[63/88] w-full overflow-hidden rounded-lg bg-ink-800 ${className}`;

  if (!src || failed) {
    return (
      <div className={`${baseClass} flex flex-col items-center justify-center gap-2 border border-ink-700 text-ink-400`} data-testid="card-image-unavailable">
        <ImageOff size={22} />
        <span className="px-2 text-center text-[10px] font-medium uppercase tracking-wider">Image unavailable</span>
      </div>
    );
  }

  return (
    <div className={baseClass}>
      <img
        src={src}
        alt={alt}
        className="h-full w-full object-cover"
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        onError={() => {
          if (effectiveSize === 'low') setUseHighFallback(true);
          else setFailed(true);
        }}
      />
    </div>
  );
}
