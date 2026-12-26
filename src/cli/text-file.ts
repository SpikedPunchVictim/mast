import { readFileSync } from 'node:fs';

/**
 * The text of a file someone else owns and mast is about to change. A byte order
 * mark stays in the text, so that writing the text back gives the same bytes.
 *
 * @throws Error when the bytes are not UTF-8. `readFileSync(path, 'utf8')` would
 * put U+FFFD in their place, and the write after it would lose them (D377).
 */
export function readTextToChange(path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  } catch (error) {
    if (error instanceof TypeError) throw new Error('is not UTF-8 text, so mast cannot change it without damaging it');
    throw error;
  }
}

const JSON_STRING_OR_NUMBER = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** The first number in `json` that would come back with another value after `JSON.parse` and `JSON.stringify` (D378). */
export function numberNotKept(json: string): string | null {
  for (const [token] of json.matchAll(JSON_STRING_OR_NUMBER)) {
    if (!token.startsWith('"') && decimalOf(token) !== decimalOf(String(Number(token)))) return token;
  }
  return null;
}

/** One spelling per decimal value: its digits without outer zeros, and the power of ten they are times. */
function decimalOf(number: string): string {
  const [, sign = '', whole = '', fraction = '', exponent = '0'] = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(number) ?? [];
  const digits = (whole + fraction).replace(/^0+/, '');
  if (digits === '') return whole === '' ? number : '0';
  const kept = digits.replace(/0+$/, '');
  return `${sign}${kept}e${Number(exponent) - fraction.length + digits.length - kept.length}`;
}
