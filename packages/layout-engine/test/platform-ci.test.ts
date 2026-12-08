import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";
import { gate, sourceInputs, type Provenance } from "../src/platform-ci.ts";
import { projectRootFromModule } from "../src/render.ts";
import { createManifest } from "../src/pixel-check.ts";

const names=["report","deck","technical-validation","proposal-pilot","knowledge-chapters","qa-oversized-artwork"];
// Synthetic gate-unit fixtures only: actual Linux/Windows evidence must come from independent bundle processes.
function fixture(dir:string, runner:"windows"|"ubuntu", tag="a") {
  const files=resolve(dir,"files");mkdirSync(files,{recursive:true});
  for(const n of names) {
    writeFileSync(resolve(files,n+".pdf"),"%PDF-test");
    writeFileSync(resolve(files,n+"-page-1.png"),Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64"));
  }
  const p:Provenance={runner,commit:tag.repeat(40),typst:"typst 0.15.1",node:"24.16.0",fonts:[{name:"test.otf",sha256:"f".repeat(64)}],
    runUrl:null,sourceSha256:"e".repeat(64),samples:names,schemaVersion:1};
  writeFileSync(resolve(dir,"provenance.json"),JSON.stringify(p));
  writeFileSync(resolve(dir,"manifest.json"),JSON.stringify(createManifest(files,runner)));
}
test("release gate rejects missing OS, duplicate OS, mismatched sources and stale bytes", t => {
  const dir=mkdtempSync(resolve(tmpdir(),"release-gate-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const a=resolve(dir,"a"),b=resolve(dir,"b"),output=resolve(dir,"comparison.json");
  fixture(a,"windows");
  assert.equal(gate(a,b,output).status,"incomplete");
  assert.equal(gate(a,a,output).status,"incomplete");
  fixture(b,"ubuntu","b");assert.equal(gate(a,b,output).status,"incomplete");
  fixture(b,"ubuntu");assert.equal(gate(a,b,output).status,"passed");
  writeFileSync(resolve(b,"files/report.pdf"),"changed");
  assert.equal(gate(a,b,output).status,"incomplete","manifest no longer matches downloaded bytes");
  writeFileSync(resolve(b,"manifest.json"),JSON.stringify(createManifest(resolve(b,"files"),"ubuntu")));
  assert.equal(gate(a,b,output).status,"failed","different validly manifested PDF must fail, not be silently accepted");
});

test("the project npm registry routing is covered by release provenance", () => {
  assert.ok(sourceInputs.some((path: string) => path === ".npmrc"), "npm download routing changes must affect the release source fingerprint");
  const config = readFileSync(resolve(projectRootFromModule(), ".npmrc"), "utf8");
  const settings = config.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !/^[#;]/.test(line)).sort();
  assert.deepEqual(settings, [
    "registry=https://registry.npmjs.org/",
    "replace-registry-host=registry.npmmirror.com",
  ]);
});
