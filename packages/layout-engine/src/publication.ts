import { copyFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { assertWithinWorkspace } from "./paths.ts";

export interface OutputChange {
  target: string;
  staged?: string;
}

/**
 * Publish one prepared revision. Existing files are backed up before any edits,
 * and each replacement is a rename. On an I/O exception, restore applied changes
 * in reverse order. The calling render must hold its output queue when asynchronous.
 */
export function publishOutputChanges(root: string, backupDirectory: string, changes: OutputChange[]): void {
  const backupDir = assertWithinWorkspace(root, backupDirectory, "publication backup directory");
  mkdirSync(backupDir, { recursive: true });
  const destinations = new Set<string>();
  const prepared = changes.map(({ target, staged }, index) => {
    const output = assertWithinWorkspace(root, target, "publication output");
    const key = process.platform === "win32" ? output.toLowerCase() : output;
    if (destinations.has(key)) throw new Error(`Multiple render artifacts resolve to the same output: ${output}`);
    destinations.add(key);
    const source = staged === undefined ? undefined : assertWithinWorkspace(root, staged, "staged artifact");
    if (source && !statSync(source).isFile()) throw new Error(`Staged artifact is not a file: ${source}`);
    if (!existsSync(output)) return { output, source };
    if (!statSync(output).isFile()) throw new Error(`Publication output is not a file: ${output}`);
    const backup = resolve(backupDir, String(index));
    copyFileSync(output, backup);
    return { output, source, backup };
  });
  const applied: typeof prepared = [];
  try {
    for (const item of prepared) {
      if (item.source) renameSync(item.source, item.output);
      else if (item.backup) unlinkSync(item.output);
      else continue;
      applied.push(item);
    }
  } catch (error) {
    const recoveryErrors: unknown[] = [];
    for (const { output, backup } of applied.reverse()) {
      try {
        if (backup) renameSync(backup, output);
        else unlinkSync(output);
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError);
      }
    }
    if (recoveryErrors.length) {
      throw new AggregateError([error, ...recoveryErrors], `Publication rollback was incomplete. Backups: ${backupDir}`);
    }
    throw error;
  }

  // The revision is already published. A cleanup failure must not report an
  // unsuccessful render, and the task-directory sweep can remove the leftovers.
  for (const { backup } of prepared) {
    if (!backup) continue;
    try { unlinkSync(backup); } catch { /* Retained for the task-directory sweep. */ }
  }
}
