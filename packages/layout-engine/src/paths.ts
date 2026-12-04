import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * Real-path boundary helpers.
 *
 * The lexical `resolve` + `relative` check used to guard assets and outputs only inspects the
 * spelling of a path. A junction or symlink inside the workspace can point anywhere (`mklink /J`,
 * no elevation needed on Windows), so the spelling stays inside while the actual bytes live
 * outside. Every boundary decision must therefore be made on `realpath` results.
 */

const PARENT_SEGMENT = "..";
const CURRENT_SEGMENT = ".";

/**
 * Resolves `target` to a real path without requiring the target itself to exist.
 *
 * Existing paths are passed through `realpathSync`. For paths that do not exist yet, the nearest
 * existing ancestor is resolved with `realpathSync` and the remaining segments (which can only be
 * plain names, because `resolve` already normalized the input) are appended to it. This is what
 * makes an output such as `.editorial/tmp/<junction>/out.pdf` resolve outside the workspace: the
 * junction exists, so its real target is used as the base.
 */
export function realPathOfNearestExisting(target: string): string {
  const absolute = resolve(target);
  const pending: string[] = [];
  let current = absolute;
  for (;;) {
    if (existsSync(current)) {
      const real = realpathSync(current);
      if (!pending.length) return real;
      // Rebuild the missing tail on top of the resolved ancestor.
      return resolve(real, ...pending.reverse());
    }
    const parent = dirname(current);
    if (parent === current) {
      // Reached the filesystem root without finding anything that exists.
      return absolute;
    }
    const segment = basename(current);
    if (segment === PARENT_SEGMENT || segment === CURRENT_SEGMENT || segment === "") {
      // Defensive: `resolve` normalizes these away, a rebuilt path must never contain them.
      throw new Error(`Cannot rebuild a real path from unnormalized segment "${segment}" in ${target}`);
    }
    pending.push(segment);
    current = parent;
  }
}

function comparablePath(value: string): string {
  const normalized = resolve(value);
  // NTFS is case-insensitive, so `C:\Repo` and `c:\repo` are the same directory.
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/**
 * True when `childReal` is `parentReal` itself or lives underneath it.
 *
 * Both inputs must already be real paths (see `realPathOfNearestExisting`). The comparison is
 * segment based via `path.relative`, so `C:\repo-shadow` is not "inside" `C:\repo`, and it accepts
 * mixed separators and (on Windows) any casing.
 */
export function isWithinRealPath(parentReal: string, childReal: string): boolean {
  if (!parentReal || !childReal) return false;
  let path: string;
  try {
    path = relative(comparablePath(parentReal), comparablePath(childReal));
  } catch {
    // e.g. different Windows drives: `relative` throws instead of returning an absolute path.
    return false;
  }
  if (path === "") return true;
  if (isAbsolute(path)) return false;
  const segments = path.split(sep);
  return segments[0] !== PARENT_SEGMENT && !path.startsWith(`..${sep}`) && path !== PARENT_SEGMENT;
}

export interface BoundaryDetails {
  /** Caller supplied label used as the error message subject ("output", "asset_root", ...). */
  label: string;
  /** The path exactly as the caller supplied it, after `resolve`. */
  target: string;
  /** `realPathOfNearestExisting(target)`. */
  realPath: string;
  /** The real workspace root the target was checked against. */
  rootReal: string;
}

export type BoundaryMessageBuilder = (details: BoundaryDetails) => string;

/**
 * Resolves `target` with real-path semantics and throws unless it stays inside `realRoot`.
 *
 * Returns the resolved real path, so callers can keep working on it (and compare further paths
 * against it). `messageBuilder` lets call sites keep their historical wording while still
 * reporting both the original and the resolved path.
 */
export function assertWithinWorkspace(
  realRoot: string,
  target: string,
  label: string,
  messageBuilder?: BoundaryMessageBuilder,
): string {
  const resolvedTarget = resolve(target);
  const realPath = realPathOfNearestExisting(resolvedTarget);
  if (!isWithinRealPath(realRoot, realPath)) {
    const details: BoundaryDetails = { label, target: resolvedTarget, realPath, rootReal: realRoot };
    const message = messageBuilder
      ? messageBuilder(details)
      : `${label} must stay inside the editorial-engine workspace: ${resolvedTarget} (resolved real path: ${realPath})`;
    throw new Error(message);
  }
  return realPath;
}

/**
 * Revalidates a path immediately before a filesystem read or write. The first
 * check rejects ordinary traversal and existing links; this final check keeps a
 * newly introduced junction in the missing tail from being followed silently.
 * Callers should use the resolved path returned by this function, not the old
 * lexical spelling, for the subsequent operation.
 */
export function checkedWorkspacePath(
  realRoot: string,
  target: string,
  label: string,
  messageBuilder?: BoundaryMessageBuilder,
): string {
  return assertWithinWorkspace(realRoot, resolve(target), label, messageBuilder);
}
