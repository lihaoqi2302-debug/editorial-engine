import { spawn } from "node:child_process";

if (process.env.EDITORIAL_TEST_CHILD === "1") {
  process.stdout.write(process.env.EDITORIAL_TEST_STDOUT ?? "");
  process.exit(Number(process.env.EDITORIAL_TEST_EXIT ?? "0"));
}

const { renderMarkdownAsync, findProjectRoot } = await import("../../src/index.ts");
const { resolve } = await import("node:path");
const root = findProjectRoot();
let sawPipe = false;
let sawFile = false;
function launch(command: string, args: readonly string[] | undefined, options: Parameters<typeof spawn>[2]): ReturnType<typeof spawn> {
  const typstArgs = args as string[];
  const stdio = (options as { stdio?: unknown }).stdio;
  if (Array.isArray(stdio) && stdio[1] === "pipe") {
    sawPipe = true;
    const error = new Error("synthetic sandbox pipe denial") as NodeJS.ErrnoException;
    error.code = "EPERM";
    throw error;
  }
  sawFile = true;
  return spawn(process.execPath, [process.argv[1]!, ...typstArgs], {
    ...options,
    env: {
      ...process.env,
      EDITORIAL_TEST_CHILD: "1",
      EDITORIAL_TEST_STDOUT: typstArgs[0] === "eval" ? "[]" : "fallback-output",
      EDITORIAL_TEST_EXIT: typstArgs[0] === "compile" ? "1" : "0",
    },
  } as never) as ReturnType<typeof spawn>;
}
try {
  await renderMarkdownAsync("## EPERM\n\n文件回落", { id: "eperm-fallback", mode: "deck" }, {
    root,
    typstSpawn: launch as typeof spawn,
    output: resolve(root, ".editorial/test-output/eperm-fallback.pdf"),
    preview: false,
  });
  throw new Error("synthetic Typst should fail after exercising the file fallback");
} catch (error) {
  const message = (error as Error).message;
  if (!message.includes("fallback-output")) throw error;
  if (!sawPipe || !sawFile) throw new Error(`fallback was not exercised: pipe=${sawPipe}, file=${sawFile}`);
  console.log("EPERM file fallback preserved child output");
}
