// Text that comes from outside the wallet (token names, file names, project links) can carry
// characters that are not drawn but still change what a person sees: bidirectional overrides
// and marks (U+202A–202E, U+2066–2069, U+200E/200F, U+061C), zero-width characters
// (U+200B–200D, U+2060, U+FEFF), soft hyphens (U+00AD) and other Unicode format characters,
// plus control characters and line/paragraph separators. One place decides what counts as
// invisible, so every screen treats it the same way.

/** Unicode format characters (\p{Cf}): bidi controls and marks, zero-width characters, BOM, soft hyphen, tags. */
const FORMAT = /\p{Cf}/gu;
/** Control characters and line/paragraph separators: shown as a plain space. */
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
/** Anything not drawn, or drawn as blank space, in a value that must be shown exactly as it is signed. */
const NOT_VISIBLE = /[\p{Cf}\p{Cc}\p{Z}]/u;

/**
 * Text for display only: removes format characters, turns control characters and line breaks
 * into spaces, collapses runs of white space and trims. Never use it on data that is signed.
 */
export function cleanText(value: string | undefined): string {
  return (value || '').replace(FORMAT, '').replace(BREAKS, ' ').replace(/\s+/g, ' ').trim();
}

/** True if the value contains a format or control character or any kind of space or line break. */
export function hasInvisibleText(value: string): boolean {
  return NOT_VISIBLE.test(value);
}

/** «https://mf.life@other.example» opens other.example: no name or password before the host (same rule as mf.life/tokens). */
function isPlainHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !/^https:\/\/[^/?#\\]*@/i.test(value);
  } catch {
    return false;
  }
}

/**
 * Project website and X handle are written on chain as given, so they are refused rather than
 * cleaned: what the user reviews must be exactly what is signed. Neither a URL nor an X handle
 * has a reason to contain spaces or format characters.
 */
export function assertProjectLinks(website: string, xHandle: string): void {
  if (website && !website.startsWith('https://')) throw new Error('Project website must start with https://');
  if (xHandle && (xHandle.length < 2 || !xHandle.startsWith('@'))) throw new Error('X handle must start with @');
  if (hasInvisibleText(website)) throw new Error('Project website must not contain spaces, line breaks or invisible characters');
  if (hasInvisibleText(xHandle)) throw new Error('X handle must not contain spaces, line breaks or invisible characters');
  if (website && !isPlainHttpsUrl(website)) throw new Error('Project website must be a plain https:// address without a user name or password');
  if (new TextEncoder().encode(website).length > 256 || new TextEncoder().encode(xHandle).length > 64) throw new Error('Project link is too long');
}
