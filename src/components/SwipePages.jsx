import { startTransition, useEffect, useLayoutEffect, useRef, useState } from 'react';

// The browser's own scroll snapping moves the pages, so they stick to the
// finger. Neighbours are rendered once a page has come to rest.
export default function SwipePages({ index, onIndexChange, pages }) {
  const rail = useRef(null);
  const shown = useRef(null);
  const width = useRef(0);
  const following = useRef(false);
  const timer = useRef(0);
  const [settled, setSettled] = useState(index);
  const [ready, setReady] = useState(() => new Set());

  // Drives the highlight behind the tabs, which slides along with the pages. Set
  // on the tab strip alone: any higher and every row restyles on each frame.
  const publish = () => rail.current.closest('dialog').querySelector('.mode-tabs, .settings-tabs').style.setProperty('--page', rail.current.scrollLeft / rail.current.clientWidth);
  const align = () => {
    width.current = rail.current.clientWidth;
    rail.current.scrollLeft = shown.current * width.current;
    publish();
  };
  const show = page => {
    if (page === shown.current) return;
    shown.current = page;
    onIndexChange(page);
  };
  const nearest = () => Math.round(rail.current.scrollLeft / width.current);

  useLayoutEffect(() => {
    if (shown.current === index) return;
    const first = shown.current === null;
    shown.current = index;
    if (first) { align(); return; }
    following.current = true;
    rail.current.scrollTo({ left: index * width.current, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [index]);

  useEffect(() => {
    const observer = new ResizeObserver(() => { if (rail.current && rail.current.clientWidth !== width.current) align(); });
    observer.observe(rail.current);
    return () => { observer.disconnect(); clearTimeout(timer.current); };
  }, []);

  // Pulling past the first or last page, or the end of a chart, would count as
  // the browser's back or forward and close the layer. Chrome ignores
  // overscroll-behavior for that, so the pull itself is refused. The system back
  // gesture from the screen edge never reaches the page.
  useEffect(() => {
    const pages = rail.current;
    let start = null;
    let refused = false;
    const begin = event => {
      start = event.touches.length === 1 ? event.touches[0] : null;
      refused = false;
    };
    const move = event => {
      if (start) {
        const x = event.touches[0].clientX - start.clientX;
        const y = event.touches[0].clientY - start.clientY;
        const chart = event.target.closest('.trend-rail');
        const strip = chart && chart.scrollWidth > chart.clientWidth + 1 ? chart : pages;
        const atEnd = x > 0 ? strip.scrollLeft <= 0 : strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1;
        refused = Math.abs(x) > Math.abs(y) && atEnd;
        start = null;
      }
      if (refused && event.cancelable) event.preventDefault();
    };
    pages.addEventListener('touchstart', begin, { passive: true });
    pages.addEventListener('touchmove', move, { passive: false });
    return () => {
      pages.removeEventListener('touchstart', begin);
      pages.removeEventListener('touchmove', move);
    };
  }, []);

  useEffect(() => startTransition(() => setReady(current => new Set([...current, settled - 1, settled, settled + 1]))), [settled]);

  const track = () => {
    if (!rail.current) return;
    if (rail.current.clientWidth !== width.current) { align(); return; }
    publish();
    if (!following.current) show(nearest());
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (!rail.current) return;
      following.current = false;
      show(nearest());
      setSettled(nearest());
    }, 120);
  };

  return <div className="swipe" ref={rail} onScroll={track}>
    {pages.map((page, position) => <div className="swipe-page" key={position} inert={position !== settled && position !== index ? true : undefined}>{(position === index || ready.has(position)) && page}</div>)}
  </div>;
}
