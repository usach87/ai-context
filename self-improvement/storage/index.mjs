import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, lstatSync, linkSync, mkdirSync, openSync,
  readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

// Synchronous storage contract. Keys are relative slash-delimited strings, never absolute paths.
// Future remote adapters must provide equivalent create-if-absent, locking and atomic replacement semantics.
export class LocalStorage {
  constructor(root) {
    this.root = resolve(root);
  }

  path(key = '') {
    if (typeof key !== 'string' || isAbsolute(key) || key.includes('\\') ||
        key.split('/').some(part => part === '..' || part === '.')) { throw Error('Unsafe storage key'); }
    const result = resolve(this.root, key);
    const rel = relative(this.root, result);
    if (rel.startsWith('..') || isAbsolute(rel)) { throw Error('Storage path escaped root'); }
    // Never follow symlinks inside the artifact store (including its root).
    let current = this.root;
    for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
      current = join(current, part);
      try {
        if (lstatSync(current).isSymbolicLink()) { throw Error('Symlink in artifact store'); }
      } catch (error) {
        if (error.code !== 'ENOENT') { throw error; }
      }
    }
    return result;
  }

  exists(key) { return existsSync(this.path(key)); }
  read(key) { return readFileSync(this.path(key), 'utf8'); }
  list(key = '') { return readdirSync(this.path(key)); }
  mkdir(key = '') { mkdirSync(this.path(key), { recursive: true, mode: 0o700 }); }
  remove(key) { rmSync(this.path(key)); }
  create(key, text) { writeFileSync(this.path(key), text, { flag: 'wx', mode: 0o600 }); }
  append(key, text) { appendFileSync(this.path(key), text, { mode: 0o600 }); }
  write(key, text) {
    const path = this.path(key);
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
      renameSync(temp, path);
    } finally { rmSync(temp, { force: true }); }
  }
  writeOnce(key, text) {
    const path = this.path(key);
    if (this.exists(key)) {
      if (this.read(key) !== text) { throw Error('Immutable artifact conflict: ' + key); }
      return;
    }
    const temp = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
      try { linkSync(temp, path); }
      catch (error) {
        if (error.code !== 'EEXIST' || this.read(key) !== text) { throw error; }
      }
    } finally { rmSync(temp, { force: true }); }
  }
  withLock(key, fn) {
    const path = this.path(key);
    let fd;
    try { fd = openSync(path, 'wx', 0o600); }
    catch (error) {
      if (error.code === 'EEXIST') { throw Error('Storage locked: ' + key); }
      throw error;
    }
    try { return fn(); }
    finally { closeSync(fd); rmSync(path); }
  }
  scope(key) { return new LocalStorage(this.path(key)); }
}

export const asStorage = state => typeof state === 'string' ? new LocalStorage(state) : state;
