import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot } from "@editorial/layout-engine";
import { reportLayoutQuery, reportLayoutSchema } from "../../layout-engine/src/report-layout.ts";
import { checkFrames, GEOMETRY_EPS, PT_PER_MM } from "../src/frame-check.ts";

test("actual Typst frames: overlapping pair on page 1, merely touching pair on page 2", t => {
  const root = findProjectRoot(), parent = resolve(root, ".editorial/test-output");
  mkdirSync(parent,{ recursive: true });
  const dir = mkdtempSync(resolve(parent, "placed-frames-"));
  t.after(() => rmSync(dir,{ recursive: true, force: true }));
  const file = resolve(dir,"frames.typ");
  const draw = (id:string, x:number, y:number) => `#place(top + left, dx: ${x}mm, dy: ${y}mm, editorial-adv-image("/examples/assets/architecture.svg", width: 30mm, height: 20mm, fit: "contain", report-image: (node-id: "${id}", source: "a.svg", raster: false)))`;
  writeFileSync(file, ['#import "/packages/primitives/primitives.typ": editorial-adv-image','#set page(paper: "a4", margin: 0pt)',
    draw("alpha",20,20), draw("beta",35,30), "#pagebreak()", draw("gamma",20,20), draw("delta",50,20)].join("\n"));
  const result = spawnSync("typst", ["eval", reportLayoutQuery, "--in", file, "--root", root,
    "--font-path", resolve(root,"fonts"), "--package-path", resolve(root,"vendor/typst"),
    "--package-cache-path", resolve(root,"vendor/typst")],{ encoding:"utf8" });
  assert.equal(result.status,0,result.stderr);
  const layout = reportLayoutSchema.parse({version:1,markers:JSON.parse(result.stdout)});
  const frames = layout.markers.filter(frame => frame.kind === "frame");
  assert.equal(frames.length,4);
  const issues = checkFrames(frames);
  assert.equal(issues.length,1);
  assert.equal(issues[0].nodeId,"alpha");
  assert.equal(issues[0].relatedNodeId,"beta");
  assert.equal(issues[0].page,1);
  for (const [key, mm] of [["x",35],["y",30],["width",15],["height",10]] as const)
    assert.ok(Math.abs(issues[0].region![key] - mm*PT_PER_MM) < GEOMETRY_EPS, key);
});

test("single-node overlays, different sheets and sub-point rounding do not become collisions", () => {
  const rect = { id:"one", page:1, x:20, y:20, width:100, height:50 };
  assert.deepEqual(checkFrames([rect,{...rect},{...rect,id:"two",page:2},{...rect,id:"three",x:119.8}]),[]);
});
