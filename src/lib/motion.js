import { useLayoutEffect, useRef } from 'react';

export function play(node, keyframes, options) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  return node.animate(keyframes, { easing: 'ease-out', ...options });
}

// Rows of a list glide to their new place, new ones fade in and removed ones
// fade out. Many at once means a different list rather than a change to it.
export function useGlide(items) {
  const list = useRef(null);
  const places = useRef(null);
  useLayoutEffect(() => {
    const before = places.current;
    // A heading that is stuck to the top reports that place, not its own.
    const rows = list.current ? [...list.current.children].filter(row => !row.inert && !row.matches('.flow-day')) : [];
    const after = new Map(rows.map(row => [row, { left: row.offsetLeft, top: row.offsetTop, width: row.offsetWidth }]));
    places.current = after;
    if (!before) return;
    const added = rows.filter(row => !before.has(row));
    const removed = [...before.keys()].filter(row => !after.has(row));
    if (added.length > 3 || removed.length > 3) return;
    added.forEach(row => play(row, { opacity: [0, 1], translate: ['0 -8px', '0 0'] }, { duration: 220 }));
    rows.forEach(row => {
      if (!before.has(row)) return;
      const x = before.get(row).left - after.get(row).left;
      const y = before.get(row).top - after.get(row).top;
      if (!x && !y) return;
      const box = row.getBoundingClientRect();
      // Added on top of a glide still under way, so quick taps do not make it jump.
      if (box.bottom > 0 && box.top < window.innerHeight) play(row, { translate: [`${x}px ${y}px`, '0px 0px'] }, { duration: 220, composite: 'add' });
    });
    removed.forEach(row => {
      // A leftover required field would still block the form it sat in.
      if (!list.current || row.querySelector('input, select')) return;
      const leaving = play(row, { opacity: [1, 0] }, { duration: 160 });
      if (!leaving) return;
      const { left, top, width } = before.get(row);
      Object.assign(row.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px` });
      row.inert = true;
      list.current.append(row);
      leaving.onfinish = () => row.remove();
    });
  }, [items]);
  return list;
}
