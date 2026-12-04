import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { editorialDocumentSchema } from "@editorial/semantic-schema";
import { deckMeasurementsPath, findProjectRoot, type DeckMeasurementReport } from "@editorial/layout-engine";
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
const pdfPath = values.pdf ? resolve(values.pdf) : undefined;
// A deck render writes its physical measurements next to the PDF. The report has to judge them,
// as the MCP server does; without them a deck is graded on structure alone and even a slide that
// is 80% empty passes without a single warning.
const measurementPath = pdfPath ? deckMeasurementsPath(pdfPath) : undefined;
const deckMeasurements = measurementPath && existsSync(measurementPath)
  ? JSON.parse(readFileSync(measurementPath, "utf8")) as DeckMeasurementReport
  : undefined;
const report = criticDocument(document, {
  root,
  assetRoot: values["asset-root"] ? resolve(values["asset-root"]) : dirname(astPath),
  pdfPath,
  deckMeasurements,
});
const output = resolve(values.output ?? `${astPath}.critic.json`);
writeFileSync(output, JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify({ output, ...report }, null, 2));
if (report.status === "fail") process.exitCode = 1;
