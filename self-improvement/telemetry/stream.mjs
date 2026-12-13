// Bounded, synchronous line streaming for agent traces. Memory depends on the selected lines,
// not on the trace size. Only complete newline-terminated lines are read; a trailing partial
// line is still being written and is outside the boundary.
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const limits = Object.freeze({
  // Guards against pathological input, not normal session size.
  maxLineBytes: 64 * 1024 * 1024,
  maxTaskBytes: 2 * 1024 * 1024 * 1024,
  maxScanFiles: 512,
  chunkBytes: 4 * 1024 * 1024,
});

const unavailableReasons = ['trace-missing', 'trace-ambiguous', 'trace-changed', 'scan-limit', 'trace-unreadable', 'no-events'];
export function classify(error) {
  if (error?.code === 'ENOENT') { return 'trace-missing'; }
  return unavailableReasons.includes(error?.message) ? error.message : 'trace-unreadable';
}
export const unavailable = reason => ({ status: 'unavailable', reason });

/**
 * Stream a trace file line by line.
 * - markers: Buffers; a line is decoded and passed to onLine only if it contains one of them.
 * - prefixAt: byte offset whose SHA-256 prefix is reported (must fall on a line boundary).
 * - budget: maximum bytes this call may read; exceeding it throws scan-limit.
 * Returns { bytes, prefix, prefixAt } where bytes is the offset after the last complete line,
 * prefix is SHA-256 of [0, bytes) and prefixAt is SHA-256 of [0, prefixAt) or null if unaligned.
 */
export function scanLines(path, { markers = [], onLine = () => {}, prefixAt = null, budget = limits.maxTaskBytes,
  maxLineBytes = limits.maxLineBytes, maxLines = Infinity } = {}) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) { throw Error('trace-unreadable'); }
  const fd = openSync(path, 'r');
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(limits.chunkBytes);
  let pending = Buffer.alloc(0);
  let offset = 0;
  let lines = 0;
  let atPrefix = prefixAt === 0 ? hash.copy().digest('hex') : null;
  try {
    for (;;) {
      if (lines >= maxLines) { break; }
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0) { break; }
      let data = pending.length ? Buffer.concat([pending, chunk.subarray(0, read)]) : chunk.subarray(0, read);
      let start = 0;
      for (let end = data.indexOf(10, start); end !== -1 && lines < maxLines; end = data.indexOf(10, start)) {
        const line = data.subarray(start, end);
        if (line.length > maxLineBytes) { throw Error('scan-limit'); }
        const lineStart = offset;
        hash.update(data.subarray(start, end + 1));
        offset += end + 1 - start;
        if (offset > budget) { throw Error('scan-limit'); }
        lines++;
        if (prefixAt !== null && offset === prefixAt) { atPrefix = hash.copy().digest('hex'); }
        if (line.length && (!markers.length || markers.some(marker => line.includes(marker)))) {
          onLine(line.toString('utf8'), lineStart);
        }
        start = end + 1;
      }
      if (lines >= maxLines) { break; }
      pending = Buffer.from(data.subarray(start));
      if (pending.length > maxLineBytes) { throw Error('scan-limit'); }
      data = null;
    }
  } finally { closeSync(fd); }
  return { bytes: offset, prefix: hash.digest('hex'), prefixAt: atPrefix };
}

/** Read and parse only the first complete line (e.g. Codex session_meta) without loading the file. */
export function firstLine(path, maxBytes = 1024 * 1024) {
  let value = null;
  scanLines(path, { onLine: line => { value = line; }, maxLines: 1, maxLineBytes: maxBytes });
  return value === null ? null : JSON.parse(value);
}

export const markers = (...values) => values.map(value => Buffer.from(value));

// Bounded model identity observation for read-only health probes. Do not retain arbitrary
// trace text or confuse a mixed historical session with a single task's model.
export function observeModel(models, value) {
  if (typeof value !== 'string' || !value.trim() || models.size >= 2) { return; }
  models.add(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(value) ? value : null);
}
export function modelObservation(models) {
  if (models.size !== 1 || models.has(null)) {
    return { status: models.has(null) ? 'invalid' : models.size ? 'mixed' : 'missing', value: null };
  }
  return { status: 'observed', value: [...models][0] };
}
