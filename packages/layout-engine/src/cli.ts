import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { findProjectRoot, renderMarkdownAsync } from "./index.ts";

const { values } = parseArgs({
  options: {
    all: { type: "boolean", default: false },
    input: { type: "string" },
    mode: { type: "string" },
    theme: { type: "string" },
    output: { type: "string" },
    "asset-root": { type: "string" },
    "no-preview": { type: "boolean", default: false },
  },
});

if (values.mode && values.mode !== "a4" && values.mode !== "deck") throw new Error("--mode must be a4 or deck");
if (values.theme && !["paper", "swiss", "dark"].includes(values.theme)) throw new Error("--theme must be paper, swiss or dark");
const mode = values.mode === "a4" || values.mode === "deck" ? values.mode : undefined;
const theme = values.theme === "paper" || values.theme === "swiss" || values.theme === "dark" ? values.theme : undefined;

const root = findProjectRoot();
const jobs = values.all
  ? [
      { input: resolve(root, "examples/report.md"), output: resolve(root, "dist/report.pdf") },
      { input: resolve(root, "examples/deck.md"), output: resolve(root, "dist/deck.pdf") },
    ]
  : [{ input: resolve(values.input ?? "examples/report.md"), output: resolve(values.output ?? "dist/report.pdf") }];

for (const job of jobs) {
  const markdown = readFileSync(job.input, "utf8");
  // Async entry point: a deck render overlaps slide measurement with PDF compilation.
  const result = await renderMarkdownAsync(
    markdown,
    { mode, theme },
    {
      root,
      assetRoot: values["asset-root"] ? resolve(values["asset-root"]) : dirname(job.input),
      output: job.output,
      preview: !values["no-preview"],
    },
  );
  console.log(JSON.stringify({ input: job.input, ...result }, null, 2));
}
