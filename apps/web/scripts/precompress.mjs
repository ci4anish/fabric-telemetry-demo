// After `vite build`: writes a .br and a .gz next to every file in dist/assets, so the api serves
// them with @fastify/static's `preCompressed` and never compresses at request time (which would
// also catch the text/event-stream and buffer the live stream). node:zlib only, no dependency.
/* global process, console */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const COMPRESSED = new Set(['.br', '.gz']);

/**
 * Compresses each file in `dir` (recursively). A variant is kept only when it is smaller than the
 * original (fonts and images barely shrink), so the server falls back to the plain file.
 * Returns what was written, for the build log and the tests.
 */
export function precompress(dir) {
  const written = [];
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) {
      written.push(...precompress(file));
      continue;
    }
    if (COMPRESSED.has(path.extname(name))) continue;
    const plain = readFileSync(file);
    const variants = {
      '.br': brotliCompressSync(plain, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
          [constants.BROTLI_PARAM_SIZE_HINT]: plain.length,
        },
      }),
      '.gz': gzipSync(plain, { level: 9 }),
    };
    for (const [ext, body] of Object.entries(variants)) {
      if (body.length >= plain.length) continue;
      writeFileSync(file + ext, body);
      written.push({ file: file + ext, bytes: body.length, plainBytes: plain.length });
    }
  }
  return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const assets = path.resolve(fileURLToPath(import.meta.url), '../../dist/assets');
  for (const w of precompress(assets))
    console.log(`${path.relative(assets, w.file)}  ${w.plainBytes} → ${w.bytes} bytes`);
}
