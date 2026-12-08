import { createHash, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { collectDocumentImages, criticDocument, type CriticReport } from "@editorial/critic";
import {
  assertWithinWorkspace, compareManifests, createManifest, describeTemplate, parseMarkdownWithSources, realPathOfNearestExisting,
  renderDocumentAsync, type SourceLines,
} from "@editorial/layout-engine";
import {
  editorialDocumentIdSchema, editorialDocumentSchema, listItemBlocks, nodeText,
  type EditorialDocument, type EditorialMode, type EditorialNode, type EditorialTheme, type EditorialTemplate,
} from "@editorial/semantic-schema";
import { z } from "zod";
import { renderProof, reviewPanel, REVIEW_PLACEHOLDER } from "./proof.ts";
import { patchDocumentNode, type JsonPatchOperation } from "./patch.ts";

const revisionId = z.string().regex(/^r-\d{4,}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const archiveId = z.string().regex(/^source-[a-f0-9-]{36}$/);
const knownFile = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const artifact = z.object({ file: knownFile, sha256: digest });
const asset = z.object({ file: z.string(), sha256: digest });
const pageList = z.array(z.number().int().positive());
const originsSchema = z.record(z.string(), z.tuple([z.number().int().positive(), z.number().int().positive()]));

const revisionSchema = z.object({
  revision: revisionId,
  parent: revisionId.nullable(),
  kind: z.enum(["import", "patch", "restore"]),
  restoredFrom: revisionId.optional(),
  request: z.object({ id: z.string(), hash: digest }).optional(),
  createdAt: z.string(),
  changedNodes: z.array(z.string()),
  pages: z.object({ changed: pageList, added: pageList, removed: pageList }),
  pageCount: z.number().int().positive(),
  previews: z.array(knownFile),
  artifacts: z.array(artifact),
});

const receipt = z.object({ page: z.number().int().positive(), reviewer: z.string().trim().min(1).max(100), revision: revisionId, at: z.string(), sha256: digest });
const reviewLedger = z.object({ pages: z.array(receipt), proof: artifact.optional() });
const stateSchema = z.object({
  version: z.literal(1),
  id: editorialDocumentIdSchema,
  archive: archiveId,
  sourceHash: digest,
  originsHash: digest,
  assets: z.array(asset),
  revisions: z.array(z.object({ revision: revisionId, sha256: digest })),
  head: revisionId,
  published: revisionId.nullable(),
  reviews: z.record(z.string(), reviewLedger).default({}),
  releases: z.array(z.object({ revision: revisionId, previous: revisionId.nullable(), at: z.string() })),
});

type ProjectState = z.infer<typeof stateSchema>;
type Revision = z.infer<typeof revisionSchema>;

interface ImportInput {
  id: string;
  markdown: string;
  mode?: EditorialMode;
  theme?: EditorialTheme;
  template?: EditorialTemplate;
  assetRoot?: string;
}

interface EditInput {
  id: string;
  baseRevision: string;
  requestId?: string;
}

interface PatchInput extends EditInput {
  nodeId: string;
  patch: JsonPatchOperation[];
}

interface RestoreInput extends EditInput {
  targetRevision: string;
}

interface PublishInput {
  id: string;
  revision: string;
}

function sha256(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function json(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file: string, data: unknown): void {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", flush: true });
}

function assertDigest(file: string, expected: string): void {
  if (!existsSync(file) || sha256(readFileSync(file)) !== expected) {
    throw new Error(`Artifact digest mismatch: ${basename(file)}`);
  }
}

function requestDigest(input: unknown): string {
  return sha256(JSON.stringify(input, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value));
}

function* nodesOf(children: EditorialNode[]): Generator<EditorialNode> {
  for (const node of children) {
    yield node;
    if (node.type === "list") {
      for (const item of node.items) yield* nodesOf(listItemBlocks(item));
    }
  }
}

function importWithPermanentIds(input: ImportInput) {
  const { document, sources } = parseMarkdownWithSources(input.markdown, input);
  const origins: Record<string, SourceLines> = {};
  let ordinal = 0;
  for (const node of nodesOf(document.children)) {
    const source = sources[node.id];
    node.id = `n-${String(++ordinal).padStart(4, "0")}`;
    if (source) origins[node.id] = source;
  }
  return { document, origins };
}

function assetName(source: string, assetRoot: string): string {
  if (isAbsolute(source) || /^[a-z][a-z0-9+.-]*:/i.test(source)) throw new Error(`Asset must use a relative local path: ${source}`);
  const path = relative(assetRoot, resolve(assetRoot, source));
  if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error(`Asset must be inside its asset root: ${source}`);
  }
  return path.split(sep).join("/");
}

function assetNames(document: EditorialDocument, root: string): string[] {
  const sources = collectDocumentImages(document).map((image) => image.src);
  for (const node of nodesOf(document.children)) {
    if (node.type === "diagram" && node.kind === "svg" && node.src) sources.push(node.src);
  }
  return [...new Set(sources.map((source) => assetName(source, root)))];
}

function comparePages(
  previous: { directory: string; previews: string[] } | undefined,
  next: string,
  previews: string[],
): Revision["pages"] {
  const pagesOnly = (directory: string, files: string[]) => {
    const manifest = createManifest(directory);
    const names = new Set(files);
    return { ...manifest, artifacts: manifest.artifacts.filter((entry) => names.has(entry.path)) };
  };
  const right = pagesOnly(next, previews);
  const left = previous ? pagesOnly(previous.directory, previous.previews) : { ...right, artifacts: [] };
  const comparison = compareManifests(left, right, { leftRoot: previous?.directory, rightRoot: next, minMatch: 1, maxChannel: 0 });
  const pages: Revision["pages"] = { changed: [], added: [], removed: [] };
  for (const row of comparison.artifacts) {
    const match = /-page-(\d+)\.png$/.exec(row.path);
    if (!match) continue;
    const page = Number(match[1]);
    if (!row.left) pages.added.push(page);
    else if (!row.right) pages.removed.push(page);
    else if (row.status !== "passed") pages.changed.push(page);
  }
  for (const list of Object.values(pages)) list.sort((a, b) => a - b);
  return pages;
}

export class RevisionService {
  private readonly root: string;
  private readonly directory: string;

  constructor(root: string, directory = resolve(root, ".editorial/projects")) {
    this.root = realPathOfNearestExisting(root);
    this.directory = this.check(directory);
  }

  private check(path: string): string {
    return assertWithinWorkspace(this.root, path, "revision project");
  }

  private project(id: string): string {
    editorialDocumentIdSchema.parse(id);
    return this.check(resolve(this.directory, `${id.slice(0, 24)}-${sha256(id).slice(0, 16)}`));
  }

  private async lock<T>(project: string, work: () => Promise<T> | T): Promise<T> {
    mkdirSync(project, { recursive: true });
    const marker = this.check(resolve(project, ".write-lock"));
    let handle: number;
    try {
      handle = openSync(marker, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Revision project is busy: ${marker}`);
      throw error;
    }
    try {
      writeFileSync(handle, String(process.pid), "utf8");
      return await work();
    } finally {
      closeSync(handle);
      rmSync(marker, { force: true });
    }
  }

  private state(project: string, id: string): ProjectState {
    const file = this.check(resolve(project, "project.json"));
    if (!existsSync(file)) throw new Error(`Revision project not found: ${id}`);
    const state = stateSchema.parse(json(file));
    if (state.id !== id) throw new Error("Revision project id does not match its archive");
    return state;
  }

  private save(project: string, state: ProjectState): void {
    const temp = this.check(resolve(project, `.project-${randomUUID()}.json`));
    try {
      writeJson(temp, state);
      renameSync(temp, this.check(resolve(project, "project.json")));
    } finally {
      rmSync(temp, { force: true });
    }
  }

  private revisionDirectory(project: string, revision: string): string {
    return this.check(resolve(project, revisionId.parse(revision)));
  }

  private readRevision(project: string, state: ProjectState, revision: string): Revision {
    const entry = state.revisions.find((item) => item.revision === revision);
    if (!entry) throw new Error(`Revision not found: ${revision}`);
    const path = this.check(resolve(this.revisionDirectory(project, revision), "manifest.json"));
    const bytes = readFileSync(path);
    if (sha256(bytes) !== entry.sha256) throw new Error(`Artifact digest mismatch: ${revision}/manifest.json`);
    return revisionSchema.parse(JSON.parse(bytes.toString("utf8")));
  }

  private archive(project: string, state: ProjectState): string {
    return this.check(resolve(project, state.archive));
  }

  private verifyArtifacts(project: string, revision: Revision, selected?: string[]): void {
    const folder = this.revisionDirectory(project, revision.revision);
    const artifacts = new Map(revision.artifacts.map((item) => [item.file, item.sha256]));
    for (const file of selected ?? artifacts.keys()) {
      const hash = artifacts.get(file);
      if (!hash) throw new Error(`Artifact missing from manifest: ${file}`);
      assertDigest(this.check(resolve(folder, file)), hash);
    }
  }

  private verifyArchive(project: string, state: ProjectState): void {
    const archive = this.archive(project, state);
    assertDigest(this.check(resolve(archive, "source.md")), state.sourceHash);
    assertDigest(this.check(resolve(archive, "origins.json")), state.originsHash);
    for (const asset of state.assets) {
      assertDigest(this.check(resolve(archive, "assets", asset.file)), asset.sha256);
    }
  }

  private sourceDocument(project: string, revision: Revision): EditorialDocument {
    const file = this.check(resolve(this.revisionDirectory(project, revision.revision), "editable.json"));
    const entry = revision.artifacts.find((item) => item.file === "editable.json");
    if (!entry) throw new Error("Revision has no editable source");
    const bytes = readFileSync(file);
    if (sha256(bytes) !== entry.sha256) throw new Error("Artifact digest mismatch: editable.json");
    return editorialDocumentSchema.parse(JSON.parse(bytes.toString("utf8")));
  }

  private details(project: string, state: ProjectState, revision: Revision) {
    const folder = this.revisionDirectory(project, revision.revision);
    const archive = this.archive(project, state);
    const sourcesFile = this.check(resolve(archive, "origins.json"));
    assertDigest(sourcesFile, state.originsHash);
    const origins = originsSchema.parse(json(sourcesFile));
    const document = this.sourceDocument(project, revision);
    const ledger = state.reviews[revision.revision];
    if (ledger?.proof) assertDigest(this.check(resolve(folder, ledger.proof.file)), ledger.proof.sha256);
    const approved = ledger?.pages ?? [];
    const pending = revision.previews.flatMap((_, i) => approved.some(r => r.page === i+1) ? [] : [i+1]);
    return {
      ...revision,
      visualConfirmation: { revision: revision.revision, pages: approved, pending },
      id: state.id,
      mode: document.mode,
      ...(document.template ? { template: document.template, templatePlan: describeTemplate(document) } : {}),
      published: state.published,
      sourcePath: this.check(resolve(archive, "source.md")),
      pdfPath: this.check(resolve(folder, "document.pdf")),
      astPath: this.check(resolve(folder, "editable.json")),
      proofPath: this.check(resolve(folder, ledger?.proof?.file ?? "proof.html")),
      previewPaths: revision.previews.map((file) => this.check(resolve(folder, file))),
      critic: json(this.check(resolve(folder, "critic.json"))) as CriticReport,
      nodes: document.children.map((node) => ({ id: node.id, type: node.type, text: nodeText(node), sourceLines: origins[node.id] })),
    };
  }

  status(id: string) {
    const state = this.state(this.project(id), id);
    return { id, head: state.head, published: state.published, revisions: state.revisions.map((entry) => entry.revision), releases: state.releases };
  }

  show(id: string, revision?: string) {
    const project = this.project(id);
    const state = this.state(project, id);
    const draft = this.readRevision(project, state, revision ?? state.head);
    this.verifyArchive(project, state);
    this.verifyArtifacts(project, draft);
    if (draft.parent) {
      const parent = this.readRevision(project, state, draft.parent);
      this.verifyArtifacts(project, parent, ["document.pdf", ...parent.previews]);
    }
    return this.details(project, state, draft);
  }

  async importMarkdown(input: ImportInput) {
    const project = this.project(input.id);
    return this.lock(project, async () => {
      if (existsSync(this.check(resolve(project, "project.json")))) throw new Error(`Revision project already exists: ${input.id}`);
      const { document, origins } = importWithPermanentIds(input);
      const state: ProjectState = {
        version: 1, id: input.id, archive: `source-${randomUUID()}`, sourceHash: sha256(input.markdown), originsHash: "",
        assets: [], revisions: [], head: "r-0001", published: null, releases: [], reviews: {},
      };
      const archive = this.archive(project, state);
      const frozenAssets = this.check(resolve(archive, "assets"));
      try {
        mkdirSync(frozenAssets, { recursive: true });
        writeFileSync(resolve(archive, "source.md"), input.markdown, "utf8");
        const originsPath = resolve(archive, "origins.json");
        writeJson(originsPath, origins);
        state.originsHash = sha256(readFileSync(originsPath));
        const originalRoot = realPathOfNearestExisting(input.assetRoot ?? this.root);
        for (const file of assetNames(document, originalRoot)) {
          const original = assertWithinWorkspace(originalRoot, resolve(originalRoot, file), "source asset");
          const target = this.check(resolve(frozenAssets, file));
          mkdirSync(dirname(target), { recursive: true });
          copyFileSync(original, target);
          state.assets.push({ file, sha256: sha256(readFileSync(target)) });
        }
        const revision = await this.build(project, state, document, "import");
        return this.details(project, state, revision);
      } catch (error) {
        if (!existsSync(this.check(resolve(project, "project.json")))) rmSync(this.check(archive), { recursive: true, force: true });
        throw error;
      }
    });
  }

  async patch(input: PatchInput) {
    return this.edit(input, "patch", (project, state, prior) => {
      const before = this.sourceDocument(project, prior);
      const document = patchDocumentNode(before, input.nodeId, input.patch).document;
      const anchors = (source: EditorialDocument) => [...nodesOf(source.children)].map((node) => [node.id, node.type]);
      if (!isDeepStrictEqual(anchors(before), anchors(document))) {
        throw new Error("A revision patch must preserve node anchors and their types");
      }
      return { document };
    });
  }

  async restore(input: RestoreInput) {
    return this.edit(input, "restore", (project, state) => ({
      document: this.sourceDocument(project, this.readRevision(project, state, input.targetRevision)),
      restoredFrom: input.targetRevision,
    }));
  }

  private async edit(
    input: EditInput, kind: "patch" | "restore",
    transform: (project: string, state: ProjectState, prior: Revision) => { document: EditorialDocument; restoredFrom?: string },
  ) {
    const project = this.project(input.id);
    return this.lock(project, async () => {
      const state = this.state(project, input.id);
      const request = input.requestId ? { id: input.requestId, hash: requestDigest({ kind, ...input }) } : undefined;
      if (request) {
        for (const entry of state.revisions) {
          const previous = this.readRevision(project, state, entry.revision);
          if (previous.request?.id !== request.id) continue;
          if (previous.request.hash !== request.hash) throw new Error("Request id was already used for a different edit");
          return this.details(project, state, previous);
        }
      }
      if (input.baseRevision !== state.head) throw new Error(`Stale base revision: current draft is ${state.head}`);
      const parent = this.readRevision(project, state, state.head);
      const { document, restoredFrom } = transform(project, state, parent);
      const revision = await this.build(project, state, document, kind, parent, restoredFrom, request);
      return this.details(project, state, revision);
    });
  }

  private async build(
    project: string, state: ProjectState, document: EditorialDocument, kind: Revision["kind"],
    parent?: Revision, restoredFrom?: string, request?: Revision["request"],
  ): Promise<Revision> {
    this.verifyArchive(project, state);
    if (parent) this.verifyArtifacts(project, parent, ["document.pdf", ...parent.previews]);
    const archive = this.archive(project, state);
    const assetRoot = this.check(resolve(archive, "assets"));
    const assets = new Set(state.assets.map((asset) => asset.file));
    for (const file of assetNames(document, assetRoot)) {
      if (!assets.has(file)) throw new Error(`Asset is not part of the locked import: ${file}`);
    }
    const revision = `r-${String(state.revisions.length + 1).padStart(4, "0")}`;
    const staging = this.check(mkdtempSync(resolve(project, ".draft-")));
    try {
      const rendered = await renderDocumentAsync(document, {
        root: this.root, assetRoot, output: resolve(staging, "document.pdf"),
      });
      const critic = criticDocument(rendered.renderedDocument, { root: this.root, assetRoot, pdfPath: rendered.pdfPath });
      writeJson(resolve(staging, "critic.json"), critic);
      writeJson(resolve(staging, "editable.json"), document);
      const previous = parent ? { directory: this.revisionDirectory(project, parent.revision), previews: parent.previews } : undefined;
      const original = parent ? this.sourceDocument(project, parent) : undefined;
      const originalNodes = new Map(original ? [...nodesOf(original.children)].map((node) => [node.id, node]) : []);
      const changedNodes = [...nodesOf(document.children)]
        .filter((node) => !isDeepStrictEqual(node, originalNodes.get(node.id)))
        .map((node) => node.id);
      const previews = rendered.previewPaths.map((path) => basename(path));
      const pages = comparePages(previous, staging, previews);
      const diagnosticPages = [...critic.errors, ...critic.warnings].flatMap(issue => issue.page && issue.page <= previews.length ? [issue.page] : []);
      const visualPages = [...new Set([...pages.changed, ...pages.added, ...pages.removed, ...diagnosticPages])].sort((a, b) => a - b);
      const revisedNodes = new Map([...nodesOf(document.children)].map((node) => [node.id, node]));
      const inherited = (parent && state.reviews[parent.revision]?.pages || []).filter(r => previews[r.page-1] &&
        !pages.changed.includes(r.page) && !pages.added.includes(r.page) &&
        sha256(readFileSync(resolve(staging, previews[r.page-1]))) === r.sha256);
      const proof = renderProof({
        title: document.title, revision, archive: state.archive, previous: parent?.revision,
        pageCount: rendered.pageCount, critic,
        pages: visualPages.map((page) => ({ page, before: parent?.previews[page - 1], after: previews[page - 1] })),
        changes: parent ? changedNodes.map((id) => {
          const oldNode = originalNodes.get(id);
          const newNode = revisedNodes.get(id);
          const before = oldNode ? nodeText(oldNode) : "";
          const after = newNode ? nodeText(newNode) : "";
          if (before === after) {
            return { id, before: JSON.stringify(oldNode, null, 2) ?? "", after: JSON.stringify(newNode, null, 2) ?? "" };
          }
          return { id, before, after };
        }) : [],
      });
      writeFileSync(resolve(staging, "proof.html"), proof.replace(REVIEW_PLACEHOLDER, REVIEW_PLACEHOLDER + reviewPanel(inherited, previews.length) + REVIEW_PLACEHOLDER), "utf8");
      const artifacts = readdirSync(staging, { withFileTypes: true }).filter((file) => file.isFile()).map(({ name }) =>
        ({ file: name, sha256: sha256(readFileSync(resolve(staging, name))) }));
      const result: Revision = {
        revision, parent: parent?.revision ?? null, kind, restoredFrom, request, createdAt: new Date().toISOString(),
        changedNodes, pages, pageCount: rendered.pageCount, previews, artifacts,
      };
      const metadata = resolve(staging, "manifest.json");
      writeJson(metadata, result);
      const hash = sha256(readFileSync(metadata));
      const target = this.revisionDirectory(project, revision);
      // An interrupted save may leave an unreferenced directory. Park it without overwriting any revision.
      if (existsSync(target)) renameSync(target, this.check(resolve(project, `.interrupted-${revision}-${randomUUID()}`)));
      renameSync(staging, target);
      state.revisions.push({ revision, sha256: hash });
      state.head = revision;
      state.reviews[revision] = { pages: inherited };
      this.save(project, state);
      return result;
    } finally {
      rmSync(this.check(staging), { recursive: true, force: true });
    }
  }

  /** Local, self-attested visual inspection; not an authenticated identity or a VLM score. */
  async review(input: PublishInput & { reviewer: string; pages: number[] }) {
    const project = this.project(input.id);
    return this.lock(project, () => {
      const state = this.state(project, input.id);
      if (input.revision !== state.head) throw new Error("Visual confirmation requires the current draft");
      const revision = this.readRevision(project, state, input.revision);
      const reviewer = z.string().trim().min(1).max(100).parse(input.reviewer);
      const pages = z.array(z.number().int().min(1).max(revision.pageCount)).nonempty().parse(input.pages);
      this.verifyArtifacts(project, revision);
      const folder = this.revisionDirectory(project, revision.revision);
      const old = state.reviews[revision.revision];
      if (old?.proof) assertDigest(this.check(resolve(folder, old.proof.file)), old.proof.sha256);
      const byPage = new Map((old?.pages ?? []).map(r => [r.page,r]));
      const at = new Date().toISOString();
      for (const page of new Set(pages)) {
        const entry = revision.artifacts.find(a => a.file === revision.previews[page - 1]);
        if (!entry) throw new Error("Preview is missing from the revision manifest");
        byPage.set(page, { page, reviewer, at, sha256: entry.sha256, revision: revision.revision });
      }
      const rows = [...byPage.values()].sort((a,b) => a.page - b.page);
      const base = readFileSync(this.check(resolve(folder, "proof.html")), "utf8");
      const sections = base.split(REVIEW_PLACEHOLDER);
      const panel = reviewPanel(rows, revision.pageCount);
      // Earlier immutable proofs have no placeholder; their receipts still live in a separate snapshot.
      const html = sections.length === 3 ? sections[0] + panel + sections[2] : base.replace("</main>", panel + "</main>");
      const hash = sha256(html);
      const file = `proof-reviewed-${hash}.html`;
      const snapshot = this.check(resolve(folder,file));
      if (existsSync(snapshot)) assertDigest(snapshot,hash);
      else writeFileSync(snapshot, html, { encoding: "utf8", flag: "wx" });
      state.reviews[revision.revision] = { pages: rows, proof: { file, sha256: hash } };
      this.save(project,state);
      return this.details(project,state,revision);
    });
  }

  async publish(input: PublishInput) {
    const project = this.project(input.id);
    return this.lock(project, () => {
      const state = this.state(project, input.id);
      if (input.revision !== state.head) throw new Error(`Only the current draft may be published: ${state.head}`);
      const revision = this.readRevision(project, state, input.revision);
      this.verifyArchive(project, state);
      this.verifyArtifacts(project, revision);
      if (revision.parent) {
        const parent = this.readRevision(project, state, revision.parent);
        this.verifyArtifacts(project, parent, ["document.pdf", ...parent.previews]);
      }
      const info = this.details(project, state, revision);
      if (info.critic.errors.length) throw new Error(`Critic blocks publication: ${info.critic.errors.map((error) => error.message).join("; ")}`);
      if (info.visualConfirmation.pending.length && state.published !== input.revision) throw new Error(`Visual review required for pages: ${info.visualConfirmation.pending.join(", ")}`);
      if (state.published !== input.revision) {
        state.releases.push({ revision: input.revision, previous: state.published, at: new Date().toISOString() });
        state.published = input.revision;
        this.save(project, state);
      }
      return { ...info, published: state.published };
    });
  }
}
