import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";
import { findProjectRoot } from "@editorial/layout-engine";

test("the npm-installed editorial-mcp executable answers an actual initialize request", () => {
  const root=findProjectRoot(), win=process.platform==="win32";
  const file=win ? process.env.ComSpec ?? "cmd.exe" : resolve(root,"node_modules/.bin/editorial-mcp");
  const args=win ? ["/d","/c",".\\node_modules\\.bin\\editorial-mcp.cmd"] : [];
  const request={jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"bin-smoke",version:"1"}}};
  const result=spawnSync(file,args,{cwd:root,encoding:"utf8",input:JSON.stringify(request)+"\n",timeout:15000});
  assert.equal(result.status,0,result.stderr || result.error?.message);
  const messages=result.stdout.trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));
  assert.ok(messages.some(m=>m.id===1 && m.result?.serverInfo?.name),result.stdout);
});
