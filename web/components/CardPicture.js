import { isCardImage } from '../lib/cardImages';

// A flashcard's picture wherever a card or its question shows: a photo, or a visual Cordia drew, which has a light
// and a dark drawing (the dark one shows in dark mode). Sits on the card's glass in the "things on glass" frame (--glass-inner): flatter than a control, since it isn't clickable, and no border.
// size: 'card' (a card face), 'question' (Learn and Quiz), 'row' (a card being edited), 'preview' (Make a visual and
// the enlarged picture), 'thumb', 'print'.
// A drawing (an SVG) has a shape but no size of its own, so it is drawn to the frame's width (is-drawing): left to
// size itself, an <img> of it is 0px wide and shows nothing. Photos keep their own size.
export default function CardPicture({ src, dark = '', alt = '', size = 'card', className = '' }) {
  if (!isCardImage(src)) return null;
  const hasDark = isCardImage(dark);
  const drawing = /\.svg(?:[?#]|$)/i.test(src);
  return (
    <span className={`card-pic card-pic--${size}${hasDark ? ' has-dark' : ''}${drawing ? ' is-drawing' : ''}${className ? ` ${className}` : ''}`}>
      <img className="card-pic-light" src={src} alt={alt} loading={size === 'print' ? 'eager' : 'lazy'} decoding="async" />
      {hasDark && <img className="card-pic-dark" src={dark} alt={alt} loading="lazy" decoding="async" />}
      <style jsx global>{`
        .card-pic { display: inline-grid; max-width: 100%; border-radius: var(--r-input); overflow: hidden; background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); }
        .card-pic img { display: block; max-width: 100%; height: auto; object-fit: contain; }
        .card-pic--card img { max-height: 180px; }
        .card-pic--question { justify-self: start; margin: 4px 0 12px; }
        .card-pic--question img { max-height: 220px; }
        .card-pic.is-drawing { display: grid; width: 100%; }
        .card-pic.is-drawing img { width: 100%; }
        .card-pic--card.is-drawing { width: min(100%, 420px); }
        .card-pic--question.is-drawing { width: min(100%, 520px); }
        .card-pic--preview { justify-self: center; }
        .card-pic--preview img { max-height: min(56vh, 460px); }
        .card-pic--preview.is-drawing { justify-self: stretch; }
        .card-pic--thumb { width: 64px; height: 48px; }
        .card-pic--thumb img { width: 100%; height: 100%; object-fit: cover; }
        .card-pic--row { display: grid; width: 100%; height: 100%; }
        .card-pic--row img { width: 100%; height: 100%; object-fit: contain; }
        .card-pic--print.is-drawing { width: min(100%, 4in); }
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
