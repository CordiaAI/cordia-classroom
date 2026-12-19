// Which picture URLs a flashcard may show (pure, for the pages and tests).
// Only photos Cordia stored, visuals Cordia drew (the "visuals" bucket's checked SVG files, shown through <img>,
// where scripts never run), or the inline images older cards carry, are shown on a card.
export function isCardImage(url) {
  const value = String(url || '');
  return /^https:\/\/[a-z0-9.-]+\/storage\/v1\/object\/public\/card-images\/[a-z0-9-]+\/[a-z0-9-]+\.(jpg|png|webp|gif)$/i.test(value)
    || /^https:\/\/[a-z0-9.-]+\/storage\/v1\/object\/public\/visuals\/[0-9a-f]{2}\/[0-9a-f]{64}\/[0-9]\.svg$/i.test(value)
    || /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value);
}
