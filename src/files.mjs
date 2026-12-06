/**
 * Writing a file that others may be reading or writing too (the threads of bots share data/): through a temporary file
 * of this process's and thread's own, then put in its place whole, so no one ever reads half of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { threadId } from 'node:worker_threads';

export function writeWhole(file, text) {
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}-${threadId}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  if (Date.now() - t0 > 50) console.warn(`[slow] thread ${threadId}: writing ${path.basename(file)} (${Math.round(text.length / 1024)} KB) took ${Date.now() - t0} ms`);
}
