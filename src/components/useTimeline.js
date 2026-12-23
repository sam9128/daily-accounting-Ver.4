import { useLayoutEffect, useRef, useState } from 'react';

// A strip of equally wide periods that scrolls back to the first entry. Only
// the periods on screen, plus a few either side, need to be drawn.
export default function useTimeline(dates, current, columnsFor) {
  const rail = useRef(null);
  const placed = useRef('');
  const [width, setWidth] = useState(0);
  const [first, setFirst] = useState(0);
  const visible = Math.max(1, Math.min(dates.length, columnsFor(width)));
  const column = width / visible;
  const last = dates.length - visible;
  const at = Math.max(0, dates.indexOf(current));

  useLayoutEffect(() => {
    const measure = () => { if (rail.current) setWidth(rail.current.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(rail.current);
    return () => observer.disconnect();
  }, []);

  // Bring the chosen period into view, without moving when it already is.
  useLayoutEffect(() => {
    if (!width) return;
    const key = `${dates[0]} ${dates.length} ${column}`;
    const { scrollLeft } = rail.current;
    const moved = placed.current === key;
    if (moved && at * column >= scrollLeft - 1 && (at + 1) * column <= scrollLeft + width + 1) return;
    placed.current = key;
    const start = at >= last ? last : Math.max(0, Math.round(at - (visible - 1) / 2));
    rail.current.scrollTo({ left: start * column, behavior: moved ? 'smooth' : 'instant' });
    if (!moved) setFirst(start);
  }, [dates, at, column, width]);

  const from = Math.max(0, Math.min(first, last));
  return {
    column,
    shown: [from, from + visible],
    drawn: width ? [Math.max(0, from - 8), Math.min(dates.length, from + visible + 8)] : [0, 0],
    railProps: {
      ref: rail,
      className: 'trend-rail',
      'data-earlier': from > 0 || undefined,
      style: { overflowX: last > 0 ? 'auto' : 'visible' },
      onScroll: event => { if (column) setFirst(Math.round(event.currentTarget.scrollLeft / column)); },
    },
  };
}
