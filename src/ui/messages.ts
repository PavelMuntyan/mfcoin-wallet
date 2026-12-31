// Plain words for technical errors, only for display. The errors themselves (and every check
// that raises them) stay as they are; nothing here may be used to decide what happens next.
import { REVIEW_OVER } from '../shared/chain';
import { ADDRESS_HRP } from '../shared/network';
import { CONNECTION_BROKEN, nodeErrorText } from '../shared/node-error';

const NO_CONNECTION = 'Cannot reach the MFCoin network. Check your internet connection and try again.';
const amountPlusFee = (what: string, deposit: string) => `Not enough MFC. You need ${what}, and ${deposit} MFC must stay on the account.`;

const PLAIN: [RegExp, (match: RegExpMatchArray) => string][] = [
  [/bech32m checksum mismatch|incorrect address length/i, () => 'This address has a typo. Copy it again from the recipient.'],
  [/invalid bech32 character: .|expected mfcx or tmfcx/i, () => `This is not an MFCoin address. It starts with ${ADDRESS_HRP}1.`],
  // Stays on the card after the other one is final, so it must be true then too.
  [/An? (asset )?transaction is already (being signed|pending) for this account/, () => 'Another transaction of this account was started before this one. Check History first.'],
  [/balances\.InsufficientBalance.*/, () => 'Not enough MFC to cover this.'],
  [/.*(RPC did not respond|RPC connection was lost|No response received from RPC).*/, () => NO_CONNECTION],
  // polkadot.js names the endpoint, and in a second line the request, when the connection breaks half-way.
  [new RegExp(`[\\s\\S]*(${CONNECTION_BROKEN.source})[\\s\\S]*`), () => NO_CONNECTION],
  [/Insufficient balance for amount, fee and the ([\d.,]+) MFC existential deposit/, (m) => amountPlusFee('the amount + the fee', m[1]!)],
  [/Insufficient balance for the total, the fee and the ([\d.,]+) MFC existential deposit/, (m) => amountPlusFee('the total + the fee', m[1]!)],
  [/Insufficient MFC for the fee and the existential deposit/, () => amountPlusFee('MFC for the fee', '0.001')],
  [/Insufficient MFC for fees, deposits and the existential deposit/, () => amountPlusFee('the fees + deposits', '0.001')],
  [/Insufficient MFC for the fee, the certificate fee and the existential deposit/, () => amountPlusFee('the network fee + the certificate fee', '0.001')]
];

/** The background no longer has this review: the card goes away and the form is there again. */
export const reviewIsOver = (error: unknown): boolean => error instanceof Error && error.message === REVIEW_OVER;

/** The text to show for an error. A prefix such as «Row 2: » or «Batch fee …: » is kept. */
export function friendlyError(raw: string): string {
  const message = nodeErrorText(raw);
  for (const [pattern, plain] of PLAIN) {
    const match = message.match(pattern);
    if (match) return message.replace(pattern, () => plain(match));
  }
  return message;
}

/**
 * For a transaction that is already pending: a lost connection must not read as «try again»,
 * because the payment may still go through.
 */
export function pendingError(message: string, burn = false): string {
  const plain = friendlyError(message);
  return plain === NO_CONNECTION
    ? `The connection to the MFCoin network was lost. The ${burn ? 'burn' : 'payment'} may still go through: check History before ${burn ? 'burning' : 'sending'} again.`
    : plain;
}

/** A ✓ only for what really succeeded: something still on its way or unfinished is neutral. */
export function noticeClass(text: string): 'form-notice' | 'form-info' {
  return /waiting for finalization|was not set|session expired/i.test(text) ? 'form-info' : 'form-notice';
}

/**
 * The wallet's own words instead of the browser's validation bubble (forms use noValidate).
 * Returns '' when the form is complete; otherwise focuses the first field that is not.
 */
export function formProblem(form: HTMLFormElement): string {
  for (const element of Array.from(form.elements) as HTMLInputElement[]) {
    if (!element.validity || element.validity.valid) continue;
    element.focus();
    const label = element.closest('label')?.firstChild?.textContent?.trim() || 'this field';
    if (element.validity.valueMissing) return `Fill in “${label}”.`;
    if (element.validity.tooShort) return `“${label}” needs at least ${element.minLength} characters.`;
    return `Check “${label}”.`;
  }
  return '';
}
