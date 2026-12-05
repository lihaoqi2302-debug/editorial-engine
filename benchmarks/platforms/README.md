# Cross-platform render validation

`pixel-check.yml` renders the same two example documents on `windows-latest` and `ubuntu-latest`. Each matrix job independently runs `npm ci`, typechecking, all tests, and `npm run render:all`, then uploads:

- `pixel-hashes-<os>`: SHA-256 manifest of every PDF and PNG below `dist`, plus a `not-run` comparison report.
- `rendered-output-<os>`: the actual PDF and PNG files.

The workflow does **not** compare the two operating systems. Matrix jobs cannot directly read one another's artifacts, so a real comparison needs a later job using `actions/download-artifact` (with appropriate job dependencies), or the manual procedure below. A single-platform report is always `not-run`; it must never be presented as a pass.

The step that records the `not-run` report runs with `continue-on-error: true`: the tool exits 1 for such a report on purpose, and without that setting the step failed and the job never reached its upload steps. The workflow has still never been run on a remote runner.

## CLI

Run from the repository root with Node.js 24:

```sh
# Record a manifest (artifact paths are relative to --root). This is npm run pixel-check.
npm run pixel-check -- --write dist --root dist --platform windows-latest \
  --output benchmarks/platforms/windows-latest/manifest.json

# One input: deliberately emit not-run, not passed.
npm run pixel-check -- \
  benchmarks/platforms/windows-latest/manifest.json --root dist \
  --output benchmarks/platforms/windows-latest/comparison.json

# Two inputs: manifests/report JSON or artifact directories are accepted.
npm run pixel-check -- \
  path/to/windows/manifest.json path/to/ubuntu/manifest.json \
  --left-root path/to/windows/dist --right-root path/to/ubuntu/dist \
  --min-match 0.995 --max-channel 8 \
  --output comparison.json
```

For a manifest JSON file, artifact paths resolve relative to the manifest's directory unless `--root` is supplied. `--root` is also useful after downloading both artifact sets into separate directories. A prior comparison JSON can be supplied as an input; its left side is used unless it only has a right side. Existing artifact bytes are re-hashed when a manifest is loaded, so stale or edited files are rejected rather than trusted.

For downloaded artifacts, place each OS in its own directory, copy each downloaded manifest into that directory, and run the two-input command without `--root`. Alternatively, point directly at the two artifact directories to generate fresh manifests. Differing PNGs need `--left-root` and `--right-root` (or manifests whose artifacts are still reachable relative to the manifest file) so the builtin decoder can read both files.

## Comparison semantics

The CLI performs byte comparison for every artifact and adds pixel metrics for PNGs:

- **PDFs**: SHA-256 only. `passed` means byte-identical; no visual comparison is implied.
- **Byte-identical PNGs**: pass without decoding.
- **Differing PNGs**: decoded with the builtin decoder (node:zlib; no dependency) and compared as RGBA. Dimensions must match. `passed` requires `pixelMatchRate >= 0.995` and `maxChannelDifference <= 8` (both defaults, overridable with `--min-match` and `--max-channel`). The verdict is decided on the unrounded ratio (`equal / total`); the six-decimal `pixelMatchRate` in the report is display only, so a raw rate such as 0.9949996 no longer rounds up into a pass. Differing PNGs without both roots to read them cannot pass.
- **Missing or extra files**: `failed` / `incomplete`; a report with only one input stays `not-run`.

Manifests record `pngDecoder: "builtin"`. Legacy manifests with `"unavailable"` are still readable but are treated as hash-only.

## Builtin PNG decoder limits

The decoder handles 8-bit non-interlaced PNGs with color type 2 (RGB) or 6 (RGBA). For color type 2 a `tRNS` key color is honoured: matching pixels decode with alpha 0 and all other pixels with alpha 255, so transparency takes part in the pixel comparison — identical RGB data with different transparency is no longer reported as a pixel match. A `tRNS` chunk on color type 6, a `tRNS` payload that is not 6 bytes, and a `tRNS` chunk placed after the first `IDAT` are all rejected with an explicit `Invalid PNG:` error. It also rejects 16-bit images, palette/grayscale color types, interlaced images and unknown critical chunks with `Unsupported PNG:` / `Invalid PNG:`. There is no gamma or ICC correction; comparisons assume the same encoder and color pipeline on both sides.

## Local Windows evidence

The checked workspace was rendered locally and recorded as:

- `benchmarks/platforms/windows-latest/manifest.json` (`pngDecoder: "builtin"`, regenerated on 2026-12-05 from the current sources; 10 artifacts: `report.pdf` 110,149 B with its 3 page PNGs and `deck.pdf` 62,312 B with its 5 page PNGs. Page previews are named `<document id>-<output hash>-page-<n>.png`: the document id is a content hash, so revising an example renames its previews, and the hash segment is the first 12 hex digits of the SHA-256 of the output PDF's **file name** — not its path — so the same sources produce the same preview names at any checkout path and on either operating system.)
- `benchmarks/platforms/windows-latest/comparison.json` (`status: "not-run"` because no second platform report was available; its `left` side is the manifest above, so the two files agree)

Previous record (earlier on 2026-12-05, from the previous sources): `report.pdf` 110,179 B, and preview hashes derived from the output path. `deck.pdf` and all five deck page PNGs kept their hash; `report.pdf` and its page 2 PNG changed for two reasons — adjacent inline runs are no longer separated by a space (page 2 holds the report's only such text), and the CeTZ flow of figure 1 is drawn by the rewritten chart renderer. Report pages 1 and 3 kept their hash. The check that the previous tree reproduces the previous manifest byte for byte, and that the two fixes are the only causes, is recorded in `HANDOFF.md`. 2026-12-03 record: `report.pdf` 108,283 B and `deck.pdf` 61,616 B, previews named `<id>-page-<n>.png`.

These files are generated local evidence, not a claim that Windows and Ubuntu match. Byte equality is only meaningful for the same source revision — a manifest recorded from other sources (or with the older preview names) will not hash-match the current artifacts. Any cross-OS aggregate, CI job change or pixel-threshold conclusion needs separate authorization and a real second-platform artifact set.
