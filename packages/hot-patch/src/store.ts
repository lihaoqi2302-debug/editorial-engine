import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { editorialDocumentSchema, type EditorialDocument } from "@editorial/semantic-schema";
import { assertWithinWorkspace, realPathOfNearestExisting } from "@editorial/layout-engine";

export class DocumentStore {
  readonly root: string;
  readonly directory: string;
  private readonly workspaceReal: string;

  constructor(root: string) {
    this.workspaceReal = realPathOfNearestExisting(root);
    this.root = this.workspaceReal;
    this.directory = resolve(this.root, ".editorial/documents");
    this.directory = assertWithinWorkspace(this.workspaceReal, this.directory, "document store");
  }

  private checked(path: string): string {
    return assertWithinWorkspace(this.workspaceReal, path, "document store");
  }

  private path(id: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error(`Invalid document id: ${id}`);
    return this.checked(resolve(this.directory, `${id}.json`));
  }

  /**
   * Split maps live in a subdirectory of their own. Stored beside the documents as
   * `<id>.reflow.json`, the map of document `a` was also the stored AST of a document named
   * `a.reflow`, and clearing the map deleted that document.
   */
  private reflowPath(id: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error(`Invalid document id: ${id}`);
    return this.checked(resolve(this.directory, "reflow", `${id}.json`));
  }

  save(document: EditorialDocument): string {
    const validated = editorialDocumentSchema.parse(document);
    const directory = this.checked(this.directory);
    mkdirSync(directory, { recursive: true });
    const path = this.path(validated.id);
    writeFileSync(this.checked(path), JSON.stringify(validated, null, 2), "utf8");
    return path;
  }

  load(id: string): EditorialDocument {
    const path = this.path(id);
    if (!existsSync(path)) throw new Error(`Document not found: ${id}`);
    return editorialDocumentSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  }

  has(id: string): boolean {
    return existsSync(this.path(id));
  }

  saveReflowMap(id: string, sourceNodeMap: Record<string, string[]>): string | undefined {
    if (Object.keys(sourceNodeMap).length === 0) {
      this.clearReflowMap(id);
      return undefined;
    }
    const path = this.reflowPath(id);
    mkdirSync(this.checked(dirname(path)), { recursive: true });
    writeFileSync(this.checked(path), JSON.stringify(sourceNodeMap, null, 2), "utf8");
    return path;
  }

  /** The split map of a document, or undefined when there is none or its file is not a split map. */
  loadReflowMap(id: string): Record<string, string[]> | undefined {
    const path = this.reflowPath(id);
    if (!existsSync(path)) return undefined;
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    // Only own members, and only arrays of strings: callers index the map by a node id.
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const map: Record<string, string[]> = {};
    for (const [key, fragments] of Object.entries(value as Record<string, unknown>)) {
      if (!Array.isArray(fragments) || !fragments.every((fragment) => typeof fragment === "string")) return undefined;
      map[key] = fragments as string[];
    }
    return map;
  }

  clearReflowMap(id: string): undefined {
    const path = this.reflowPath(id);
    if (existsSync(path)) unlinkSync(path);
    return undefined;
  }
}
