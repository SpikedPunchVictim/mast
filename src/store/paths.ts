import { basename, dirname, join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';

/**
 * `realpath` of the nearest ancestor that exists, with the segments below it
 * appended unchanged.
 *
 * Not `realpathSync` alone, because the useful inputs usually do not exist yet —
 * a state directory is created by the run being guarded, and a `.mast` about to be
 * made is the ordinary case. Falling back to `resolve` there is not enough either:
 * `/var` and `/tmp` are symlinks on macOS, so the *root* would come back
 * canonicalised and the state directory not, and a directory inside the worktree
 * would read as outside it. Measured while writing this: that fallback refused a
 * worktree's own default `.mast` (D279).
 *
 * Where this is needed at all: an address is a string, and there are two strings
 * for one directory the moment a symlink is involved. Every comparison that decides
 * "is this path inside that one" is a string comparison, so both sides have to be
 * put in the same spelling first. The two callers are the worktree guard and the
 * watcher's scope rules.
 */
export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  const missing: string[] = [];
  for (let head = absolute; ; head = dirname(head)) {
    try {
      const real = realpathSync(head);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch {
      // Nothing on this path exists, not even its root: leave it as written.
      if (dirname(head) === head) return absolute;
      missing.push(basename(head));
    }
  }
}
