import { useEffect, useState, type ReactNode } from 'react';
import type { Board } from '../main/distill';
import type { ListingMark } from '../main/listings';
import { pageRange } from './format';
import { highlightSource, notedLineNumbers, type Token } from './highlight';

function proseParagraphs(text: string): string[] {
  return text
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

function inlineNodes(text: string): ReactNode {
  if (!text.includes('`')) {
    return text;
  }
  const nodes: ReactNode[] = [];
  const pattern = /`([^`]+)`/g;
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index;
    if (start > last) {
      nodes.push(text.slice(last, start));
    }
    nodes.push(<code key={index} className="inline-code">{match[1]}</code>);
    index += 1;
    last = start + match[0].length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes.length > 0 ? nodes : text;
}

export function Prose({ text }: { text: string }) {
  return proseParagraphs(text).map((paragraph, index) => <p key={index}>{inlineNodes(paragraph)}</p>);
}

function PageChip({ page, onPage }: { page: number; onPage: (page: number) => void }) {
  return (
    <button type="button" className="page-chip" onClick={() => onPage(page)}>{`Page ${page}`}</button>
  );
}

function PointArticle({
  point,
  onPage,
}: {
  point: Board['points'][number];
  onPage: (page: number) => void;
}) {
  const example = point.example;
  return (
    <article>
      <h3>{point.title}</h3>
      <Prose text={point.explanation} />
      <PageChip page={point.page} onPage={onPage} />
      {example ? (
        <aside className="example">
          <Prose text={example.text} />
          <PageChip page={example.page} onPage={onPage} />
        </aside>
      ) : null}
    </article>
  );
}

function SourceLine({ tokens, noted }: { tokens: Token[]; noted: boolean }) {
  const className = noted ? 'line is-noted' : 'line';
  return (
    <span className={className}>{tokens.map((token, index) => (
      <span key={index} className={`tok-${token.kind}`}>{token.text}</span>
    ))}</span>
  );
}

function CodeListing({
  block,
  onPage,
}: {
  block: Board['code'][number];
  onPage: (page: number) => void;
}) {
  const lines = highlightSource(block.source, block.language);
  const noted = notedLineNumbers(block.notes);
  return (
    <article className="listing">
      <h3>{block.title}</h3>
      <div className="listing-meta">
        <span className="language">{block.language}</span>
        <PageChip page={block.page} onPage={onPage} />
      </div>
      <pre><code>{lines.map((tokens, index) => (
        <SourceLine key={index} tokens={tokens} noted={noted.has(index + 1)} />
      ))}</code></pre>
      {block.notes.length > 0 ? (
        <ul className="notes">
          {block.notes.map((note, index) => (
            <li key={`${note.lines}-${index}`}>{`${note.lines} \u2014 ${note.why}`}</li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

function FigureView({
  figure,
  bookPath,
  revision,
  onPage,
}: {
  figure: NonNullable<Board['figures']>[number];
  bookPath: string;
  revision: number | undefined;
  onPage: (page: number) => void;
}) {
  const [source, setSource] = useState('');
  useEffect(() => {
    let cancelled = false;
    setSource('');
    void window.bookDistiller.readFigure(bookPath, figure.file).then((url) => {
      if (!cancelled) {
        setSource(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [bookPath, figure.file, revision]);
  return (
    <figure>
      {source !== '' ? <img src={source} alt={figure.caption} /> : null}
      <figcaption>{figure.caption}</figcaption>
      <PageChip page={figure.page} onPage={onPage} />
    </figure>
  );
}

function PageListings({ listings }: { listings: ListingMark[] | undefined }) {
  if (!listings || listings.length === 0) {
    return null;
  }
  return (
    <section className="page-listings" aria-label="Listings on the page">
      <h2>Listings on the page</h2>
      {listings.map((listing, index) => (
        <article className="listing" key={`${index}-${listing.text}`}>
          {listing.omitted ? <p className="omitted-mark">Omitted</p> : null}
          <pre><code>{listing.text}</code></pre>
        </article>
      ))}
    </section>
  );
}

export function BoardView({
  board,
  bookPath,
  revision,
  listings,
  onPage,
}: {
  board: Board;
  bookPath: string;
  revision: number | undefined;
  listings?: ListingMark[];
  onPage: (page: number) => void;
}) {
  const figures = board.figures ?? [];
  if (board.points.length === 0 && board.code.length === 0 && figures.length === 0) {
    if (!listings || listings.length === 0) {
      return <p>Those pages had no technical content.</p>;
    }
    return (
      <div className="board" key={board.sectionId}>
        <p>Those pages had no technical content.</p>
        <PageListings listings={listings} />
      </div>
    );
  }
  const remembered = board.points.filter((point) => point.kind === 'must-remember');
  const mechanics = board.points.filter((point) => point.kind === 'mechanics');
  const later = board.points.filter((point) => point.kind === 'useful-later');
  return (
    <div className="board" key={board.sectionId}>
      <div className="masthead">
        <h2>{board.sectionTitle}</h2>
        <p className="pages">{pageRange(board.pageStart, board.pageEnd)}</p>
      </div>
      {remembered.length > 0 ? (
        <section className="summary" aria-label="Must remember">
          <p className="eyebrow">Must remember</p>
          {remembered.map((point, index) => (
            <PointArticle key={`${point.kind}-${point.title}-${point.page}-${index}`} point={point} onPage={onPage} />
          ))}
        </section>
      ) : null}
      {mechanics.length > 0 ? (
        <section className="mechanics">
          <h2>Mechanics</h2>
          {mechanics.map((point, index) => (
            <PointArticle key={`${point.kind}-${point.title}-${point.page}-${index}`} point={point} onPage={onPage} />
          ))}
        </section>
      ) : null}
      {later.length > 0 ? (
        <details className="later">
          <summary><span>Useful later</span><span className="count">{later.length}</span></summary>
          {later.map((point, index) => (
            <PointArticle key={`${point.kind}-${point.title}-${point.page}-${index}`} point={point} onPage={onPage} />
          ))}
        </details>
      ) : null}
      {board.code.length > 0 ? (
        <section className="code">
          <h2>Code</h2>
          {board.code.map((block, index) => (
            <CodeListing key={`${block.title}-${block.page}-${index}`} block={block} onPage={onPage} />
          ))}
        </section>
      ) : null}
      {figures.length > 0 ? (
        <section className="figures" aria-label="Figures">
          <h2>Figures</h2>
          {figures.map((figure) => (
            <FigureView key={figure.file} figure={figure} bookPath={bookPath} revision={revision} onPage={onPage} />
          ))}
        </section>
      ) : null}
      <PageListings listings={listings} />
    </div>
  );
}

