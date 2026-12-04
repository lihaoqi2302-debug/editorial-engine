import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot, generateTypst, parseMarkdown, renderMarkdown, type TypstRenderOptions } from "../src/index.ts";

const root = findProjectRoot();
const markdown = readFileSync(resolve(root, "examples/advanced.md"), "utf8");
const typstOptions: TypstRenderOptions = {
  tokensPath: "tokens.typ",
  primitivesPath: "primitives.typ",
  resolveImage: (src) => `resolved/${src}`,
  resolveDiagram: () => "unused.svg",
};

function layoutFence(value: unknown): string {
  return `\`\`\`layout\n${JSON.stringify(value)}\n\`\`\``;
}

test("parses layout fences into the four advanced AST nodes", () => {
  const document = parseMarkdown(markdown);
  assert.equal(document.mode, "a4");
  assert.deepEqual(
    document.children.map((node) => node.type),
    ["feature-spread", "thesis-page", "cross-grid", "advanced-image"],
  );
  const [spread, thesis, grid, image] = document.children;
  assert.ok(spread.type === "feature-spread");
  assert.equal(spread.image.src, "assets/architecture.svg");
  assert.equal(spread.image.fit, "cover");
  assert.equal(spread.continuationTitle, "同一组证据，另一种阅读入口");
  assert.ok(thesis.type === "thesis-page");
  assert.ok(thesis.number === "03");
  assert.ok(grid.type === "cross-grid");
  assert.equal(grid.cells[1].kind, "image");
  assert.equal(grid.cells[3].kind, "article");
  assert.ok(image.type === "advanced-image");
  assert.equal(image.height, "120mm");
  assert.equal(image.fit, "contain");
});

test("maps every advanced node to its Typst primitive with weak page breaks", () => {
  const document = parseMarkdown(markdown);
  const typst = generateTypst(document, typstOptions);
  for (const primitive of [
    "#editorial-adv-feature-spread(",
    "#editorial-adv-thesis-page(",
    "#editorial-adv-cross-grid(",
    "#editorial-adv-image(",
    "editorial-adv-grid-cell(",
  ]) {
    assert.ok(typst.includes(primitive), `missing ${primitive}`);
  }
  assert.ok(typst.includes('"resolved/assets/architecture.svg"'));
  assert.ok(typst.includes("image-ratio: 0.58"));
  assert.ok(typst.includes("height: 211mm"));
  assert.equal((typst.match(/#pagebreak\(weak: true\)/g) ?? []).length, 8);
  assert.equal((typst.match(/#pagebreak\(\)/g) ?? []).length, 1);
});

test("rejects layout JSON that violates the advanced node contract", () => {
  assert.throws(() => parseMarkdown(layoutFence({ type: "hero-page" })), /Layout type/);
  assert.throws(
    () => parseMarkdown(layoutFence({ type: "advanced-image", src: "assets/architecture.svg" })),
    /height/,
  );
  assert.throws(
    () => parseMarkdown(layoutFence({
      type: "feature-spread",
      kicker: "K",
      title: "T",
      body: [{ type: "text", text: "B" }],
      image: { src: "a.svg" },
      imageRatio: 1,
    })),
    /imageRatio/,
  );
  assert.throws(
    () => parseMarkdown(layoutFence({
      type: "cross-grid",
      cells: [
        { kind: "article", label: "L", title: "T", body: [{ type: "text", text: "B" }] },
        { kind: "image", src: "a.svg" },
      ],
    })),
    /cells|expected array/i,
  );
});

test("rejects advanced layout nodes in deck documents", () => {
  const document = parseMarkdown(markdown);
  assert.throws(
    () => generateTypst({ ...document, mode: "deck" }, typstOptions),
    /only supported in a4/,
  );
});

test("renders the advanced Markdown sample to six pages", () => {
  const result = renderMarkdown(markdown, {}, {
    root,
    assetRoot: resolve(root, "examples"),
    output: resolve(root, ".editorial/test-output/advanced.pdf"),
    preview: false,
  });
  assert.equal(result.pageCount, 6);
  assert.ok(result.bytes > 10_000);
  const typst = readFileSync(result.typstPath, "utf8");
  assert.ok(typst.includes("#editorial-adv-feature-spread("));
});
