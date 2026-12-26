/**
 * A name as JavaScript has it: letters of any alphabet, not the English ones
 * alone (D364). One pattern for every reader of names in source text, which
 * each had their own.
 */
const IDENTIFIER = String.raw`[\p{ID_Start}_$][\p{ID_Continue}$\u200c\u200d]*`;

const IN_TEXT = new RegExp(String.raw`(?<![\p{ID_Continue}$])${IDENTIFIER}`, 'gu');
const WHOLE = new RegExp(`^${IDENTIFIER}$`, 'u');

/** Every name written in `text`, in order, repeats included. A number's letters (`0x1f`) are not one. */
export function identifiersIn(text: string): readonly string[] {
  return text.match(IN_TEXT) ?? [];
}

export function isIdentifier(text: string): boolean {
  return WHOLE.test(text);
}
