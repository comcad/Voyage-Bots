/**
 * Writing a file that others may be reading or writing too (the threads of bots share data/): through a temporary file
 * of this process's and thread's own, then put in its place whole, so no one ever reads half of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { threadId } from 'node:worker_threads';

export function writeWhole(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}-${threadId}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
