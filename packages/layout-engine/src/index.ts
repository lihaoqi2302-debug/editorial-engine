export { assertRenderableText, parseMarkdown, parseMarkdownWithSources, type SourceLines } from "./markdown.ts";
export type { MarkdownParseOptions } from "./markdown.ts";
export { findDeckSlideNumber, generateDeckMeasurementTypst, generateTypst, groupDeckSlides, planDeckLayouts, splitDeckSlides } from "./typst.ts";
export type { DeckLayout, DeckSlide, DeckSlideGroup, TypstRenderOptions } from "./typst.ts";
export {
  findProjectRoot,
  projectRootFromModule,
  renderDocument,
  renderDocumentAsync,
  renderMarkdown,
  renderMarkdownAsync,
  replaceDeckSlide,
  withDocumentQueue,
} from "./render.ts";
export type { RenderExecutionMode, RenderOptions, RenderResult } from "./render.ts";
export {
  assertWithinWorkspace,
  checkedWorkspacePath,
  isWithinRealPath,
  realPathOfNearestExisting,
} from "./paths.ts";
export type { BoundaryDetails, BoundaryMessageBuilder } from "./paths.ts";
export { DECK_MIN_WHITESPACE_RATIO, deckMeasurementsPath } from "./measure.ts";
export { reflowDeckDocument } from "./deck-reflow.ts";
export type { DeckReflowChange, DeckReflowResult } from "./deck-reflow.ts";
export type { DeckMeasurementReport, DeckSlideMeasurement } from "./measure.ts";

export { needsReportLayout, reportLayoutPath, reportLayoutSchema, reportLayoutTargets, type ReportImageGeometry, type ReportLayout } from "./report-layout.ts";
export { compareManifests, createManifest } from "./pixel-check.ts";
export { editorialTemplates, describeTemplate, type TemplatePlan } from "./templates.ts";
