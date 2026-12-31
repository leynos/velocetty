/**
 * @file Lexes dot-identifier tokens in custom CSS without parsing the stylesheet.
 * The scanner is deliberately lexical: live declaration values can be reported,
 * while escaped selectors and selectors assembled at runtime cannot be seen.
 */
//@ option string-semantics javascript-utf16
//@ option dafny-library local

/** Source text and coordinates use UTF-16 throughout, including the proof. */
type CodeUnit = number;
type Offset = number;

/** One dot-identifier and its UTF-16 start offset. */
export type ClassToken = {readonly name: string; readonly start: Offset};

/** Scanner state before reading one UTF-16 code unit. */
export type LexState =
  | 'normal'
  | 'normal-escape'
  | 'slash'
  | 'comment'
  | 'comment-star'
  | 'single-string'
  | 'single-escape'
  | 'double-string'
  | 'double-escape'
  | 'url-pre'
  | 'url-escape'
  | 'url';

function isAsciiLetter(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return (unit >= 65 && unit <= 90) || (unit >= 97 && unit <= 122);
}

function isDigit(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return unit >= 48 && unit <= 57;
}

function isIdentUnit(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return isAsciiLetter(unit) || isDigit(unit) || unit === 95 || unit === 45 || unit >= 128;
}

function isWhitespace(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return unit === 32 || unit === 9 || isBadStringNewline(unit);
}

function isQuote(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return unit === 34 || unit === 39;
}

function isBadStringNewline(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return unit === 10 || unit === 12 || unit === 13;
}

function isAsciiCase(unit: CodeUnit, lower: CodeUnit): boolean {
  //@ verify
  //@ pure
  return unit === lower || unit === lower - 32;
}

function allowsUrlPrefix(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return !isIdentUnit(unit) && unit !== 92;
}

function isUrlStartAt(css: string, index: Offset): boolean {
  //@ verify
  //@ pure
  if (index < 0 || index + 3 >= css.length) return false;
  if (index > 0) {
    // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
    const previous = css.charCodeAt(index - 1);
    if (!allowsUrlPrefix(previous)) return false;
  }
  return (
    // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
    isAsciiCase(css.charCodeAt(index), 117) &&
    // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
    isAsciiCase(css.charCodeAt(index + 1), 114) &&
    // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
    isAsciiCase(css.charCodeAt(index + 2), 108) &&
    // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
    css.charCodeAt(index + 3) === 40
  );
}

function isUrlPrefixUnit(css: string, index: Offset): boolean {
  //@ verify
  //@ pure
  return isUrlStartAt(css, index - 1) || isUrlStartAt(css, index - 2) || isUrlStartAt(css, index - 3);
}

function stepNormal(css: string, index: Offset, unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  if (unit === 92) return 'normal-escape';
  if (unit === 47) return 'slash';
  if (unit === 34) return 'double-string';
  if (unit === 39) return 'single-string';
  if (isUrlStartAt(css, index)) return 'url-pre';
  return 'normal';
}

/** Advances the lexical state by one code unit. Example: a slash starts `slash`. */
export function stepLexState(state: LexState, css: string, index: Offset): LexState {
  //@ verify
  //@ pure
  if (index < 0 || index >= css.length) return state;
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  const unit = css.charCodeAt(index);
  if (state === 'normal') return stepNormal(css, index, unit);
  if (state === 'normal-escape') return 'normal';
  if (state === 'slash') return stepSlash(css, index, unit);
  return stepContainer(state, css, index, unit);
}

function stepSlash(css: string, index: Offset, unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  return unit === 42 ? 'comment' : stepNormal(css, index, unit);
}

function stepContainer(state: LexState, css: string, index: Offset, unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  if (state === 'comment' || state === 'comment-star') return stepComment(state, unit);
  if (state === 'url-escape') return 'url';
  if (state === 'url-pre' || state === 'url') return stepUrl(state, css, index, unit);
  return stepString(state, unit);
}

function stepComment(state: LexState, unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  if (state === 'comment-star' && unit === 47) return 'normal';
  return unit === 42 ? 'comment-star' : 'comment';
}

function stepUrl(state: LexState, css: string, index: Offset, unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  if (state === 'url-pre') {
    if (isUrlPrefixUnit(css, index) || isWhitespace(unit)) return 'url-pre';
    if (isQuote(unit)) return stepNormal(css, index, unit);
  }
  return stepUrlBody(unit);
}

function stepUrlBody(unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  if (unit === 92) return 'url-escape';
  return unit === 41 ? 'normal' : 'url';
}

function stepString(state: LexState, unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  if (state === 'single-escape') return 'single-string';
  if (state === 'double-escape') return 'double-string';
  return stepQuotedText(state, unit);
}

function stepQuotedText(state: LexState, unit: CodeUnit): LexState {
  //@ verify
  //@ pure
  if (unit === 92) return state === 'single-string' ? 'single-escape' : 'double-escape';
  const delimiter = state === 'single-string' ? 39 : 34;
  return unit === delimiter || isBadStringNewline(unit) ? 'normal' : state;
}

/** State before offset `index`. Example: `lexStateAt('/*x', 2)` is `comment`. */
export function lexStateAt(css: string, index: Offset): LexState {
  //@ verify
  //@ pure
  //@ requires 0 <= index && index <= css.length
  //@ decreases index
  if (index <= 0) return 'normal';
  return stepLexState(lexStateAt(css, index - 1), css, index - 1);
}

/** Exclusive end of an identifier run. Example: `identRunEnd('abc)', 0)` is 3. */
export function identRunEnd(css: string, start: Offset): number {
  //@ verify
  //@ pure
  //@ decreases css.length - start
  if (start < 0) return 0;
  if (start >= css.length) return start;
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  if (!isIdentUnit(css.charCodeAt(start))) return start;
  return identRunEnd(css, start + 1);
}

function isLeadingUnit(unit: CodeUnit): boolean {
  //@ verify
  //@ pure
  return isAsciiLetter(unit) || unit === 95 || unit >= 128;
}

function isIdentStartAt(css: string, index: Offset): boolean {
  //@ verify
  //@ pure
  if (index < 0 || index >= css.length) return false;
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  const unit = css.charCodeAt(index);
  if (isLeadingUnit(unit)) return true;
  if (unit !== 45 || index + 1 >= css.length) return false;
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  const next = css.charCodeAt(index + 1);
  return isLeadingUnit(next);
}

function isNormalAt(state: LexState, css: string, index: Offset): boolean {
  //@ verify
  //@ pure
  if (state === 'normal') return true;
  if (state !== 'slash') return false;
  if (index < 0 || index >= css.length) return false;
  // A slash not followed by `*` is reprocessed as ordinary input.
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  return css.charCodeAt(index) !== 42;
}

function isTokenStartInState(state: LexState, css: string, index: Offset): boolean {
  //@ verify
  //@ pure
  if (index < 0 || index + 1 >= css.length) return false;
  if (!isNormalAt(state, css, index)) return false;
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  return css.charCodeAt(index) === 46 && isIdentStartAt(css, index + 1);
}

function hasUnescapedEnd(css: string, end: Offset): boolean {
  //@ verify
  //@ pure
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  return end >= 0 && end <= css.length && (end === css.length || css.charCodeAt(end) !== 92);
}

function continuesIdentifier(css: string, index: Offset): boolean {
  //@ verify
  //@ pure
  // oxlint-disable-next-line unicorn/prefer-code-point -- UTF-16 code units are the proof model.
  return index >= 0 && index < css.length && isIdentUnit(css.charCodeAt(index));
}

/** Whether a token begins at `index`. Example: `.a` begins at offset zero. */
export function isTokenStartAt(css: string, index: Offset): boolean {
  //@ verify
  //@ pure
  return (
    index >= 0 &&
    index < css.length &&
    isTokenStartInState(lexStateAt(css, index), css, index) &&
    hasUnescapedEnd(css, identRunEnd(css, index + 1))
  );
}

/** Constructs a typed token for the scanner and its proof translation. */
export function makeClassToken(name: string, start: Offset): ClassToken {
  //@ verify
  //@ pure
  return {name, start};
}

/** Pure prefix specification. Example: `classTokensSpec('.a', 2)` is `[{name: 'a', start: 0}]`. */
export function classTokensSpec(css: string, count: Offset): readonly ClassToken[] {
  //@ verify
  //@ pure
  //@ requires 0 <= count && count <= css.length
  //@ decreases count
  if (count <= 0) return [];
  const index = count - 1;
  const preceding = classTokensSpec(css, index);
  if (!isTokenStartAt(css, index)) return preceding;
  const end = identRunEnd(css, index + 1);
  if (end < index + 1 || end > css.length) return preceding;
  return [...preceding, makeClassToken(css.slice(index + 1, end), index)];
}

/** Scans in source order. Example: `scanClassTokens('.a.b')` yields `a`, `b`. */
export function scanClassTokens(css: string): readonly ClassToken[] {
  //@ verify
  //@ ensures \result === classTokensSpec(css, css.length)
  const tokens: ClassToken[] = [];
  let state: LexState = 'normal';
  let index = 0;
  while (index < css.length) {
    //@ invariant 0 <= index && index <= css.length
    //@ invariant state === lexStateAt(css, index)
    //@ invariant tokens === classTokensSpec(css, index)
    if (isTokenStartInState(state, css, index)) {
      let end = index + 1;
      while (end < css.length && continuesIdentifier(css, end)) {
        //@ invariant index + 1 <= end && end <= css.length
        //@ invariant identRunEnd(css,index+1) === identRunEnd(css,end)
        end += 1;
      }
      if (hasUnescapedEnd(css, end)) tokens.push(makeClassToken(css.slice(index + 1, end), index));
    }
    state = stepLexState(state, css, index);
    index += 1;
  }
  return tokens;
}
