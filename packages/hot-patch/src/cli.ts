import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { projectRootFromModule } from "@editorial/layout-engine";
import { editorialModeSchema, editorialThemeSchema, editorialTemplateSchema } from "@editorial/semantic-schema";
import { RevisionService } from "./revisions.ts";

const usage = `Editorial Engine revision workflow
  npm run --silent editorial -- import  --id ID --input manuscript.md [--mode a4|deck] [--theme paper|swiss|dark] [--template knowledge-book|technical-report|project-proposal]
  npm run --silent editorial -- status  --id ID
  npm run --silent editorial -- show    --id ID [--revision REV]
  npm run --silent editorial -- patch   --id ID --base REV --node NODE --patch edits.json [--request ID]
  npm run --silent editorial -- review  --id ID --revision REV --reviewer NAME --pages 1,2,3
  npm run --silent editorial -- publish --id ID --revision REV
  npm run --silent editorial -- restore --id ID --base REV --to REV [--request ID]

From outside the checkout, run node --experimental-strip-types <absolute path to packages/hot-patch/src/cli.ts>.
Import copies referenced assets from the input directory or the explicit --asset-root.
Patch and restore create drafts. Review the required pages before publishing.`;

function readUtf8(file: string): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const [command, ...args] = argv;
  if (!command || command === "--help" || args.includes("--help")) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  const { values } = parseArgs({
    args,
    options: {
      id: { type: "string" }, input: { type: "string" }, mode: { type: "string" }, theme: { type: "string" }, template: { type: "string" },
      "asset-root": { type: "string" }, revision: { type: "string" }, base: { type: "string" },
      reviewer: { type: "string" }, pages: { type: "string" },
      node: { type: "string" }, patch: { type: "string" }, to: { type: "string" }, request: { type: "string" },
    },
  });
  const require = (name: keyof typeof values) => {
    const value = values[name];
    if (!value) throw new Error(`Missing --${name}`);
    return value;
  };
  const id = require("id");
  // Use this installation for templates and archives, while arguments stay relative to the caller.
  const service = new RevisionService(projectRootFromModule());
  let result: unknown;
  switch (command) {
    case "import": {
      const input = resolve(require("input"));
      result = await service.importMarkdown({
        id, markdown: readUtf8(input),
        mode: editorialModeSchema.optional().parse(values.mode),
        theme: editorialThemeSchema.optional().parse(values.theme),
        template: editorialTemplateSchema.optional().parse(values.template),
        assetRoot: values["asset-root"] ? resolve(values["asset-root"]) : dirname(input),
      });
      break;
    }
    case "status":
      result = service.status(id);
      break;
    case "show":
      result = service.show(id, values.revision);
      break;
    case "patch":
      result = await service.patch({
        id, baseRevision: require("base"), nodeId: require("node"),
        patch: JSON.parse(readUtf8(resolve(require("patch"))).replace(/^\uFEFF/, "")), requestId: values.request,
      });
      break;
    case "review": {
      const scope = require("pages");
      if (!/^\d+(,\d+)*$/.test(scope)) throw new Error("--pages must list inspected pages, e.g. 1,2,3");
      result = await service.review({ id, revision: require("revision"), reviewer: require("reviewer"), pages: scope.split(",").map(Number) });
      break;
    }
    case "publish":
      result = await service.publish({ id, revision: require("revision") });
      break;
    case "restore":
      result = await service.restore({
        id, baseRevision: require("base"), targetRevision: require("to"), requestId: values.request,
      });
      break;
    default:
      throw new Error(`Unknown command ${command}. Run with --help for examples.`);
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
