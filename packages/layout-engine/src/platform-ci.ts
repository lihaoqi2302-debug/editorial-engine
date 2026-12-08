import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { findProjectRoot, renderMarkdownAsync } from "./render.ts";
import { createManifest, compareManifests, DEFAULT_MIN_MATCH, DEFAULT_MAX_CHANNEL, type PlatformManifest } from "./pixel-check.ts";

const samples = ["report","deck","technical-validation","proposal-pilot","knowledge-chapters","qa-oversized-artwork"] as const;
type Runner = "windows" | "ubuntu";
type Font = { name:string; sha256:string };
export interface Provenance {
  runner: Runner; commit: string; typst: string; node: string; fonts: Font[]; runUrl: string | null;
  samples: string[]; sourceSha256: string; schemaVersion: 1;
}
const read = <T>(path:string) => JSON.parse(readFileSync(path,"utf8")) as T;
function save(path:string,data:unknown) {mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,JSON.stringify(data,null,2)+"\n");}
function localRunner(): Runner {
  if (process.platform === "win32") return "windows";
  if (process.platform === "linux" && /^ID="?ubuntu"?$/m.test(readFileSync("/etc/os-release","utf8"))) return "ubuntu";
  throw new Error("A platform release bundle requires actual Windows or Ubuntu; refused to label another host.");
}
const sha=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");

export const sourceInputs = ["package.json","package-lock.json",".npmrc","tsconfig.json","packages","examples","fonts","vendor","benchmarks/corpus","benchmarks/quality-corpus","benchmarks/a4-quality-corpus",".github/workflows"] as const;
function fingerprint(root:string) {
  const files:{path:string;sha256:string}[]=[];
  function walk(rel:string):void {
    const full=resolve(root,rel);
    const stat=statSync(full);
    if(stat.isDirectory()) {
      for(const item of readdirSync(full,{withFileTypes:true})) {
        if (item.name==="node_modules" || item.name.startsWith(".")) continue;
        if(item.isSymbolicLink()) throw new Error("Validation input must not be a symlink: "+rel+"/"+item.name);
        walk(rel+"/"+item.name);
      }
    } else if(stat.isFile()) files.push({path:rel,sha256:sha(readFileSync(full))});
  }
  for(const rel of sourceInputs) walk(rel);
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {files,sourceSha256:sha(Buffer.from(JSON.stringify(files)))};
}
function sourceIdentity(root:string) {
  const inputs=fingerprint(root);
  const snapshot=resolve(root,"release-source.json");
  if (!existsSync(resolve(root,".git")) && existsSync(snapshot)) {
    const frozen=read<{commit:string;sourceSha256:string;files:{path:string;sha256:string}[]}>(snapshot);
    if(!/^[a-f0-9]{40,64}$/.test(frozen.commit) || frozen.sourceSha256!==inputs.sourceSha256 || !isDeepStrictEqual(frozen.files,inputs.files))
      throw new Error("Archived source does not match the supplied committed file manifest.");
    return {commit:frozen.commit,...inputs};
  }
  const commit=execFileSync("git",["rev-parse","HEAD"],{cwd:root,encoding:"utf8"}).trim();
  if (!/^[a-f0-9]{40,64}$/.test(commit) || (process.env.GITHUB_SHA && commit!==process.env.GITHUB_SHA)) throw new Error("Checkout and CI commit differ.");
  const dirty=execFileSync("git",["status","--porcelain","--untracked-files=normal","--",...sourceInputs],{cwd:root,encoding:"utf8"}).trimEnd();
  if (dirty) throw new Error("Source inputs are dirty; cannot attribute the bundle to the recorded commit. Paths: " + dirty.split(/\r?\n/).slice(0,12).join("; "));
  return {commit,...inputs};
}

/** Real variants only. Builds from the checked-out source, never reuses dist/ or relabels another OS. */
export async function bundle(directory:string) {
  const root = findProjectRoot(), runner = localRunner();
  if (existsSync(directory) && readdirSync(directory).length) throw new Error("Refusing to mix evidence: use a new empty bundle directory.");
  const {commit,sourceSha256}=sourceIdentity(root);
  const typst = execFileSync(process.env.TYPST_BIN ?? "typst",["--version"],{ encoding:"utf8" }).trim();
  const fontRoot=resolve(root,"fonts");
  function fontFiles(directory:string):string[] { return readdirSync(directory,{withFileTypes:true}).flatMap(e => {
    const path=resolve(directory,e.name);
    return e.isDirectory() ? fontFiles(path) : /\.(otf|ttf|ttc|otc)$/i.test(e.name) ? [path] : [];
  }); }
  const fonts=fontFiles(fontRoot).map(path=>({name:path.slice(fontRoot.length+1).replaceAll("\\","/"),sha256:sha(readFileSync(path))})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  if (!fonts.length) throw new Error("No shipped fonts were found.");
  mkdirSync(directory,{recursive:true});
  const payload=resolve(directory,"files"), work=resolve(directory,"render-work");
  mkdirSync(payload,{recursive:true});
  const reports = [];
  for (const sample of samples) {
    const src = readFileSync(resolve(root,"examples",sample+".md"),"utf8");
    const render = await renderMarkdownAsync(src,{}, { root, assetRoot:resolve(root,"examples"),output:resolve(work,sample+".pdf") });
    copyFileSync(render.pdfPath,resolve(payload,sample+".pdf"));
    render.previewPaths.forEach((preview,i)=>copyFileSync(preview,resolve(payload,`${sample}-page-${i+1}.png`)));
    reports.push({ name:sample, pages:render.pageCount, template:render.renderedDocument.template ?? null });
  }
  const runUrl = process.env.GITHUB_RUN_ID && process.env.GITHUB_REPOSITORY
    ? `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null;
  const provenance:Provenance={schemaVersion:1,runner,commit,sourceSha256,typst,node:process.versions.node,fonts,runUrl,samples:[...samples]};
  save(resolve(directory,"manifest.json"),createManifest(payload,runner));
  save(resolve(directory,"provenance.json"),provenance);
  save(resolve(directory,"pages.json"),reports);
  return {runner,commit,typst,fonts:fonts.length,documents:samples.length,pages:reports.reduce((s,r)=>s+r.pages,0),runUrl};
}

function loadSide(directory:string,expected:Runner) {
  const provenance=read<Provenance>(resolve(directory,"provenance.json"));
  const manifest=read<PlatformManifest>(resolve(directory,"manifest.json"));
  if (provenance.schemaVersion!==1 || provenance.runner!==expected || manifest.platform!==expected) throw new Error(`Expected evidence from ${expected}, not an alias or duplicate runner.`);
  if (!/^[a-f0-9]{40,64}$/.test(provenance.commit) || !/^[a-f0-9]{64}$/.test(provenance.sourceSha256) || !provenance.typst || !Array.isArray(provenance.fonts) || !provenance.fonts.length) throw new Error("Invalid commit, Typst or font provenance.");
  if (!isDeepStrictEqual(provenance.samples,[...samples])) throw new Error("Required sample list is missing or differs.");
  const root=resolve(directory,"files");
  const actual=createManifest(root,expected);
  if (!isDeepStrictEqual(actual.artifacts,manifest.artifacts)) throw new Error(`${expected}: downloaded files do not match their recorded hashes.`);
  for (const sample of samples) {
    if (!actual.artifacts.some(f=>f.path===sample+".pdf") || !actual.artifacts.some(f=>f.path===sample+"-page-1.png")) throw new Error(expected+" bundle lacks sample "+sample);
  }
  return {manifest,provenance,root};
}

/** Always writes a verdict, including when the other OS is missing. Only "passed" releases. */
export function gate(windows:string,ubuntu:string,output:string) {
  try {
    const left=loadSide(windows,"windows"), right=loadSide(ubuntu,"ubuntu");
    const a=left.provenance, b=right.provenance;
    if (a.commit!==b.commit || a.sourceSha256!==b.sourceSha256 || a.typst!==b.typst || a.node.split(".")[0]!==b.node.split(".")[0] || !isDeepStrictEqual(a.fonts,b.fonts))
      throw new Error("Different commit, compiler, Node major or bundled font hashes; not comparable.");
    const result=compareManifests(left.manifest,right.manifest,{leftRoot:left.root,rightRoot:right.root,minMatch:DEFAULT_MIN_MATCH,maxChannel:DEFAULT_MAX_CHANNEL});
    const report={...result,inputs:{windows:a,ubuntu:b},acceptedDifferences:result.artifacts.filter(f=>f.status==="passed"&&!f.byteIdentical).map(f=>({path:f.path,reason:f.pixels?.reason}))};
    save(output,report); return report;
  } catch(error) {
    const report={schemaVersion:1,status:"incomplete" as const,reason:(error as Error).message,thresholds:{minMatch:DEFAULT_MIN_MATCH,maxChannel:DEFAULT_MAX_CHANNEL}};
    save(output,report); return report;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [cmd,...args]=process.argv.slice(2);
  try {
    if (cmd==="snapshot" && args.length===1) {const source=sourceIdentity(findProjectRoot());save(resolve(args[0]),source);console.log(JSON.stringify({commit:source.commit,files:source.files.length,sourceSha256:source.sourceSha256}));}
    else if (cmd==="bundle" && args.length===1) console.log(JSON.stringify(await bundle(resolve(args[0]))));
    else if (cmd==="compare" && args.length===3) {
      const result=gate(resolve(args[0]),resolve(args[1]),resolve(args[2]));
      console.log(JSON.stringify({status:result.status,report:basename(args[2]),...("reason" in result ? {reason:result.reason} : {})}));
      if (result.status!=="passed") process.exitCode=1;
    } else throw new Error("Usage: platform-ci.ts bundle NEW-DIR | compare WINDOWS-DIR UBUNTU-DIR REPORT.json");
  } catch(error) { console.error((error as Error).message); process.exitCode=1; }
}
