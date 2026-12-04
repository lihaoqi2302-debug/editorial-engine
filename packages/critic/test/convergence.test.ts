import assert from "node:assert/strict";
import { test } from "node:test";
import {
  runVlmConvergence,
  type ConvergenceRenderResult,
  type ConvergenceVlmReview,
} from "../src/convergence.ts";

interface MockDocument {
  id: string;
  version: number;
  fail?: boolean;
}

const render = (document: MockDocument): ConvergenceRenderResult<MockDocument> => ({
  rendered: document,
  structure: { errors: document.fail ? [{ id: "overflow" }] : [] },
});

test("mock corpus verifies two-attempt convergence statistics and final reasons", async () => {
  const repairCalls: string[] = [];
  const secondVlmCalls: string[] = [];
  const report = await runVlmConvergence({
    corpus: [
      { id: "pass-first", version: 1 },
      { id: "pass-second", version: 1 },
      { id: "never-pass", version: 1, fail: true },
    ],
    getId: (document) => document.id,
    render,
    initialVlm: (document): ConvergenceVlmReview => ({
      score: document.id === "pass-first" ? 95 : 80,
      issues: document.id === "pass-first"
        ? [{ severity: "medium", message: "non-blocking" }]
        : [{ severity: "high", message: "overlap" }],
    }),
    repair: ({ item, reasons }) => {
      repairCalls.push(`${item.id}:${reasons.join(",")}`);
      return { ...item, version: item.version + 1 };
    },
    secondVlm: (document): ConvergenceVlmReview => {
      secondVlmCalls.push(`${document.id}:v${document.version}`);
      return { score: 90, issues: [] };
    },
  });

  assert.equal(report.status, "complete");
  assert.equal(report.execution, "injected");
  assert.equal(report.corpusSize, 3);
  assert.equal(report.convergedCount, 2);
  assert.equal(report.notConvergedCount, 1);
  assert.equal(report.convergenceRate, 2 / 3);
  assert.deepEqual(report.cases, [
    { id: "pass-first", attempts: 1, converged: true, reasons: [] },
    { id: "pass-second", attempts: 2, converged: true, reasons: [] },
    {
      id: "never-pass",
      attempts: 2,
      converged: false,
      reasons: ["structural-error"],
    },
  ]);
  assert.deepEqual(repairCalls, [
    "pass-second:vlm-score-below-90,high-severity-issue",
    "never-pass:structural-error,vlm-score-below-90,high-severity-issue",
  ]);
  assert.deepEqual(secondVlmCalls, ["pass-second:v2", "never-pass:v2"]);
});

test("requires both score threshold and absence of high issues on the second attempt", async () => {
  const report = await runVlmConvergence({
    corpus: [{ id: "high-remains", version: 1 }],
    getId: (document) => document.id,
    render,
    initialVlm: () => ({ score: 89.9, issues: [] }),
    repair: ({ item }) => ({ ...item, version: item.version + 1 }),
    secondVlm: () => ({ score: 100, issues: [{ severity: "high", page: 1 }] }),
  });

  assert.equal(report.convergenceRate, 0);
  assert.deepEqual(report.cases[0], {
    id: "high-remains",
    attempts: 2,
    converged: false,
    reasons: ["high-severity-issue"],
  });
});

test("records stage failures without treating them as convergence or aborting later cases", async () => {
  const report = await runVlmConvergence({
    corpus: [
      { id: "render-fails", version: 1 },
      { id: "repair-fails", version: 1 },
      { id: "later-passes", version: 1 },
    ],
    getId: (document) => document.id,
    render: (document) => {
      if (document.id === "render-fails") throw new Error("renderer unavailable");
      return render(document);
    },
    initialVlm: (document) => ({ score: document.id === "later-passes" ? 100 : 70, issues: [] }),
    repair: () => { throw new Error("repair failed"); },
    secondVlm: () => ({ score: 100, issues: [] }),
  });

  assert.deepEqual(report.cases, [
    {
      id: "render-fails",
      attempts: 1,
      converged: false,
      reasons: ["render-error"],
      error: "renderer unavailable",
    },
    {
      id: "repair-fails",
      attempts: 1,
      converged: false,
      reasons: ["repair-error"],
      error: "repair failed",
    },
    { id: "later-passes", attempts: 1, converged: true, reasons: [] },
  ]);
  assert.equal(report.convergedCount, 1);
  assert.equal(report.convergenceRate, 1 / 3);
});

test("reports an empty injected run without inventing measured cases", async () => {
  const report = await runVlmConvergence<MockDocument, MockDocument>({
    corpus: [],
    render,
    initialVlm: () => ({ score: 100, issues: [] }),
    repair: ({ item }) => item,
    secondVlm: () => ({ score: 100, issues: [] }),
  });

  assert.equal(report.status, "complete");
  assert.equal(report.corpusSize, 0);
  assert.equal(report.convergenceRate, 0);
  assert.deepEqual(report.cases, []);
});
