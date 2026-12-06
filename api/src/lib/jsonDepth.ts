/** Deepest object/array nesting a JSON request body may have. */
export const MAX_JSON_DEPTH = 32;

/**
 * Return true when the JSON text nests objects/arrays deeper than `maxDepth`.
 *
 * Scans the raw text instead of parsing it, so a hostile body (e.g. 10 000
 * nested arrays) is rejected before JSON.parse or schema validation can
 * overflow the stack. Brackets inside strings are ignored. Malformed JSON is
 * not judged here; the parser reports it.
 */
export function exceedsJsonDepth(text: string, maxDepth = MAX_JSON_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inString) {
      if (ch === 0x5c /* \ */) i++;
      else if (ch === 0x22 /* " */) inString = false;
      continue;
    }
    if (ch === 0x22) inString = true;
    else if (ch === 0x7b /* { */ || ch === 0x5b /* [ */) {
      if (++depth > maxDepth) return true;
    } else if (ch === 0x7d /* } */ || ch === 0x5d /* ] */) {
      depth--;
    }
  }
  return false;
}
