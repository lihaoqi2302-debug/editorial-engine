import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { EditorialDocument } from "@editorial/semantic-schema";
import type { CriticReport } from "./critic.ts";

export interface VlmIssue {
  page: number;
  severity: "low" | "medium" | "high";
  message: string;
}

export interface VlmReport {
  score: number;
  issues: VlmIssue[];
  summary: string;
  reviewedPages: number;
  totalPages: number;
}

export interface VlmConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  maxPages?: number;
  /** Actual page count read from the source PDF, not from previewPaths.length. */
  expectedPageCount: number;
}

function dataUrl(path: string): string {
  const extension = path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
  return `data:${extension};base64,${readFileSync(path).toString("base64")}`;
}

function parseReport(content: string, reviewedPages: number, totalPages: number): VlmReport {
  const cleaned = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const value = JSON.parse(cleaned) as Partial<VlmReport>;
  if (typeof value.score !== "number" || !Number.isFinite(value.score) || value.score < 0 || value.score > 100 || !Array.isArray(value.issues)) {
    throw new Error("VLM response does not match the expected report schema: score must be finite and within 0-100");
  }
  const issues = value.issues.map((issue) => {
    if (!issue || typeof issue !== "object") throw new Error("VLM returned an invalid issue");
    const candidate = issue as Partial<VlmIssue>;
    if (typeof candidate.page !== "number" || !Number.isInteger(candidate.page) || candidate.page < 1 || candidate.page > reviewedPages
      || !["low", "medium", "high"].includes(String(candidate.severity)) || typeof candidate.message !== "string") {
      throw new Error("VLM returned an invalid issue");
    }
    return {
      page: candidate.page,
      severity: candidate.severity as VlmIssue["severity"],
      message: candidate.message,
    };
  });
  return {
    score: value.score,
    issues,
    summary: typeof value.summary === "string" ? value.summary : "",
    reviewedPages,
    totalPages,
  };
}

export async function runVlmCritic(
  document: EditorialDocument,
  previewPaths: string[],
  config: VlmConfig,
): Promise<VlmReport> {
  if (!previewPaths.length) throw new Error("VLM critique requires at least one preview image");
  if (!Number.isInteger(config.expectedPageCount) || config.expectedPageCount < 1) {
    throw new Error("VLM PDF page count must be a positive integer");
  }
  if (previewPaths.length !== config.expectedPageCount) {
    throw new Error(`VLM received ${previewPaths.length} previews but the PDF has ${config.expectedPageCount} pages`);
  }
  previewPaths.forEach((path, index) => {
    const expectedName = `page-${index + 1}.png`;
    if (basename(path) !== expectedName) {
      throw new Error(`VLM previews must be complete, unique, ordered PNGs; expected ${expectedName} at position ${index + 1}`);
    }
  });
  const maxPages = config.maxPages ?? 12;
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new Error("VLM maxPages must be a positive integer");
  const pages = previewPaths.slice(0, maxPages);
  const content: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [
    {
      type: "text",
      text: `你是严格的出版视觉质检员。文档《${document.title}》共 ${config.expectedPageCount} 页，本次检查前 ${pages.length} 页。逐页检查：文字截断、元素重叠、空白页、对齐异常、图表标签重叠、风格不一致。只返回 JSON：{"score":0-100,"issues":[{"page":1,"severity":"low|medium|high","message":"问题"}],"summary":"一句话结论"}。不要修改文档内容。`,
    },
  ];
  pages.forEach((path, index) => {
    content.push({ type: "text", text: `第 ${index + 1} 页预览：` });
    content.push({ type: "image_url", image_url: { url: dataUrl(path) } });
  });

  const baseUrl = config.baseUrl.replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0,
      messages: [{ role: "user", content }],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`VLM request failed: ${response.status} ${response.statusText}`);
  const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const message = payload.choices?.[0]?.message?.content;
  if (!message) throw new Error("VLM response has no message content");
  return parseReport(message, pages.length, config.expectedPageCount);
}

export function applyVlmReview(critic: CriticReport, report: VlmReport): void {
  const complete = Number.isInteger(report.reviewedPages)
    && report.reviewedPages > 0
    && report.reviewedPages === report.totalPages
    && (critic.metrics.pageCount === undefined || report.totalPages === critic.metrics.pageCount);
  critic.visualReview = {
    status: complete ? "complete" : "partial",
    score: report.score,
    issueCount: report.issues.length,
  };
  critic.publicationReady = complete
    && critic.status === "pass"
    && report.score >= 90
    && !report.issues.some((issue) => issue.severity === "high");
}
