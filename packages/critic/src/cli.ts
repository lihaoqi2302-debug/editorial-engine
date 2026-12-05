import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { editorialDocumentSchema } from "@editorial/semantic-schema";
import { findProjectRoot } from "@editorial/layout-engine";
import { criticDocument } from "./index.ts";

const { values } = parseArgs({
  options: {
    ast: { type: "string", required: true },
    pdf: { type: "string" },
    "asset-root": { type: "string" },
    output: { type: "string" },
  },
});

const root = findProjectRoot();
const astInput = values.ast;
if (!astInput) throw new Error("--ast is required");
const astPath = resolve(astInput);
const document = editorialDocumentSchema.parse(JSON.parse(readFileSync(astPath, "utf8")));
const report = criticDocument(document, {
  root,
  assetRoot: values["asset-root"] ? resolve(values["asset-root"]) : dirname(astPath),
  pdfPath: values.pdf ? resolve(values.pdf) : undefined,
});
const output = resolve(values.output ?? `${astPath}.critic.json`);
writeFileSync(output, JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify({ output, ...report }, null, 2));
if (report.status === "fail") process.exitCode = 1;
