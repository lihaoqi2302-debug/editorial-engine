import type { CriticCheck, CriticReport } from "@editorial/critic";

interface ProofPage {
  page: number;
  before?: string;
  after?: string;
}

interface ProofChange {
  id: string;
  before: string;
  after: string;
}

interface ProofInput {
  title: string;
  revision: string;
  previous?: string;
  archive: string;
  pages: ProofPage[];
  pageCount: number;
  critic: CriticReport;
  changes: ProofChange[];
}

export function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function highlightChange(before: string, after: string): [string, string] {
  const left = Array.from(before);
  const right = Array.from(after);
  const commonLength = Math.min(left.length, right.length);
  let start = 0;
  while (start < commonLength && left[start] === right[start]) start++;
  let end = 0;
  while (end < commonLength - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end++;
  const markup = (characters: string[]) => {
    const stop = characters.length - end;
    const head = escape(characters.slice(0, start).join(""));
    const changed = escape(characters.slice(start, stop).join(""));
    const tail = escape(characters.slice(stop).join(""));
    return changed ? `${head}<mark>${changed}</mark>${tail}` : head + tail;
  };
  return [markup(left), markup(right)];
}

function overlay(issue: CriticCheck): string {
  const r = issue.region;
  if (!r || ![r.x, r.y, r.width, r.height, r.pageWidth, r.pageHeight].every(Number.isFinite) || r.pageWidth <= 0 || r.pageHeight <= 0) return "";
  const clamp = (v: number) => Math.max(0, Math.min(100, v));
  const x1 = clamp(100*r.x/r.pageWidth), x2 = clamp(100*(r.x+r.width)/r.pageWidth);
  const y1 = clamp(100*r.y/r.pageHeight), y2 = clamp(100*(r.y+r.height)/r.pageHeight);
  if (x2 <= x1 || y2 <= y1) return "";
  return `<span class="issue-region" aria-hidden="true" style="left:${x1.toFixed(4)}%;top:${y1.toFixed(4)}%;width:${(x2-x1).toFixed(4)}%;height:${(y2-y1).toFixed(4)}%"></span>`;
}

function preview(file: string | undefined, path: string, page: number, label: string, issues: CriticCheck[] = []): string {
  if (!file) return `<p class="missing">${label}无此页</p>`;
  return `<figure><figcaption>${label}</figcaption><a class="sheet" href="${path}${encodeURIComponent(file)}">
    <img loading="lazy" src="${path}${encodeURIComponent(file)}" alt="${label}第 ${page} 页">${issues.map(overlay).join("")}</a></figure>`;
}

export function reviewPanel(rows: {page:number; reviewer:string; revision:string; at:string}[], count:number): string {
  const sorted = [...rows].sort((a,b) => a.page-b.page);
  const pending = Array.from({length:count}, (_,i) => i+1).filter(p => !rows.some(r => r.page === p));
  const markup = sorted.map(r => `<li>第 ${r.page} 页 · ${escape(r.reviewer)} · ${escape(r.revision)} · <time>${escape(r.at)}</time></li>`).join("");
  return `<section><h2>逐页视觉确认</h2><p>${pending.length ? "待确认：" + pending.join("、") + " 页" : "所有页面均已确认"}。只继承页码与预览内容均未变化的记录。</p>${markup ? "<ul>" + markup + "</ul>" : ""}</section>`;
}

export const REVIEW_PLACEHOLDER = "<!-- editorial-visual-receipt -->";

export function renderProof(input: ProofInput): string {
  const { title, revision, previous, archive, pages, pageCount, critic, changes } = input;
  const before = previous ? `../${encodeURIComponent(previous)}/` : "";
  const issues = [...critic.errors, ...critic.warnings];
  const comparisons = pages.map(({ page, before: oldFile, after: newFile }) => `
    <section class="page" id="page-${page}"><h2>第 ${page} 页</h2><div class="compare">
      ${previous ? preview(oldFile, before, page, "改前") : ""}
      ${preview(newFile, "", page, previous ? "改后" : "首版", issues.filter(issue => issue.page === page))}
    </div></section>`).join("");
  const edits = changes.map(({ id, before: oldText, after: newText }, index) => {
    const [oldMarkup, newMarkup] = highlightChange(oldText, newText);
    const open = index === 0 && Math.max(oldText.length, newText.length) <= 500 ? " open" : "";
    return `<details${open}><summary>节点 ${escape(id)}</summary><div class="compare">
      <div><strong>改前</strong><p class="source">${oldMarkup}</p></div>
      <div><strong>改后</strong><p class="source">${newMarkup}</p></div>
    </div></details>`;
  }).join("");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · 校样 ${escape(revision)}</title>
<style>
:root{color-scheme:light;background:#f5f4ef;color:#252925;font:16px/1.65 "Noto Sans SC","Microsoft YaHei",sans-serif}
body{max-width:1160px;margin:0 auto;padding:clamp(18px,4vw,56px)}
header{border-bottom:1px solid #cfcec1;padding-bottom:20px;margin-bottom:28px}
h1,h2,p,figure{margin:0}h1{font-size:clamp(24px,4vw,44px);line-height:1.2;margin:.25em 0}
h2{font-size:20px;margin-bottom:12px}small,figcaption{color:#555e52}
nav{display:flex;flex-wrap:wrap;gap:12px 20px;margin-top:10px}a{color:#225e49;text-underline-offset:3px}
section,details{margin-bottom:28px}.compare{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,365px),1fr));gap:18px}
figure{max-width:770px}figcaption{padding:4px 0}img{display:block;width:100%;height:auto;border:1px solid #cbcbbf;background:#fff}
li{margin-bottom:.4em}mark{background:#f4dea9;color:#392c17;padding:0 .12em}.source{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.95em}
.missing{padding:1em;border:1px dashed #a6a699;color:#555e52}.issue{color:#8e3e30}
.sheet{position:relative;display:block}.sheet img{box-sizing:border-box}.issue-region{position:absolute;box-sizing:border-box;border:2px dashed #aa2c19;background:rgb(203 60 25 / 12%);pointer-events:none}.page:target h2{color:#a12d18}
details{border-top:1px solid #cfcec1;padding-top:8px}summary{cursor:pointer;color:#225e49}
</style>
</head>
<body>
<header>
<small>Editorial Engine · 校样 ${escape(revision)}${previous ? ` / 对照 ${escape(previous)}` : ""}</small>
<h1>${escape(title)}</h1>
<p>${pageCount} 页 · ${critic.errors.length} 项阻断 · ${critic.warnings.length} 项告警</p>
<nav><a href="document.pdf">打开本版 PDF</a>${previous ? `<a href="${before}document.pdf">打开改前 PDF</a>` : ""}
<a href="../${encodeURIComponent(archive)}/source.md">原始 Markdown</a><a href="critic.json">完整质检</a></nav>
</header>
<main>
${REVIEW_PLACEHOLDER}
${issues.length ? `<section><h2>待复核</h2><ul>${issues.map((issue) =>
    `<li class="${issue.status === "error" ? "issue" : "warning"}">${escape(issue.message)}${issue.nodeId ? ` · 节点 <code>${escape(issue.nodeId)}</code>` : ""}${issue.relatedNodeId ? ` / <code>${escape(issue.relatedNodeId)}</code>` : ""}${issue.page && pages.some(p => p.page === issue.page) ? ` · <a href="#page-${issue.page}">定位第 ${issue.page} 页</a>` : ""}</li>`).join("")}</ul></section>` : ""}
${edits ? `<section><h2>节点修订</h2>${edits}</section>` : ""}
${comparisons || "<p>与上一版相比，未检测到可见差异。</p>"}
</main>
</body>
</html>
`;
}
