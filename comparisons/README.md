# 同内容跨平台像素对比（comparisons）

本目录记录"同一内容在两个平台上渲染后是否一致"的本地工作流与结论口径。它是 P2 #13 的收尾说明：仓库内置了一个只依赖 `node:zlib` 的 PNG 解码器，因此**无需 `pngjs`、无需联网**即可比较预览 PNG 的实际像素，而不再只比文件哈希。

## 解码器覆盖范围

`packages/layout-engine/src/png.ts` 支持：

- 8 位通道、非隔行、color type 2（RGB）与 6（RGBA）；
- 全部五种扫描行滤镜（None / Sub / Up / Average / Paeth）；
- 任意数量的 IDAT 块，校验签名与每个块的 CRC；
- RGB 自动扩展为不透明 alpha（A=255）。

会显式报错、绝不猜测的输入：16 位、隔行（Adam7）、调色板 / 灰度等其它 color type、未知关键块、CRC 损坏、截断、zlib 解压失败。辅助块（`tEXt`、`gAMA`、`iCCP` 等）按规范忽略。

> 注意：`pngDecoder` 是清单里的**记录字段**。新清单写 `"builtin"`；历史上写 `"unavailable"` 的旧清单仍可正常读取（hydrate），解码能力由当前运行的工具提供，与清单记录值无关。

## 工作流（两个平台，同一内容）

### 1. 渲染

在每台机器 / 每个平台上执行：

```sh
npm run render:all
```

产物位于 `dist/`（PDF 与逐页预览 PNG）。

### 2. 记录清单（每台机器各一次）

```sh
node --experimental-strip-types packages/layout-engine/src/pixel-check.ts \
  --write dist --root dist --platform windows-latest \
  --output benchmarks/platforms/windows-latest/manifest.json
```

（也可用 `npm run pixel-check -- --write dist ...`。）清单中 artifact 路径相对 `--root`，带字节数与 SHA-256；再次读取时会重新哈希，文件被改动会直接报错，不接受过期清单。

### 3. 把两侧产物汇集到本机

把两个平台的清单和渲染产物下载到同一台机器，保持相对路径，例如：

```text
out/windows/manifest.json
out/windows/*.pdf
out/windows/*.png
out/ubuntu/manifest.json
out/ubuntu/*.pdf
out/ubuntu/*.png
```

### 4. 本地聚合对比

清单文件与 artifact 根目录常常不在同一目录，用 `--left-root` / `--right-root` 分别指定：

```sh
node --experimental-strip-types packages/layout-engine/src/pixel-check.ts \
  out/windows/manifest.json out/ubuntu/manifest.json \
  --left-root out/windows --right-root out/ubuntu \
  --output comparisons/report.json
```

也可以直接传两个产物目录（此时目录自身就是各自的根）：

```sh
node --experimental-strip-types packages/layout-engine/src/pixel-check.ts \
  out/windows out/ubuntu \
  --output comparisons/report.json
```

`--root <dir>` 仍保留：作为两侧共同的默认根；只有一侧需要特殊根时，`--left-root` / `--right-root` 优先于它。

### 5. 阈值

- `--min-match`：0..1 的小数，默认 `0.995`（完全相等的 RGBA 像素占比下限）。
- `--max-channel`：0..255 的整数，默认 `8`（单通道绝对差上限）。

```sh
node --experimental-strip-types packages/layout-engine/src/pixel-check.ts \
  out/windows/manifest.json out/ubuntu/manifest.json \
  --left-root out/windows --right-root out/ubuntu \
  --min-match 0.999 --max-channel 4 --output comparisons/report.json
```

非法值（如 `--min-match 1.5`、`--max-channel 300`）会直接报错退出。

## 判定语义

| 情形 | 结果 |
| --- | --- |
| 文件字节完全相同 | `passed`，PNG 的像素一致性由字节一致隐含（`pixelMatchRate: 1`、`maxChannelDifference: 0`，不解码） |
| PNG 字节不同、两侧均可解码且尺寸相同 | 按 RGBA 精确比较：`pixelMatchRate >= minMatch` 且 `maxChannelDifference <= maxChannel` 才 `passed`，否则 `failed`；报告 `comparison: "byte-hash+pixel-metrics"` |
| PNG 尺寸不同 | `failed`，`pixels.status: "failed"`，原因写明左右尺寸 |
| PNG 字节不同但缺 artifact 根 / 无法解码 | `failed`，`pixels.status: "unsupported"`；没有证据时绝不报告通过 |
| PDF 字节不同 | `failed`（PDF 只比 SHA-256 字节，不做视觉比较） |
| 只给一个清单 | `not-run`；清单为空则 `incomplete`，永远不能当作 `passed` |
| 解码遇到 CRC 损坏、截断或不支持的变体 | `failed`，并在 `pixels.reason` 中给出具体错误 |

报告关键字段：`status`、`comparison`、`thresholds`、`limitations[]`、`left`/`right`、`artifacts[].pixels`（`pixelMatchRate`、`maxChannelDifference`、`reason`）。alpha 参与精确比较；gamma/ICC 等辅助块被忽略，因此"像素全等"只代表解码后的 8 位 RGBA 数值一致。

## 限制（必读）

- PDF 仍只按字节哈希比较，不能替代对 PDF 内容的视觉核对。
- 像素比较是 8 位 RGBA 的数值比较，不判断"看起来是否可接受"；VLM 评审仍为 **not-run**，本工具不做语义/视觉质量判断。
- 当前仓库只有 Windows 本地基线；在两个平台各自真实渲染并产出清单之前，不得宣称跨平台一致。单平台清单的输出永远是 `not-run`。
- 把"下载两个平台的 artifact 并自动聚合对比"的 job 加入 `.github/workflows/pixel-check.yml` **不在本次范围内**：修改 CI 需要单独的授权，本次未改动任何 workflow。当前仍由上述本地步骤手工聚合。
- 生成物 `comparisons/report.json` 是本地证据文件，是否入库由使用者自行决定；本目录只保证工作流可复现。

## 复验命令

```sh
node --experimental-strip-types --test packages/layout-engine/test/pixel-check.test.ts
npm run typecheck
```

测试使用 `node:zlib` 在内存中合成 PNG（含滤镜 0-4 往返、多 IDAT、RGB 扩展、错误变体、单像素差异、尺寸不一致、阈值接受/拒绝、旧清单 hydrate、左右独立根目录），不依赖 Typst，也不依赖 `pngjs`。
