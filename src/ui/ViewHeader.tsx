import { useEffect, useRef } from 'react';
import { NETWORK_LABEL, WALLET_NETWORK } from '../shared/network';

/** The head of a view that takes the place of the main screen. Its title gets the focus when the view opens. */
export default function ViewHeader({ title, onBack }: { title: string; onBack?(): void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <>
      <div className="view-header">
        {onBack && <button className="secondary-button" type="button" onClick={onBack}>← Back</button>}
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
      </div>
      {WALLET_NETWORK !== 'mainnet' && <div className="test-strip" role="note">● {NETWORK_LABEL}: test coins have no value</div>}
    </>
  );
}
