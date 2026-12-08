import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { criticDocument } from "@editorial/critic";
import { describeTemplate, findProjectRoot, parseMarkdown, renderMarkdownAsync, reportLayoutSchema } from "../src/index.ts";

const root = findProjectRoot(), inputs = ["technical-validation","technical-geometry","technical-signing","proposal-pilot","proposal-proof","proposal-platform","knowledge-chapters"];
for (const name of inputs) test(`actual internal manuscript: ${name}`, async t => {
  const parent = resolve(root,".editorial/test-output");
  mkdirSync(parent,{ recursive:true });
  const dir = mkdtempSync(resolve(parent,"template-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const assetRoot = resolve(root,"examples"), src = readFileSync(resolve(assetRoot, name + ".md"),"utf8");
  const result = await renderMarkdownAsync(src,{}, {root,assetRoot,output:resolve(dir,"document.pdf"),preview:false});
  const plan = result.templatePlan!, doc = result.renderedDocument;
  assert.deepEqual(plan.entries.flatMap(e => e.nodeIds),doc.children.map(n => n.id));
  assert.equal(criticDocument(doc,{root,assetRoot,pdfPath:result.pdfPath}).errors.length,0);
  if (name.startsWith("technical")) assert.equal(plan.template,"technical-report");
  if (name.startsWith("proposal")) assert.equal(plan.template,"project-proposal");
  if (name==="knowledge-chapters") {
    assert.equal(plan.entries.filter(e => e.role==="chapter").length,3);
    assert.equal(plan.entries.filter(e => e.role==="chapter-lead").length,3);
    assert.ok(result.pageCount>=3);
  }
  if (name==="technical-validation") {
    assert.ok(result.pageCount>=2);
    const layout=reportLayoutSchema.parse(JSON.parse(readFileSync(result.reportLayoutPath!,"utf8")));
    assert.ok(new Set(layout.markers.filter(m=>m.kind==="table-header").map(m=>m.page)).size>=2);
    const pdf = await PDFDocument.load(readFileSync(result.pdfPath));
    const uris = pdf.getPages().flatMap(p=>{const a=p.node.Annots(); return a ? Array.from({length:a.size()},(_,i)=>String(a.lookup(i))) : []});
    assert.ok(uris.some(link=>link.includes("typst.app/docs")));
    assert.deepEqual(plan.entries.filter(e=>["summary","methods","results","appendix"].includes(e.role)).map(e=>e.role),["summary","methods","results","appendix"]);
  }
  if (name==="proposal-pilot") {
    assert.ok(result.pageCount>=2);
    for(const role of ["milestones","budget","acceptance-criteria"]) assert.ok(plan.entries.some(e=>e.role===role));
  }
});

test("explicit roles survive retitling; foreign roles fall back without deleting content", () => {
  const source = `# 普通原稿\n\n<!-- editorial-role: budget -->\n## 自定义的新题名\n\n三个工时。\n\n<!-- editorial-role: methods -->\n## 保留这段\n\n后续正文。`;
  const proposal = parseMarkdown(source,{template:"project-proposal"});
  const plan = describeTemplate(proposal)!;
  assert.equal(plan.entries[0].role,"budget");
  assert.match(plan.entries[0].reason!,/明示/);
  assert.equal(plan.entries[2].role,"section");
  assert.match(plan.entries[2].reason!,/保留/);
  assert.throws(()=>parseMarkdown("# Example\n\nNormal prose.",{mode:"deck",template:"project-proposal"}),/requires A4/i);
});
