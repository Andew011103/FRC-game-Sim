import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { BIOCORE_CARD, CRAWL_CHAPTERS, CRAWL_EPISODE, CRAWL_OPENER } from './biocore';

/** When each part starts, in seconds: the opening line, then the title shrinking away, then the crawl under it. */
const LOGO_START = 6.4;
const CRAWL_START = 8.6;
/** How long the whole reveal lasts, in seconds, from the first line to the crawl's end. */
const REVEAL_SECONDS = 120;
/** How far past the screen's bottom its last line climbs, in screen heights: far enough to be gone in the fade at the middle. */
const CRAWL_TAIL = 0.95;

/** A sky of still stars, the same each time: one dot drawn many times by its shadow. */
function starShadows(count: number): string {
  let seed = 2027;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  return Array.from({ length: count }, () => {
    const alpha = (0.35 + random() * 0.65).toFixed(2);
    return `${(random() * 100).toFixed(2)}vw ${(random() * 100).toFixed(2)}vh rgba(255,255,255,${alpha})`;
  }).join(',');
}

/**
 * BIOCORE's "game reveal", as an opening text crawl: a line alone, the title
 * shrinking into the stars, then the text climbing away into the distance.
 * It covers everything, and any key or click ends it early.
 */
export function TextCrawl({ onDone }: { onDone: () => void }) {
  const content = useRef<HTMLDivElement>(null);
  const [motion, setMotion] = useState<{ from: number; to: number; seconds: number } | null>(null);
  const stars = useMemo(() => starShadows(260), []);

  // The crawl's length decides how far it climbs and for how long.
  useLayoutEffect(() => {
    const height = content.current?.offsetHeight ?? 0;
    // It is drawn with its bottom at the screen's bottom: it starts just below the screen, and climbs until even its last line is far away.
    const from = height + window.innerHeight * 0.4;
    const to = -window.innerHeight * CRAWL_TAIL;
    setMotion({ from, to, seconds: REVEAL_SECONDS - CRAWL_START });
  }, []);

  useEffect(() => {
    if (!motion) return;
    const timer = setTimeout(onDone, (CRAWL_START + motion.seconds) * 1000);
    return () => clearTimeout(timer);
  }, [motion, onDone]);

  // Any key or click skips it, and nothing else on the page hears that key.
  useEffect(() => {
    const skip = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      onDone();
    };
    window.addEventListener('keydown', skip, true);
    return () => window.removeEventListener('keydown', skip, true);
  }, [onDone]);

  return (
    <div className="crawl-stage" role="dialog" aria-label={`${BIOCORE_CARD.label} game reveal`} onPointerDown={onDone}>
      <div className="crawl-stars" style={{ boxShadow: stars }} />
      <p className="crawl-opener">{CRAWL_OPENER}</p>
      <div className="crawl-logo" style={{ animationDelay: `${LOGO_START}s` }}>
        {BIOCORE_CARD.label}
      </div>
      <div className="crawl-plane">
        <div
          ref={content}
          className="crawl-content"
          style={
            motion
              ? ({
                  '--crawl-from': `${motion.from}px`,
                  '--crawl-to': `${motion.to}px`,
                  animation: `crawl-climb ${motion.seconds}s linear ${CRAWL_START}s both`,
                } as CSSProperties)
              : { visibility: 'hidden' }
          }
        >
          <p className="crawl-episode">
            <span className="crawl-tall">{CRAWL_EPISODE}</span>
          </p>
          <h1 className="crawl-title">
            <span className="crawl-tall">{BIOCORE_CARD.label}</span>
          </h1>
          {CRAWL_CHAPTERS.map((chapter) => (
            <section key={chapter.title}>
              <h2 className="crawl-chapter">
                <span className="crawl-tall">{chapter.title}</span>
              </h2>
              <p>{chapter.text}</p>
            </section>
          ))}
        </div>
      </div>
      <p className="crawl-skip">Press any key to skip</p>
    </div>
  );
}
