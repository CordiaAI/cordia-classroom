import { isCardImage } from '../lib/cardImages';

// A flashcard's picture wherever a card or its question shows: a photo, or a visual Cordia drew, which has a light
// and a dark drawing (the dark one shows in dark mode). Sits on the card's glass in the "things on glass" frame (--glass-inner): flatter than a control, since it isn't clickable, and no border.
// size: 'card' (a card face), 'question' (Learn and Quiz), 'thumb' (editing), 'print'.
export default function CardPicture({ src, dark = '', alt = '', size = 'card', className = '' }) {
  if (!isCardImage(src)) return null;
  const hasDark = isCardImage(dark);
  return (
    <span className={`card-pic card-pic--${size}${hasDark ? ' has-dark' : ''}${className ? ` ${className}` : ''}`}>
      <img className="card-pic-light" src={src} alt={alt} loading={size === 'print' ? 'eager' : 'lazy'} decoding="async" />
      {hasDark && <img className="card-pic-dark" src={dark} alt={alt} loading="lazy" decoding="async" />}
      <style jsx global>{`
        .card-pic { display: inline-grid; max-width: 100%; border-radius: var(--r-input); overflow: hidden; background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); }
        .card-pic img { display: block; max-width: 100%; height: auto; object-fit: contain; }
        .card-pic--card img { max-height: 180px; }
        .card-pic--question { justify-self: start; margin: 4px 0 12px; }
        .card-pic--question img { max-height: 220px; }
        .card-pic--thumb { width: 64px; height: 48px; }
        .card-pic--thumb img { width: 100%; height: 100%; object-fit: cover; }
        .card-pic--print { display: block; margin: 4px 0 8px; box-shadow: none; background: none; }
        .card-pic--print img { max-height: 1.8in; }
        .card-pic-dark { display: none !important; }
        [data-theme='dark'] .card-pic.has-dark .card-pic-light { display: none !important; }
        [data-theme='dark'] .card-pic.has-dark .card-pic-dark { display: block !important; }
        @media print { .card-pic .card-pic-light { display: block !important; } .card-pic .card-pic-dark { display: none !important; } }
      `}</style>
    </span>
  );
}
