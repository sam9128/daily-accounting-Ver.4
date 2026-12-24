import { useState } from 'react';

// Opens and closes by height. The content is a function so that it is only
// built while it can be seen, which includes the moment it is closing.
export default function Fold({ open, children }) {
  const [kept, setKept] = useState(open);
  if (open && !kept) setKept(true);
  return <div className="fold" data-open={open || undefined} inert={!open} onTransitionEnd={event => { if (!open && event.target === event.currentTarget) setKept(false); }}><div>{kept && children()}</div></div>;
}
