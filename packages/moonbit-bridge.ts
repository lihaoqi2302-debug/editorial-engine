import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

interface MoonBitModule {
  run(operation: string, data: string): string;
}

const require = createRequire(import.meta.url);
const artifact = fileURLToPath(new URL("../moonbit/_build/js/release/build/api/api.js", import.meta.url));
let core: MoonBitModule | undefined;

export function runMoonBit<T>(operation: string, data: unknown): T {
  if (!core) {
    if (!existsSync(artifact)) {
      throw new Error("MoonBit editorial core is missing. Install MoonBit and run npm run build:moonbit.");
    }
    core = require(artifact) as MoonBitModule;
  }
  const result = JSON.parse(core.run(operation, JSON.stringify(data))) as { value: T } | { error: string };
  if ("error" in result) throw new Error(result.error);
  return result.value;
}
