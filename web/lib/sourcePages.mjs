// The Source view's text (backend services/guide_sources.py). Pure, so web/tests/source-pages.test.mjs can run it.

export const baseName = name => name.replace(/\.[^.]+$/, '');

// The source text of one guide from the files it is made from: [{ name, text, pages }].
export function combinedSource(items) {
  if (items.length === 1) return items[0].text;
  return items.map(item => `${baseName(item.name)}\n\n${item.text}`).join('\n\n');
}

// Where each file's pages lie in combinedSource(items): the marks the server gave with each file's text, moved along
// by what comes before that file. Files with no pages (Word, photos, plain text) are left out.
export function combinedPages(items) {
  const files = [];
  let at = 0;
  for (const item of items) {
    const start = at + (items.length > 1 ? baseName(item.name).length + 2 : 0);
    if (item.pages?.marks?.length) {
      files.push({ name: item.name, kind: item.pages.kind, marks: item.pages.marks.map(([number, from, to]) => [number, start + from, start + to]) });
    }
    at = start + item.text.length + 2;
  }
  return files;
}

// A PDF's text breaks wherever its lines did: a line that plainly carries on (no end punctuation, next line in
// lower case) is joined to the next, so it wraps to the column. Everything else keeps its own line.
export const reflow = text => String(text || '').replace(/([^\s.!?:;])[ \t]*\n(?=\p{Ll})/gu, '$1 ');

// [{ file, kind, pages: [{ n, text }] }]: the saved pages by file, in the order they were read.
export function sourceFiles(source) {
  const files = [];
  for (const page of source?.pages || []) {
    const file = page.file ?? source.file_name ?? '';
    const last = files[files.length - 1];
    // The same name twice in a row is a second file when its pages start over.
    if (!last || last.file !== file || page.n <= last.pages[last.pages.length - 1].n) files.push({ file, kind: page.kind || source.kind, pages: [page] });
    else last.pages.push(page);
  }
  return files;
}
