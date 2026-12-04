import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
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

  private reflowPath(id: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error(`Invalid document id: ${id}`);
    return this.checked(resolve(this.directory, `${id}.reflow.json`));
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
    const directory = this.checked(this.directory);
    mkdirSync(directory, { recursive: true });
    const path = this.reflowPath(id);
    writeFileSync(this.checked(path), JSON.stringify(sourceNodeMap, null, 2), "utf8");
    return path;
  }

  loadReflowMap(id: string): Record<string, string[]> | undefined {
    const path = this.reflowPath(id);
    if (!existsSync(path)) return undefined;
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, string[]>;
  }

  clearReflowMap(id: string): undefined {
    const path = this.reflowPath(id);
    if (existsSync(path)) unlinkSync(path);
    return undefined;
  }
}
