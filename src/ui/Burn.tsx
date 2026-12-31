import { useState } from 'react';
import { BURN_WORD } from '../shared/chain';
import { ConfirmSigning } from './ConfirmSigning';

export function BurnWarning({ what }: { what: 'MFC' | 'tokens' }) {
  return <div className="burn-warning" role="alert"><p>These {what} will be destroyed for good. Nobody can return them.</p></div>;
}

interface Props {
  /** With its unit, as on the review. */
  amount: string;
  busy: boolean;
  disabled: boolean;
  onConfirm(password: string, word: string): Promise<void> | void;
}

/** Signs a burn after the typed word. The word belongs to one review: give each review its own key. */
export function ConfirmBurn({ amount, busy, disabled, onConfirm }: Props) {
  const [word, setWord] = useState('');
  return (
    <ConfirmSigning busy={busy} disabled={disabled || word !== BURN_WORD} label={`Burn ${amount}`} biometricLabel="Burn with biometrics" busyLabel="Signing and burning…" danger onConfirm={(password) => onConfirm(password, word)}>
      <label>Type {BURN_WORD} to confirm<input value={word} onChange={(event) => setWord(event.target.value)} placeholder={BURN_WORD} autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={busy} /></label>
    </ConfirmSigning>
  );
}
