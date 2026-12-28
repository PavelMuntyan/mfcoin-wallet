import { useState } from 'react';
import type { MultisendPreview } from '../shared/chain';
import { formatUnits } from '../shared/multisend';

/** The recipients of a batch before signing: every row opens and closes on its own and shows the full address. */
export default function ReviewRecipients({ rows, decimals }: { rows: MultisendPreview['rows']; decimals: number }) {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());

  function toggle(index: number, item: HTMLElement | null) {
    const next = new Set(open);
    if (!next.delete(index)) {
      next.add(index);
      // The list scrolls: the address of the lowest visible row would open below its edge.
      requestAnimationFrame(() => item?.scrollIntoView({ block: 'nearest' }));
    }
    setOpen(next);
  }

  return (
    <>
      <p className="multisend-hint">Tap a recipient to see the full address.</p>
      <ol className="multisend-review-list">
        {rows.map((row, index) => (
          <li className="is-row" key={`${row.accountId}-${index}`}>
            <button className="review-row" type="button" aria-expanded={open.has(index)} aria-controls={`review-address-${index}`} onClick={(event) => toggle(index, event.currentTarget.parentElement)}>
              <code>{row.address.slice(0, 12)}…{row.address.slice(-6)}</code><strong>{formatUnits(row.amount, decimals)}</strong>{row.newAccount && <small>new</small>}
            </button>
            <code className="review-full" id={`review-address-${index}`} hidden={!open.has(index)}>{row.address}</code>
          </li>
        ))}
      </ol>
    </>
  );
}
