import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { reflow, sourceFiles } from '../lib/sourcePages.mjs';
import HighlightArea from './HighlightArea';
import { SectionLoader } from './CordiaLoader';

// The Source view: the text of each page or slide the guide was made from, beside the outline (over it on narrow
// screens). Only the guide's owner can load it, and only the text was kept, never the file.
export default function SourcePane({ guideId, onClose, onSelection }) {
  const [source, setSource] = useState(undefined); // undefined while loading, null when it couldn't be loaded
  const titleRef = useRef(null);

  const wanted = useRef(0); // only the newest load may show

  async function load() {
    const mine = ++wanted.current;
    setSource(undefined);
    const data = await apiFetch(`/guides/${guideId}/source`, { reportFailure: true });
    if (mine === wanted.current) setSource(data?.source || null);
  }
  useEffect(() => { load(); titleRef.current?.focus({ preventScroll: true }); }, [guideId]);

  const files = source ? sourceFiles(source) : [];
  const several = files.length > 1;
  const PageTitle = several ? 'h4' : 'h3';
  return (
    <section className="c-card source-pane" aria-label="Source" aria-busy={source === undefined}>
      <header>
        <h2 ref={titleRef} tabIndex={-1} className="c-section-title">{(!several && files[0]?.file) || 'Source'}</h2>
        <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close source"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
      </header>
      <div className="source-body" tabIndex={0} role="group" aria-label="Pages">
        {source === undefined && <div className="source-wait"><SectionLoader height={160} label="Loading the source" /></div>}
        {source === null && (
          <p className="source-failed" role="alert">Couldn't load the source.<button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={load}>Try again</button></p>
        )}
        {source && (
          <HighlightArea onSelection={onSelection}>
            <p className="c-meta source-note">Text only. Pictures and layout aren't kept.</p>
            {files.map((file, index) => (
              <div key={index} className="source-file">
                {several && file.file && <h3 className="source-name">{file.file}</h3>}
                {file.pages.map(page => (
                  <section key={page.n} className="source-page">
                    <PageTitle className="c-meta source-n">{file.kind === 'slide' ? 'Slide' : 'Page'} {page.n}</PageTitle>
                    <p className="c-study">{file.kind === 'slide' ? page.text : reflow(page.text)}</p>
                  </section>
                ))}
              </div>
            ))}
          </HighlightArea>
        )}
      </div>
      <style jsx>{`
        .source-pane { position: sticky; top: calc(var(--bar-h) + 16px); display: grid; grid-template-rows: auto minmax(0, 1fr); gap: 8px; min-width: 0; max-height: calc(100vh - var(--bar-h) - 32px); padding: 16px 8px 8px 24px; }
        header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-right: 8px; }
        h2 { min-width: 0; margin: 0; overflow-wrap: anywhere; outline: none; }
        .source-body { min-width: 0; overflow-y: auto; padding: 0 16px 72px 0; /* the last lines scroll clear of the Tutor button */ border-radius: var(--r-input); overflow-wrap: anywhere; }
        /* A quick load never flashes the loader. */
        .source-wait { animation: source-wait 0s 300ms both; }
        @keyframes source-wait { from { visibility: hidden; } to { visibility: visible; } }
        .source-note { margin: 0; }
        .source-failed { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 0; }
        .source-name { margin: 20px 0 0; font: 600 var(--fs-17)/1.4 var(--font-sans); letter-spacing: 0; }
        /* A long deck: pages off screen aren't laid out until they come near. */
        .source-page { padding-top: 20px; content-visibility: auto; contain-intrinsic-size: auto 320px; }
        .source-page :global(.source-n) { margin: 0 0 4px; font-weight: 600; font-variant-numeric: tabular-nums; }
        .source-page p { margin: 0; white-space: pre-wrap; }
        /* Over the outline, the page itself scrolls. */
        @media (max-width: 1199px) {
          .source-pane { position: static; max-height: none; padding: 24px 40px; }
          .source-body { overflow: visible; padding: 0; }
          header { padding-right: 0; }
        }
        @media (max-width: 767px) { .source-pane { padding: 18px; } }
      `}</style>
    </section>
  );
}
