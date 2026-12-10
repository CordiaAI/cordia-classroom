// The Undo chip's label on screen, when the whole of it does not fit: cut in the MIDDLE of the item's name, so its
// start and its end both show ("Undo Spare g…de 1"). Two items that differ only at the end ("Spare guide 0" and
// "Spare guide 1") never look the same (F3 review of 78559896, M-3). The button's accessible name and title are the
// whole label; this is only what is drawn.
//
// label: the whole label; keep: the part never cut (its start, "Undo "); fits(text): does text fit the room (the
// caller measures the drawn width). Returns the longest cut that fits, keeping a little more of the start than the
// end, and always at least the name's last character.
export function middleCut(label, fits, keep = '') {
  const text = String(label);
  if (fits(text)) return text;
  const head = keep && text.startsWith(keep) ? keep : '';
  const name = text.slice(head.length);
  const chars = [...name];
  const make = n => {
    const tail = Math.max(1, Math.floor(n * 0.45));
    const start = Math.max(0, n - tail);
    return `${head}${chars.slice(0, start).join('').trimEnd()}…${chars.slice(chars.length - tail).join('').trimStart()}`;
  };
  // The most characters of the name that fit, between the last one alone and all but one.
  let low = 1;
  let high = Math.max(1, chars.length - 1);
  if (!fits(make(low))) return make(low);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(make(mid))) low = mid; else high = mid - 1;
  }
  return make(low);
}
