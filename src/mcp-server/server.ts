// The build entry for dist/mcp-server.mjs: the stdio MCP server the plugin
// contributes. Slice S7 replaces the empty tool set and the refusal below with
// `list_profiles` and `get_profile`, both reading the one shared schema, and adds
// the ownership header the stable copy carries.
//
// This module imports node: builtins only, so the bundle stays one file an agent
// can launch with `node <path>` and no install step.

import { createInterface } from "node:readline";

const METHOD_NOT_IMPLEMENTED = -32601;
const PARSE_ERROR = -32700;
const NOT_FOUND_MESSAGE = "agent-profiles: no tool is served yet";

type Request = { id?: number | string; method?: string };

function reply(id: number | string | undefined, error: { code: number; message: string }): void {
  const frame = { jsonrpc: "2.0", id: id ?? null, error };
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

function handle(line: string): void {
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
  } catch {
    reply(undefined, { code: PARSE_ERROR, message: "invalid JSON" });
    return;
  }
  if (request.id === undefined) return; // A notification needs no answer.
  reply(request.id, { code: METHOD_NOT_IMPLEMENTED, message: NOT_FOUND_MESSAGE });
}

export function main(): void {
  const lines = createInterface({ input: process.stdin, terminal: false });
  lines.on("line", handle);
}

main();
