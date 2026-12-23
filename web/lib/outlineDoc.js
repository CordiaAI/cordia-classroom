// A guide's Outline as an editable page. The text format is the one lib/formatters.js
// parseStudyNotes reads and lib/server/guideNotes.mjs writes:
//   > overview            -> <p class="oe-overview">
//   ## Heading            -> <h2>
//   - point               -> <li>
//     - detail            -> nested <li>
// with **bold** for key terms. Anything else a student types (a plain line) is saved as a point.

const escapeHtml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inlineHtml = text => escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

export function outlineToHtml(text) {
  const html = [];
  let list = null; // { items: [{ text, sub: [] }] }
  const closeList = () => {
    if (!list) return;
    html.push(`<ul>${list.items.map(item => `<li>${inlineHtml(item.text)}${item.sub.length ? `<ul>${item.sub.map(sub => `<li>${inlineHtml(sub)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>`);
    list = null;
  };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('> ')) { closeList(); html.push(`<p class="oe-overview">${inlineHtml(line.slice(2).trim())}</p>`); }
    else if (line.startsWith('## ')) { closeList(); html.push(`<h2>${inlineHtml(line.slice(3).trim())}</h2>`); }
    else {
      const point = line.startsWith('- ') ? line.slice(2).trim() : line;
      list = list || { items: [] };
      const last = list.items[list.items.length - 1];
      if (/^(\s{2,}|\t)- /.test(raw) && last) last.sub.push(point);
      else list.items.push({ text: point, sub: [] });
    }
  }
  closeList();
  return html.join('');
}

// Blocks -> outline text. A block is { kind: 'overview' | 'heading' | 'point' | 'detail', text }.
export function blocksToOutline(blocks) {
  const lines = [];
  for (const block of blocks) {
    const text = String(block.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (block.kind === 'overview') lines.push(`> ${text}`);
    else if (block.kind === 'heading') lines.push(`## ${text}`);
    else if (block.kind === 'detail') lines.push(`  - ${text}`);
    else lines.push(`- ${text}`);
  }
  return lines.join('\n');
}

// The text of one element with <strong>/<b> written back as **bold**, leaving out nested lists.
function inlineText(node) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) out += child.nodeValue;
    else if (child.nodeType === 1) {
      const tag = child.tagName;
      if (tag === 'UL' || tag === 'OL') continue;
      if (tag === 'BR') { out += ' '; continue; }
      const inner = inlineText(child);
      out += (tag === 'STRONG' || tag === 'B') && inner.trim() ? `**${inner.trim()}**` : inner;
    }
  }
  return out;
}

// What an edited page (or an old note's HTML) says, as blocks. Images and figures are skipped.
export function blocksFromDom(root) {
  const blocks = [];
  const listItems = (list, depth) => {
    for (const item of list.children) {
      // Browsers indent a point by putting a list straight inside the list, not inside the point above it.
      if (item.tagName === 'UL' || item.tagName === 'OL') { listItems(item, depth + 1); continue; }
      if (item.tagName !== 'LI') continue;
      blocks.push({ kind: depth ? 'detail' : 'point', text: inlineText(item) });
      for (const nested of item.children) if (nested.tagName === 'UL' || nested.tagName === 'OL') listItems(nested, depth + 1);
    }
  };
  for (const node of root.childNodes) {
    if (node.nodeType === 3) { blocks.push({ kind: 'point', text: node.nodeValue }); continue; }
    if (node.nodeType !== 1) continue;
    const tag = node.tagName;
    if (tag === 'UL' || tag === 'OL') listItems(node, 0);
    else if (/^H[1-6]$/.test(tag)) blocks.push({ kind: 'heading', level: Number(tag[1]), text: inlineText(node) });
    else if (tag === 'P' && node.classList?.contains('oe-overview')) blocks.push({ kind: 'overview', text: inlineText(node) });
    else if (tag === 'FIGURE' || tag === 'IMG') continue;
    else if (tag === 'DIV' && node.querySelector?.('ul,ol,h1,h2,h3,p')) blocks.push(...blocksFromDom(node));
    else blocks.push({ kind: 'point', text: inlineText(node) });
  }
  return blocks;
}

const plain = text => String(text || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

// Notes with more than one heading level (a lecture's outline: # title, ## I., ### A.) keep their
// shape: a heading that only repeats the title is dropped, the top level stays a section, and a
// deeper heading becomes a bold point with what follows it nested under it.
export function shapeBlocks(blocks, { title = '' } = {}) {
  let list = blocks.filter(block => plain(block.text));
  const first = list[0];
  if (title && first?.kind === 'heading') {
    const lone = first.level === 1 && list.filter(block => block.kind === 'heading' && block.level === 1).length === 1;
    if (lone || plain(first.text).toLowerCase() === plain(title).toLowerCase()) list = list.slice(1);
  }
  const levels = [...new Set(list.filter(block => block.kind === 'heading').map(block => block.level || 2))];
  if (levels.length < 2) return list;
  const top = Math.min(...levels);
  let nested = false;
  return list.map(block => {
    if (block.kind === 'heading') {
      nested = (block.level || 2) > top;
      return nested ? { kind: 'point', text: `**${plain(block.text)}**` } : block;
    }
    return nested && block.kind === 'point' ? { ...block, kind: 'detail' } : block;
  });
}

// `levels: false` is the old reading (every heading a section), kept to recognise notes it moved.
export const domToOutline = (root, { title = '', levels = true } = {}) => {
  const blocks = blocksFromDom(root);
  return blocksToOutline(levels ? shapeBlocks(blocks, { title }) : blocks);
};

// Nesting on the page itself, for a selection of <li>s: a point goes under the one above it, a detail comes back out.
// (The browser's own indent leaves inline colours behind and can go deeper than the two levels an outline keeps.)
const isNested = point => Boolean(point.parentElement?.parentElement?.closest('li'));
const subList = point => {
  const own = [...point.children].find(child => child.tagName === 'UL' || child.tagName === 'OL');
  return own || point.appendChild(point.ownerDocument.createElement('ul'));
};
export function nestPoints(points) {
  let moved = false;
  for (const point of points) {
    const above = point.previousElementSibling;
    if (isNested(point) || above?.tagName !== 'LI') continue;
    const list = subList(above);
    const own = [...point.children].find(child => child.tagName === 'UL' || child.tagName === 'OL');
    list.append(point, ...(own ? own.children : []));
    own?.remove();
    moved = true;
  }
  return moved;
}
export function unnestPoints(points) {
  let moved = false;
  for (const point of [...points].reverse()) {
    if (!isNested(point)) continue;
    const list = point.parentElement;
    const parent = list.closest('li');
    const after = [...list.children].slice([...list.children].indexOf(point) + 1);
    if (after.length) subList(point).append(...after); // what followed it stays under it
    parent.after(point);
    if (!list.children.length) list.remove();
    moved = true;
  }
  return moved;
}
