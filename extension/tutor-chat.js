// Cordia Tutor chat in the side panel: readable answers, the live Cordia loader,
// maximize/minimize, and the conversation sent with each question so Cordia remembers it.
(function () {
  const SVG = 'http://www.w3.org/2000/svg';
  const LOGO = 'cordia-classroom-logo.png';
  // Centerline of the Cordia infinity stroke (same trace as the Classroom loader).
  const TRACE = [[95, 240], [50, 175], [22, 119], [50, 74], [80, 66], [110, 79], [170, 117], [230, 160], [275, 190],
    [320, 221], [380, 248], [410, 250], [440, 226], [470, 149], [445, 96], [410, 98], [350, 132], [320, 153],
    [275, 190], [230, 223], [170, 275], [135, 297]];
  const DURATION = 4.2;
  let loaderId = 0;

  function smoothPath(points) {
    let d = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 0; i < points.length - 1; i += 1) {
      const [p0, p1, p2, p3] = [points[i - 1] || points[i], points[i], points[i + 1], points[i + 2] || points[i + 1]];
      d += ` C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)} ${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(1)} `
        + `${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)} ${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(1)} ${p2[0]} ${p2[1]}`;
    }
    return d;
  }
  const PATH = smoothPath(TRACE);

  function svg(tag, attrs = {}, children = []) {
    const node = document.createElementNS(SVG, tag);
    Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
    children.forEach(child => node.appendChild(child));
    return node;
  }

  // Liquid bubbles ride the infinity mark and merge back in while a light wave travels through it.
  function loader() {
    const id = `cordia-loader-${loaderId += 1}`;
    const matrix = values => svg('feColorMatrix', { values });
    const bubbles = [0, 0.17, 0.34, 0.51, 0.68, 0.85].map((offset, index) => svg('circle', { r: '0', fill: '#11120f' }, [
      svg('animateMotion', { dur: `${DURATION}s`, repeatCount: 'indefinite', begin: `-${(offset * DURATION).toFixed(2)}s` }, [svg('mpath', { href: `#${id}-trace` })]),
      svg('animate', { attributeName: 'r', dur: `${DURATION}s`, begin: `-${(offset * DURATION).toFixed(2)}s`, repeatCount: 'indefinite', values: index % 2 ? '0;30;18;34;20;28;0' : '0;24;36;20;32;22;0' }),
    ]));
    return svg('svg', { viewBox: '-30 -30 572 383', class: 'tutor-loader', 'aria-hidden': 'true' }, [
      svg('defs', {}, [
        svg('path', { id: `${id}-trace`, d: PATH, pathLength: '1000' }),
        svg('filter', { id: `${id}-ink`, 'color-interpolation-filters': 'sRGB' }, [matrix('0 0 0 0 0.067  0 0 0 0 0.07  0 0 0 0 0.059  0 0 0 1 0')]),
        svg('filter', { id: `${id}-white`, 'color-interpolation-filters': 'sRGB' }, [matrix('0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0')]),
        svg('filter', { id: `${id}-goo`, x: '-20%', y: '-20%', width: '140%', height: '140%', 'color-interpolation-filters': 'sRGB' }, [
          svg('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: '9', result: 'blur' }),
          svg('feColorMatrix', { in: 'blur', values: '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 26 -11' }),
        ]),
        svg('mask', { id: `${id}-inside`, maskUnits: 'userSpaceOnUse', x: '-30', y: '-30', width: '572', height: '383' }, [
          svg('image', { href: LOGO, width: '512', height: '323', filter: `url(#${id}-white)` }),
        ]),
        svg('linearGradient', { id: `${id}-glow`, x1: '0', x2: '1' }, [
          svg('stop', { offset: '0', 'stop-color': '#fff', 'stop-opacity': '0' }),
          svg('stop', { offset: '0.5', 'stop-color': '#fff', 'stop-opacity': '0.9' }),
          svg('stop', { offset: '1', 'stop-color': '#fff', 'stop-opacity': '0' }),
        ]),
      ]),
      svg('g', { filter: `url(#${id}-goo)` }, [svg('image', { href: LOGO, width: '512', height: '323', filter: `url(#${id}-ink)` }), ...bubbles]),
      svg('image', { href: LOGO, width: '512', height: '323', filter: `url(#${id}-ink)` }),
      svg('g', { mask: `url(#${id}-inside)` }, [
        svg('use', { href: `#${id}-trace`, class: 'tutor-loader-wave', stroke: `url(#${id}-glow)` }, [
          svg('animate', { attributeName: 'stroke-dashoffset', from: '110', to: '-890', dur: `${DURATION}s`, repeatCount: 'indefinite' }),
        ]),
      ]),
    ]);
  }

  const LATEX = [
    [/\\\(|\\\)|\\\[|\\\]|\$\$?/g, ''], [/\\equiv/g, '≡'], [/\\times/g, '×'], [/\\cdot/g, '·'], [/\\div/g, '÷'],
    [/\\pmod\{([^}]*)\}/g, '(mod $1)'], [/\\(?:bmod|mod)\b/g, 'mod'], [/\\leq?\b/g, '≤'], [/\\geq?\b/g, '≥'],
    [/\\neq?\b/g, '≠'], [/\\approx/g, '≈'], [/\\pi/g, 'π'], [/\\infty/g, '∞'], [/\\(?:rightarrow|to)\b/g, '→'],
    [/\\Rightarrow/g, '⇒'], [/\\pm/g, '±'], [/\\sqrt\{([^}]*)\}/g, '√($1)'], [/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)'],
    [/\^\{?-1\}?/g, '⁻¹'], [/\^\{?2\}?/g, '²'], [/\^\{?3\}?/g, '³'], [/\\(?:text|mathrm|mathbf)\{([^}]*)\}/g, '$1'],
    [/\\([a-zA-Z]+)/g, '$1'],
  ];

  // Any math the model still writes as LaTeX becomes real symbols.
  function readableMath(text) {
    return LATEX.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
  }

  // FB2-5: safe markdown, the same rules as web/lib/tutorFormat.mjs (tests/tutor-format-extension.test.cjs checks the
  // two agree on the same answers). Bold, italics, nested lists, inline and fenced code, and http, https and mailto
  // links, built as DOM elements and text nodes only: model text is never inserted as HTML, raw HTML shows as typed,
  // images are never loaded, and every pattern is bounded.
  const CODE_SPAN = /`([^`\n]{1,500})`/g;
  const LINK = /(?<!!)\[([^[\]\n]{1,300})\]\(([^()\s]{1,2000})\)/g;
  const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
  const NEST = 2;
  const INLINE = new RegExp([
    String.raw`\*\*\*(?=\S)([^*\n]{1,500}?)(?<=\S)\*\*\*`,
    String.raw`\*\*(?=[^\s*])([^\n]{1,500}?)(?<=[^\s*])\*\*`,
    String.raw`(?<![\w*])\*(?=[^\s*])([^*\n]{1,500}?)(?<=[^\s*])\*(?![\w*])`,
    String.raw`(?<![\w_])_(?=[^\s_])([^_\n]{1,500}?)(?<=[^\s_])_(?![\w_])`,
  ].join('|'), 'g');
  const FENCE_OPEN = /^\s*```([\w+#.-]{0,30})\s*$/;
  const FENCE_CLOSE = /^\s*```\s*$/;
  const INDENTED = 2;

  function mathOutsideCode(line) {
    let out = '';
    let at = 0;
    for (const match of line.matchAll(CODE_SPAN)) {
      out += readableMath(line.slice(at, match.index)) + match[0];
      at = match.index + match[0].length;
    }
    return out + readableMath(line.slice(at));
  }

  function safeHref(url) {
    let parsed;
    try { parsed = new URL(String(url || '')); } catch { return null; }
    return LINK_SCHEMES.has(parsed.protocol) ? parsed.href : null;
  }

  function linkHost(label, href) {
    const url = new URL(href);
    const named = String(label || '').trim().toLowerCase();
    if (url.protocol === 'mailto:') {
      let address = url.pathname;
      try { address = decodeURIComponent(address); } catch { /* shown as written */ }
      // A query (cc, bcc, subject, body) or a second address is carried into the draft: the label can't hide it, so the note is
      // always the WHOLE target as written, even when the label is the first address (review 10, B-L1).
      if (url.search || /[,;]/.test(address)) return `${address}${url.search}`;
      return named === address.toLowerCase() || named === `mailto:${address.toLowerCase()}` ? '' : address;
    }
    const host = url.hostname.replace(/^www\./, '');
    const labelHost = named.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '').split(/[/?#:\s]/)[0];
    return labelHost === host ? '' : host;
  }

  function emphasis(source, parts, bold, italic, depth) {
    const plain = value => { if (value) parts.push({ text: value, bold, italic }); };
    if (depth > NEST) { plain(source); return; }
    let at = 0;
    for (const match of source.matchAll(INLINE)) {
      plain(source.slice(at, match.index));
      const [, both, strong, star, under] = match;
      if (both !== undefined) emphasis(both, parts, true, true, depth + 1);
      else if (strong !== undefined) emphasis(strong, parts, true, italic, depth + 1);
      else emphasis(star ?? under, parts, bold, true, depth + 1);
      at = match.index + match[0].length;
    }
    plain(source.slice(at));
  }

  function links(source, parts) {
    let at = 0;
    for (const match of source.matchAll(LINK)) {
      const href = safeHref(match[2]);
      if (!href) continue;
      emphasis(source.slice(at, match.index), parts, false, false, 0);
      const host = linkHost(match[1], href);
      parts.push({ text: match[1], bold: false, italic: false, href, ...(host ? { host } : {}) });
      at = match.index + match[0].length;
    }
    emphasis(source.slice(at), parts, false, false, 0);
  }

  function inlineParts(text) {
    const source = String(text || '');
    const parts = [];
    let at = 0;
    for (const match of source.matchAll(CODE_SPAN)) {
      links(source.slice(at, match.index), parts);
      parts.push({ text: match[1], bold: false, italic: false, code: true });
      at = match.index + match[0].length;
    }
    links(source.slice(at), parts);
    return parts.reduce((joined, part) => {
      const last = joined[joined.length - 1];
      const simple = value => value && !value.code && !value.href;
      if (simple(last) && simple(part) && last.bold === part.bold && last.italic === part.italic) last.text += part.text;
      else joined.push({ ...part });
      return joined;
    }, []);
  }

  // A list item that starts with "> " ("- > text", "1. > text") is a quote inside a list: it shows as a note, like a
  // top-level quote, and never prints the ">". A ">" later in the text ("x > 5", "->") is content and stays.
  const QUOTE_IN_LIST = /^>\s+(.*)$/;
  const stripQuote = value => value.replace(/^>\s+/, '');

  function indentOf(raw) {
    return raw.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length;
  }

  function parseAnswer(text) {
    const lines = String(text || '').split('\n');
    let lastClose = -1;
    lines.forEach((raw, index) => { if (FENCE_CLOSE.test(raw)) lastClose = index; });
    const blocks = [];
    let step = null;
    let fence = null;
    lines.forEach((raw, index) => {
      if (fence) {
        if (FENCE_CLOSE.test(raw)) {
          (step ? step.children : blocks).push({ type: 'code', lang: fence.lang, text: fence.lines.join('\n') });
          fence = null;
        } else {
          fence.lines.push(raw);
        }
        return;
      }
      const open = raw.match(FENCE_OPEN);
      if (open && lastClose > index) { fence = { lang: open[1], lines: [] }; return; }
      const line = mathOutsideCode(raw.trim());
      if (!line) { step = null; return; }
      const nested = indentOf(raw) >= INDENTED;
      const numbered = line.match(/^(\d{1,4})[.)]\s+(.*)$/);
      const bullet = line.match(/^[-•*+]\s+(.*)$/);
      const target = step ? step.children : blocks;
      if (numbered && !nested) {
        step = { type: 'step', number: numbered[1], title: stripQuote(numbered[2]), children: [] };
        blocks.push(step);
      } else if (numbered) {
        target.push({ type: 'numbered', number: numbered[1], text: stripQuote(numbered[2]), depth: 1 });
      } else if (line.startsWith('>')) {
        target.push({ type: 'note', text: line.replace(/^>\s?/, '') });
      } else if (bullet) {
        const quoted = bullet[1].match(QUOTE_IN_LIST);
        target.push(quoted ? { type: 'note', text: quoted[1] } : { type: 'bullet', text: bullet[1], ...(nested ? { depth: 1 } : {}) });
      } else {
        target.push({ type: step ? 'work' : 'paragraph', text: line });
      }
    });
    return blocks;
  }

  // One line's pieces as elements and text nodes.
  function inline(parent, text) {
    inlineParts(text).forEach(part => {
      if (part.code) {
        parent.appendChild(Object.assign(document.createElement('code'), { className: 'tutor-inline-code', textContent: part.text }));
        return;
      }
      if (part.href) {
        const link = document.createElement('a');
        link.href = part.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'tutor-link';
        link.textContent = part.text;
        parent.appendChild(link);
        if (part.host) parent.appendChild(Object.assign(document.createElement('span'), { className: 'tutor-link-host', textContent: ` (${part.host})` }));
        return;
      }
      let node = document.createTextNode(part.text);
      if (part.italic) { const em = document.createElement('em'); em.appendChild(node); node = em; }
      if (part.bold) { const strong = document.createElement('strong'); strong.appendChild(node); node = strong; }
      parent.appendChild(node);
    });
    return parent;
  }

  const LINE_CLASS = { paragraph: '', bullet: 'tutor-bullet', note: 'tutor-note', work: 'tutor-work', numbered: 'tutor-numbered' };

  function line(block) {
    if (block.type === 'code') {
      const pre = document.createElement('pre');
      pre.className = 'tutor-code';
      pre.appendChild(Object.assign(document.createElement('code'), { textContent: block.text }));
      return pre;
    }
    const node = document.createElement('p');
    const className = [LINE_CLASS[block.type], block.depth ? 'tutor-depth-1' : ''].filter(Boolean).join(' ');
    if (className) node.className = className;
    if (block.type === 'numbered') {
      node.appendChild(Object.assign(document.createElement('span'), { className: 'tutor-numbered-mark', textContent: `${block.number}.` }));
    }
    return inline(node, block.text);
  }

  // Bold main points, numbered steps with the work beneath, bullets and nested lists, code, links, and grey notes.
  function renderAnswer(container, text) {
    const source = String(text || '').replace(/```mermaid[\s\S]*?```/g, '\n> Open this chat in Classroom to see the diagram.\n');
    parseAnswer(source).forEach(block => {
      if (block.type !== 'step') { container.appendChild(line(block)); return; }
      const step = document.createElement('div');
      step.className = 'tutor-step';
      const number = document.createElement('span');
      number.className = 'tutor-step-number';
      number.textContent = block.number;
      const body = document.createElement('div');
      body.appendChild(inline(Object.assign(document.createElement('p'), { className: 'tutor-step-title' }), block.title));
      block.children.forEach(child => body.appendChild(line(child)));
      step.append(number, body);
      container.appendChild(step);
    });
  }

  function createChat({ messages, card, sizeButton, newChatButton }) {
    const history = [];

    function scroll() { messages.scrollTop = messages.scrollHeight; }

    function add(role, text, { remember = true } = {}) {
      messages.querySelector('.tutor-empty')?.remove();
      const bubble = document.createElement('div');
      bubble.className = `tutor-message ${role}`;
      if (role === 'assistant') renderAnswer(bubble, text);
      else bubble.textContent = text;
      messages.appendChild(bubble);
      if (remember) history.push({ role, text: String(text || '') });
      scroll();
    }

    function thinking() {
      const bubble = document.createElement('div');
      bubble.className = 'tutor-message assistant tutor-thinking';
      bubble.setAttribute('role', 'status');
      bubble.setAttribute('aria-label', 'Cordia is thinking');
      bubble.appendChild(loader());
      messages.appendChild(bubble);
      scroll();
      return () => bubble.remove();
    }

    function reset() {
      history.length = 0;
      messages.replaceChildren(Object.assign(document.createElement('p'), { className: 'tutor-empty', textContent: 'Ask for an explanation, example, or quick check.' }));
    }

    // The model can no longer hold the whole chat: say so plainly and offer a fresh one.
    function contextFull() {
      if (document.querySelector('.tutor-full')) return;
      const overlay = document.createElement('div');
      overlay.className = 'tutor-full';
      overlay.setAttribute('role', 'alertdialog');
      overlay.setAttribute('aria-labelledby', 'tutor-full-title');
      const box = document.createElement('div');
      const title = Object.assign(document.createElement('strong'), { id: 'tutor-full-title', textContent: 'Context window filled - please start a new chat.' });
      const body = Object.assign(document.createElement('p'), { textContent: 'In other words, I can’t remember this whole chat anymore. Sorry, my memory is shorter\u00a0:\u2060(' });
      const start = Object.assign(document.createElement('button'), { type: 'button', className: 'sea-btn', textContent: 'Start new chat' });
      start.addEventListener('click', () => { overlay.remove(); reset(); });
      box.append(title, body, start);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      start.focus();
    }

    sizeButton.addEventListener('click', () => {
      const maximized = document.body.classList.toggle('tutor-maximized');
      sizeButton.textContent = maximized ? 'Exit full screen' : 'Full screen';
      sizeButton.setAttribute('aria-pressed', String(maximized));
      card.scrollIntoView({ block: 'start' });
      scroll();
    });
    newChatButton.addEventListener('click', reset);

    return { add, thinking, contextFull, history: () => history.slice() };
  }

  window.CordiaTutorChat = { createChat, renderAnswer, readableMath, parseAnswer, inlineParts };
})();
