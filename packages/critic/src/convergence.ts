export const VLM_CONVERGENCE_SCORE_THRESHOLD = 90;
export const VLM_CONVERGENCE_MAX_ATTEMPTS = 2;

export interface ConvergenceStructuralReview {
  errors: readonly unknown[];
}

export interface ConvergenceVlmIssue {
  severity: "low" | "medium" | "high";
  message?: string;
  page?: number;
}

export interface ConvergenceVlmReview {
  score: number;
  issues: readonly ConvergenceVlmIssue[];
}

export interface ConvergenceRenderResult<TRendered = unknown> {
  rendered: TRendered;
  structure: ConvergenceStructuralReview;
}

export type ConvergenceReason =
  | "structural-error"
  | "vlm-score-below-90"
  | "high-severity-issue"
  | "render-error"
  | "vlm-error"
  | "repair-error";

export interface ConvergenceEvaluationContext<TCorpusItem> {
  item: TCorpusItem;
  index: number;
  attempt: 1 | 2;
}

export interface ConvergenceVlmContext<TCorpusItem> extends ConvergenceEvaluationContext<TCorpusItem> {
  structure: ConvergenceStructuralReview;
}

export interface ConvergenceRepairInput<TCorpusItem, TRendered>
  extends ConvergenceVlmContext<TCorpusItem> {
  rendered: TRendered;
  vlm: ConvergenceVlmReview;
  reasons: ConvergenceReason[];
}

export interface RunVlmConvergenceOptions<TCorpusItem, TRendered> {
  corpus: Iterable<TCorpusItem>;
  render: (
    item: TCorpusItem,
    context: ConvergenceEvaluationContext<TCorpusItem>,
  ) => ConvergenceRenderResult<TRendered> | Promise<ConvergenceRenderResult<TRendered>>;
  initialVlm: (
    rendered: TRendered,
    context: ConvergenceVlmContext<TCorpusItem>,
  ) => ConvergenceVlmReview | Promise<ConvergenceVlmReview>;
  repair: (
    input: ConvergenceRepairInput<TCorpusItem, TRendered>,
  ) => TCorpusItem | Promise<TCorpusItem>;
  secondVlm: (
    rendered: TRendered,
    context: ConvergenceVlmContext<TCorpusItem>,
  ) => ConvergenceVlmReview | Promise<ConvergenceVlmReview>;
  getId?: (item: TCorpusItem, index: number) => string;
}

export interface ConvergenceCaseResult {
  id: string;
  attempts: 0 | 1 | 2;
  converged: boolean;
  reasons: ConvergenceReason[];
  error?: string;
}

export interface VlmConvergenceReport {
  status: "complete";
  execution: "injected";
  scoreThreshold: 90;
  maxAttempts: 2;
  corpusSize: number;
  convergedCount: number;
  notConvergedCount: number;
  convergenceRate: number;
  cases: ConvergenceCaseResult[];
}

function failureReasons(
  structure: ConvergenceStructuralReview,
  vlm: ConvergenceVlmReview,
): ConvergenceReason[] {
  const reasons: ConvergenceReason[] = [];
  if (structure.errors.length > 0) reasons.push("structural-error");
  if (vlm.score < VLM_CONVERGENCE_SCORE_THRESHOLD) reasons.push("vlm-score-below-90");
  if (vlm.issues.some((issue) => issue.severity === "high")) reasons.push("high-severity-issue");
  return reasons;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs at most two render/VLM evaluations per corpus item. This function only
 * orchestrates injected functions; injecting mocks does not constitute a real
 * VLM benchmark. A failed evaluation is recorded and does not abort the corpus.
 */
export async function runVlmConvergence<TCorpusItem, TRendered>(
  options: RunVlmConvergenceOptions<TCorpusItem, TRendered>,
): Promise<VlmConvergenceReport> {
  const cases: ConvergenceCaseResult[] = [];
  let index = 0;

  for (const originalItem of options.corpus) {
    let item = originalItem;
    let attempts: 0 | 1 | 2 = 0;
    let converged = false;
    let reasons: ConvergenceReason[] = [];
    let failure: { reason: "render-error" | "vlm-error" | "repair-error"; message: string } | undefined;

    for (const attempt of [1, 2] as const) {
      attempts = attempt;
      let output: ConvergenceRenderResult<TRendered>;
      try {
        output = await options.render(item, { item, index, attempt });
      } catch (error) {
        failure = { reason: "render-error", message: errorMessage(error) };
        break;
      }

      let vlm: ConvergenceVlmReview;
      try {
        const context: ConvergenceVlmContext<TCorpusItem> = {
          item,
          index,
          attempt,
          structure: output.structure,
        };
        vlm = attempt === 1
          ? await options.initialVlm(output.rendered, context)
          : await options.secondVlm(output.rendered, context);
      } catch (error) {
        failure = { reason: "vlm-error", message: errorMessage(error) };
        break;
      }

      reasons = failureReasons(output.structure, vlm);
      if (reasons.length === 0) {
        converged = true;
        break;
      }
      if (attempt === VLM_CONVERGENCE_MAX_ATTEMPTS) break;

      try {
        item = await options.repair({
          item,
          index,
          attempt,
          rendered: output.rendered,
          structure: output.structure,
          vlm,
          reasons,
        });
      } catch (error) {
        failure = { reason: "repair-error", message: errorMessage(error) };
        break;
      }
    }

    if (failure) reasons = [failure.reason];
    cases.push({
      id: options.getId?.(originalItem, index) ?? String(index),
      attempts,
      converged,
      reasons,
      ...(failure ? { error: failure.message } : {}),
    });
    index += 1;
  }

  const convergedCount = cases.filter((item) => item.converged).length;
  return {
    status: "complete",
    execution: "injected",
    scoreThreshold: VLM_CONVERGENCE_SCORE_THRESHOLD,
    maxAttempts: VLM_CONVERGENCE_MAX_ATTEMPTS,
    corpusSize: cases.length,
    convergedCount,
    notConvergedCount: cases.length - convergedCount,
    convergenceRate: cases.length === 0 ? 0 : convergedCount / cases.length,
    cases,
  };
}
