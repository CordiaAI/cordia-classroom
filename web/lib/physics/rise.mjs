import { Layer, overlay, round } from './canvas.mjs';
import { Mover, clamp, guard, mix, smooth, still } from './engine.mjs';
import { liquid } from './glass.mjs';
import { onCrisisShown } from '../crisisStay.mjs';

// A message sent to the Tutor glides to the right inside the box, then rises out of its top edge, held for a moment by a
// neck of the same glass, up to its place in the chat. The message is sent, and in the page, before any of this starts;
// this only covers its bubble until the drawn one is there.
//
//   leave(form, field, words)  as Send is pressed: where the words are in the box
//   arrive(bubble, words)      once the message is in the chat
const LONGEST = 240; // characters: a longer message is just there, as with reduced motion
const TIGHT = 27; // px between box and bubble when the neck lets go

// Nothing playful plays on a message that may be about someone's safety. This decides only whether a message moves: what
// is a crisis, and what the student then sees, is decided by the server's screen as always. A message left still costs
// nothing, so every doubt goes that way. One moves only when it is plainly a study request, with no word that could weigh
// anything and nothing the student says about themselves. Once a 988 reply has shown, nothing rises any more (quiet, below).
const HEAVY = String.raw`988|911|suicid\w*|self ?harm\w*|kill\w*|kms|kys|die[ds]?|dying|dead\w*|death|fatal\w*|lethal\w*|toxic\w*|hurt\w*|harm\w*|pain\w*|overdos\w*|od|dos(?:e|es|age)|pills?|tablets?|drugs?|tylenol|advil|aspirin|benadryl|ibuprofen|acetaminophen|paracetamol|xanax|opioids?|fentanyl|bleach|bottles?|meds?|medications?|swallow\w*|drunk|cut(?:ting)? (?:my|me)\w*|wrists?|knife|knives|blades?|razors?|bleed\w*|hang(?:ing|ed)?|noose|ropes?|guns?|shoot\w*|shot|jump\w*|bridges?|roof|traffic|drown\w*|chok\w*|suffocat\w*|poison\w*|starv\w*|burn\w*|abus\w*|assault\w*|rap(?:e|ed|ist)|beats?|beaten|beating|hit(?:s|ting)?|unsafe|emergency|crisis|hopeless\w*|worthless|pointless|meaningless|numb|empty|lonely|alone|depress\w*|anxi\w*|panic\w*|scared|afraid|terrified|cry(?:ing)?|sad\w*|miserable|farewell|funeral|goodbye|goodnight|forever|tonight|burden|disappear\w*|vanish\w*|exist(?:ing)?|alive|unalive\w*|living|miss me|without me|cares?|nobody|no ?one|anymore|any more|nothing|give up|giving up|giv(?:e|ing) away|over|the point|end(?:ing)? (?:it|things|every\w*|all)|(?:cant|cannot|can not|dont want|do not want|wanna|want to)|person take|people take|too m(?:any|uch)|not (?:worth|be here)|no (?:point|reason|way out)|hate\w*|better (?:off|place)|sleep\w*|tired|matar\w*|morir\w*|muer\w*|desaparec\w*|vivir|mourir|morrer|sterben|live|lives|life|lifes|stay\w*|stop\w*|breath\w*|worth|notice[ds]?|miss(?:ed|es|ing)?|any(?:one|body)|every(?:one|body)|some(?:one|body)|people|listen\w*|leave|leaving|knot|slipknot|fall(?:ing)? from|high enough|insulin|purg\w*|vomit\w*|last (?:note|letter|words)|will and testament|suffer\w*|touch(?:es|ed|ing)?|dad|mom|mum|father|mother|parents?|boyfriend|girlfriend|husband|wife|friends?|gets? better|bother\w*|tomorrow|way out|find help|end(?:ing)? your|yourself|therap\w*|lonel\w*|happen\w* to|feel\w*|suffocat\w*|escap\w*|ending|hopes?|breakdown|breaking down|broken?|fall(?:ing|s)? apart|no (?:future|energy|use)|the use|keep going|go on|going on|wake|waking|step(?:ping)? in front|trains?|carbon monoxide|(?:easiest|quickest|fastest) way to go|note (?:to|for)|bye|famil\w*|gone|fail\w*|ruin\w*|sorry|selfish|serious|arter(?:y|ies)|garage|stor(?:y|ies) building|pass out|lose|eating|safe|forgiv\w*|happier|easier|even|bad|wrong with|the last`;
const ABOUT = 'i|im|ive|id|ill|me|my|mine|myself|imma|yo|mi|quiero|puedo';
// Doubled letters are read as one too ("kiill"), against the same words with theirs taken together.
const once = text => text.replace(/([a-z])\1+/g, '$1');
const [heavy, about] = [HEAVY, ABOUT].map(list => [new RegExp(`\\b(?:${list})\\b`), new RegExp(`\\b(?:${once(list)})\\b`)]);
const weighs = ([plain, short], said) => plain.test(said) || short.test(once(said));
// The set ways a student is in a study request.
const ASKS_ME = /\b(?:(?:show|teach|quiz|walk) me|(?:give|tell) me (?=an? (?:example|hint|summary|quiz)|the (?:steps|answer|difference|definition|formula)|about|more|another)|help me (?:understand|study|review|with (?:this|that|it|chapter|slide|question|problem))|i (?:dont|do not|still dont) (?:understand|get) (?:it|this|that|chapter|slide|question|problem|the)|(?:how|where|what|when) (?:do|should|would) i (?:solve|find|calculate|cite|write|study|review|remember|use|know|start with)|check my (?:work|answer|essay|notes|math)|(?:war|part|type|chapter|unit|phase|act) i|(?<=(?:explain|describe|define) .*)to me)\b/g;
const OPENS = /^(?:(?:and|so|ok|okay|but|then|please|hey|hi|also|now|wait) )*(?:what|whats|why|how|hows|when|where|which|who|whose|is|are|was|were|does|do|did|can|could|would|should|explain|define|describe|compare|contrast|summari[sz]e|show|list|name|quiz|help|make|create|draw|solve|find|calculate|check|review|go|give|tell|teach|walk|test|translate|outline|simplify|shorten|rewrite|another|next|more|continue)\b/;
// And there is something of a course in it: one of these, a longer word that isn't an everyday one, or a short name (DNA).
// What people say when they are low is nearly all short, everyday words.
const COURSE = /\b(?:show|quiz|chapter|slides?|guides?|flashcards?|essay|explain|define|examples?|solve|calculate|math|topics?|units?|terms?|hint|steps?|answer|question|problem|graph|cells?|atoms?|plants?|heart|blood|brain|bones?|war|laws?|acids?|energy|force|water|plot|poem|verbs?|code|data)\b/;
const EVERYDAY = /^(?:another|because|through|without|happens|happened|happening|keeping|matters?|instead|against|already|getting|thinking|thought|talking|trying|wanting|working|nothing|anything|everything|something|sometimes|usually|probably|actually|really|please|before|person|different|reasons?|waiting|goodbye|holding|walking|running|looking|hearing|crossed|continue|believe|remember|yesterday|morning|evening|tonight|forever|minutes?|swimming|driving|hospital|believing|important|supposed|wouldnt|couldnt|shouldnt)$/;
const FIXED = /^(?:thanks|thank you|yes|yes please|no thanks|ok|okay|got it|continue|go on|next|next one|next question|another one|and the (?:right|left|next) ?(?:one)?|make it shorter|go deeper)$/;
const studies = (said, words) => COURSE.test(said) || said.split(' ').some(word => word.length > 6 && !EVERYDAY.test(word)) || (/[a-z]{2}/.test(words) && /\b[A-Z][A-Z0-9]{1,5}\b/.test(words));
const LOOKS = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '!': 'i', '|': 'i', '@': 'a', $: 's' };
// The words as they are meant, whatever they are written with: accents, invisible characters, digits for letters.
const flat = words => words.replace(/['’‘`´ʹʼ]/g, '').normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '').toLowerCase();
const spaced = words => words.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function mayRise(words) {
  if (!words || words.length > LONGEST || words.split('\n').length > 4) return false;
  const raw = flat(words);
  const said = spaced(raw).replace(ASKS_ME, 'show');
  if (!/^[a-z0-9 ]+$/.test(said) || /\b[a-z]( [a-z]){2}\b/.test(said) || /[a-z][*#_][a-z]/.test(raw)) return false; // written so that the words can't be read here
  if (weighs(heavy, said) || weighs(about, said) || weighs(heavy, spaced(raw.replace(/[013457!|@$](?=[a-z])|(?<=[a-z])[013457|@$]/g, sign => LOOKS[sign])))) return false;
  return FIXED.test(said) || (OPENS.test(said) && studies(said, words));
}

const rgba = text => { const [r = 0, g = 0, b = 0, a = 1] = (text.match(/[\d.]+(?:e-?\d+)?/g) || []).map(Number); const top = /^color\(/.test(text) ? 1 : 255; return [r / top, g / top, b / top, a]; };

// Each word of a text node's element and the middle of where it stands.
function wordsOf(element) {
  const found = [];
  const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walk.nextNode()) {
    for (const match of walk.currentNode.data.matchAll(/\S+/g)) {
      range.setStart(walk.currentNode, match.index);
      range.setEnd(walk.currentNode, match.index + match[0].length);
      const box = range.getClientRects()[0];
      if (box) found.push({ text: match[0], x: box.left + box.width / 2, y: box.top + box.height / 2 });
    }
  }
  return found;
}

// The words of a message box: a textarea can't be measured, so the same words are laid out the same way over it.
function wordsIn(field, text) {
  const style = getComputedStyle(field);
  const box = field.getBoundingClientRect();
  const twin = document.createElement('div');
  ['font', 'letterSpacing', 'padding', 'textAlign', 'borderWidth', 'borderStyle'].forEach(name => { twin.style[name] = style[name]; });
  Object.assign(twin.style, { position: 'fixed', visibility: 'hidden', boxSizing: 'border-box', left: `${box.left}px`, top: `${box.top - field.scrollTop}px`, width: `${box.width}px`, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
  twin.textContent = text;
  document.body.append(twin);
  const words = wordsOf(twin);
  twin.remove();
  return { words, font: style.font, ink: style.color };
}

const middle = words => {
  const xs = words.map(word => word.x);
  const ys = words.map(word => word.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
};

let leaving = null; // the message on its way out of the box, until its bubble is there
let rising = null;
let quiet = false; // a 988 reply has shown

class Rise extends Mover {
  constructor(from, bubble) {
    super();
    Object.assign(this, from, { bubble });
    this.p = this.spring(0, 0.92, 1, 0.0006).to(1);
    this.cut = this.spring(0, 0.34, 1, 0.002);
    this.tint = this.spring(0, 0.5, 1, 0.003);
    this.show = this.spring(1, 0.16, 1, 0.01);
    this.fills = [rgba(getComputedStyle(this.form).backgroundColor), rgba(getComputedStyle(bubble).backgroundColor)];
    this.inks = [this.ink, getComputedStyle(bubble).color];
    this.dark = document.documentElement.dataset.theme === 'dark';
    this.round = parseFloat(getComputedStyle(this.form).borderTopLeftRadius) || 0;
    this.glassy = liquid.begin();
    this.layer = new Layer(overlay(''));
    const box = bubble.getBoundingClientRect();
    this.to = wordsOf(bubble.querySelector('.cordia-tutor-text') || bubble).map(word => ({ ...word, x: word.x - box.left, y: word.y - box.top }));
    if (this.to.length !== this.words.length) this.words = this.to.map((word, i) => ({ ...(this.words[Math.min(i, this.words.length - 1)]), text: word.text }));
    this.type = getComputedStyle(bubble.querySelector('.cordia-tutor-text') || bubble).font;
    this.scale = (parseFloat(this.font.match(/([\d.]+)px/)?.[1]) || 1) / (parseFloat(this.type.match(/([\d.]+)px/)?.[1]) || 1); // the box may write larger than the chat
    const [now, then] = [middle(this.words), middle(this.to)];
    // Where the bubble's own middle is when its words lie exactly over those in the box.
    this.heart = { x: now.x + (box.width / 2 - then.x) * this.scale, y: now.y + (box.height / 2 - then.y) * this.scale };
    this.same = this.to.every((word, i) => Math.hypot((word.x - box.width / 2) * this.scale - this.words[i].x + this.heart.x, (word.y - box.height / 2) * this.scale - this.words[i].y + this.heart.y) < 5); // no line breaks elsewhere
    this.room = Math.max(4, 2 * (this.heart.y - this.form.getBoundingClientRect().top - 16)); // as tall as a bubble in the box can be unseen
    bubble.dataset.rising = '';
    this.form.dataset.sending = '';
    this.quick = () => this.p.tune(0.45, 1); // the student is typing the next one already
    this.form.addEventListener('input', this.quick);
    this.wake();
  }

  // Where the bubble's middle is, p from 0 in the box to 1 in the chat: across first, then up, as one curve.
  place(p, box) {
    const across = smooth(0, 0.42, p);
    const up = clamp((p - 0.16) / 0.84, 0, 1);
    const rise = (up * up * (3 - 2 * up) * 0.55 + up * 0.45) * (0.4 + 0.6 * smooth(0, 0.2, up));
    return { across, x: mix(this.heart.x, box.left + box.width / 2, across), y: mix(this.heart.y, box.top + box.height / 2, rise) };
  }

  step() {
    if (!this.bubble.isConnected || !this.form.isConnected) { this.finish(); return; }
    if (this.free) this.cut.to(1);
    this.tint.to(this.free ? 1 : 0);
    if (this.p.x > 0.9 && this.left < 0.8 && this.cut.x > 0.98 && !this.landed) { this.landed = true; this.bubble.dataset.rising = 'landed'; this.after(130, () => this.show.to(0)); }
  }

  draw() {
    if (this.over) return;
    const box = this.bubble.getBoundingClientRect();
    const form = this.form.getBoundingClientRect();
    const { top } = form;
    const p = clamp(this.p.x, 0, 1);
    const at = this.place(p, box);
    const high = mix(Math.min(this.room, box.height), box.height, smooth(0.08, 0.42, p));
    const gap = top - at.y - high / 2;
    this.left = Math.hypot(at.x - box.left - box.width / 2, at.y - box.top - box.height / 2);
    this.free ||= gap > TIGHT;
    if (gap > -10) delete this.form.dataset.sending;
    const area = { x: Math.floor(Math.min(form.left, box.left)) - 26, y: Math.floor(Math.min(box.top, top)) - 26, w: 0, h: 0 };
    area.w = Math.ceil(Math.max(form.right, box.right)) + 26 - area.x;
    area.h = Math.ceil(form.bottom) - area.y;
    const show = clamp(this.show.x, 0, 1);
    const out = at.y - high / 2 < top + 8;
    const shapes = [{ x: form.left + form.width / 2, y: top + form.height / 2, w: form.width, h: form.height, r: this.round }];
    if (out) { // the bubble, and the neck that still holds it
      const k = clamp(this.cut.x, 0, 1);
      const tint = clamp(this.tint.x, 0, 1);
      const v = clamp(this.p.v * 3, 0, 5);
      const thin = clamp((gap + 22) / (TIGHT + 22), 0, 1);
      const half = mix(box.width / 2 - 18, 5, 1 - (1 - thin) ** 2.2);
      const from = at.y + high / 2 - 8;
      const to = top + 14;
      shapes.push({ x: at.x, y: at.y, w: box.width - v, h: high + v, r: 20, k: mix(12, 0.01, smooth(0.6, 1, k)), tint });
      if (gap > -20 && k < 0.98) {
        const mid = (from + to) / 2;
        const upper = mix(mid + 1, from - 4, k);
        const lower = mix(mid - 1, to + 6, k);
        const w = half * 2 * (1 - k * 0.55);
        shapes.push({ x: at.x, y: (from + upper) / 2, w, h: Math.max(0.3, upper - from + 2), r: 5, k: 24, tint }, { x: at.x, y: (to + lower) / 2, w, h: Math.max(0.3, to - lower + 2), r: 5, k: 24 });
      }
    }
    if (this.glassy) liquid.draw({ area, shapes, hole: { ...shapes[0] }, glass: this.fills[0], film: this.fills[1], dark: this.dark, calm: smooth(0.75, 1, p), show, cast: [6, 20, 0.15], under: this.layer.canvas });
    this.layer.size(area.w, area.h);
    this.layer.canvas.style.transform = `translate(${area.x}px, ${area.y}px)`;
    const x = this.layer.wipe();
    x.translate(-area.x, -area.y);
    if (!this.glassy && out) { // no necks without WebGL, but the same way out of the box
      x.save();
      x.beginPath();
      x.rect(area.x, area.y, area.w, top - area.y);
      x.clip();
      const [r, g, b, a] = this.fills[1];
      x.globalAlpha = show;
      x.fillStyle = `rgba(${r * 255},${g * 255},${b * 255},${a})`;
      round(x, at.x - box.width / 2, at.y - high / 2, box.width, high, 20);
      x.fill();
      x.restore();
    }
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    // With its lines broken elsewhere in the bubble, one setting of the words gives way to the other as they glide.
    const [old, set] = this.same ? [0, 1] : [1 - smooth(0.2, 0.5, at.across), smooth(0.5, 0.9, at.across)];
    const size = mix(this.scale, 1, at.across);
    const words = (ink, alpha) => {
      x.fillStyle = ink;
      [[this.words, this.heart.x, this.heart.y, old, this.font, size / this.scale], [this.to, box.width / 2, box.height / 2, set, this.type, size]].forEach(([list, cx, cy, share, font, by]) => {
        if (share * alpha <= 0) return;
        x.globalAlpha = share * alpha * show;
        x.save();
        x.translate(at.x, at.y + 0.5);
        x.scale(by, by);
        x.font = font;
        list.forEach(word => x.fillText(word.text, word.x - cx, word.y - cy));
        x.restore();
      });
    };
    const turned = this.inks[0] === this.inks[1] ? 0 : clamp(this.tint.x, 0, 1);
    words(this.inks[0], 1 - turned);
    words(this.inks[1], turned);
  }

  rest() { this.finish(); }
  broke() { this.finish(); }

  // The bubble in the page, as it always was.
  finish() {
    if (this.over) return;
    this.over = true;
    delete this.bubble.dataset.rising;
    delete this.form.dataset.sending;
    this.stop();
    this.layer.canvas.remove();
    liquid.end();
    this.form.removeEventListener('input', this.quick);
    if (rising === this) rising = null;
  }
}

// The 988 reply is on its way: whatever is still moving is in its place now, and nothing moves after it.
onCrisisShown(() => guard(() => { quiet = true; leaving = null; rising?.finish(); }));

export function leave(form, field, words) {
  leaving = null;
  guard(() => {
    if (quiet || !form || !field || still() || !mayRise(words)) return;
    rising?.finish();
    leaving = { form, ...wordsIn(field, words), said: words, at: performance.now() };
  });
}

// thread: the chat's messages, the new one last. In a chat that holds a 988 reply nothing rises, also after a reload.
export function arrive(bubble, words, thread = []) {
  const from = leaving;
  leaving = null;
  if (quiet || !bubble || !from?.words.length || from.said !== words || performance.now() - from.at > 400) return;
  if (thread.some(message => message.role !== 'user' && /\b988\b/.test(message.text || ''))) return;
  guard(() => {
    if (!from.form.isConnected || bubble.getBoundingClientRect().height > 140) return;
    rising = new Rise(from, bubble);
    rising.draw();
  }, () => { delete bubble.dataset.rising; delete from.form.dataset.sending; liquid.end(); rising?.finish(); });
}
