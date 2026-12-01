import { z } from 'zod';

/**
 * Text Postgres can store: no NUL (text and jsonb refuse it) and no lone UTF-16 surrogate (jsonb
 * refuses the escape, text would silently replace it). One such character in one event must not
 * turn a whole ingest batch into a 500 (QA P1-2).
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export const isStorableText = (s: string): boolean =>
  !s.includes('\u0000') && !LONE_SURROGATE.test(s);

export const text = (min: number, max: number) =>
  z.string().min(min).max(max).refine(isStorableText, 'must not contain NUL or a lone surrogate');

/** Nesting deeper than this is refused before any recursive parsing (zod, JSON.stringify). */
export const MAX_JSON_DEPTH = 32;

/**
 * What makes a JSON value unstorable, or null. Iterative, so a value nested thousands of levels
 * deep cannot overflow the stack while being checked.
 */
export function inspectJson(value: unknown, maxDepth = MAX_JSON_DEPTH): string | null {
  const stack: { v: unknown; depth: number }[] = [{ v: value, depth: 0 }];
  while (stack.length > 0) {
    const { v, depth } = stack.pop()!;
    if (typeof v === 'string') {
      if (!isStorableText(v)) return 'a string contains NUL or a lone surrogate';
      continue;
    }
    if (v === null || typeof v !== 'object') continue;
    if (depth >= maxDepth) return `nested deeper than ${maxDepth} levels`;
    if (Array.isArray(v)) {
      for (const x of v) stack.push({ v: x, depth: depth + 1 });
    } else {
      for (const [k, x] of Object.entries(v)) {
        if (!isStorableText(k)) return 'a key contains NUL or a lone surrogate';
        stack.push({ v: x, depth: depth + 1 });
      }
    }
  }
  return null;
}

const clean = (s: string) =>
  s.replaceAll('\u0000', '\uFFFD').replace(new RegExp(LONE_SURROGATE, 'g'), '\uFFFD');

/**
 * A storable copy of any JSON value, for diagnostics (a parked event's raw body): NUL and lone
 * surrogates become U+FFFD, nesting below `maxDepth` is cut. Iterative, like inspectJson.
 */
export function sanitizeJson(value: unknown, maxDepth = MAX_JSON_DEPTH): unknown {
  const root: { v: unknown } = { v: undefined };
  const stack: { src: unknown; set: (x: unknown) => void; depth: number }[] = [
    { src: value, set: (x) => (root.v = x), depth: 0 },
  ];
  while (stack.length > 0) {
    const { src, set, depth } = stack.pop()!;
    if (typeof src === 'string') set(clean(src));
    else if (src === null || typeof src !== 'object') set(src === undefined ? null : src);
    else if (depth >= maxDepth) set(`[nested deeper than ${maxDepth} levels]`);
    else if (Array.isArray(src)) {
      const out: unknown[] = new Array(src.length);
      set(out);
      src.forEach((x, i) => stack.push({ src: x, set: (y) => (out[i] = y), depth: depth + 1 }));
    } else {
      const out: Record<string, unknown> = {};
      set(out);
      for (const [k, x] of Object.entries(src))
        stack.push({ src: x, set: (y) => (out[clean(k)] = y), depth: depth + 1 });
    }
  }
  return root.v;
}
