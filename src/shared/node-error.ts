/** A node may answer with the trace of a crashed runtime call, which tells the user nothing. */
export const NODE_CANNOT_ANSWER = 'The MFCoin network could not process this request. Wait a minute and try again.';

export function nodeErrorText(message: string): string {
  return /wasm trap|wasm backtrace|wasm `unreachable`/i.test(message) ? NODE_CANNOT_ANSWER : message;
}
