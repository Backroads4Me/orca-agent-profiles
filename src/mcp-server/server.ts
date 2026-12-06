// The build entry for dist/mcp-server.mjs: the stdio MCP server the plugin
// contributes. Slice S7 replaces the empty tool set below with `list_profiles` and
// `get_profile`, both reading the one shared schema, and resolves the team file inside
// this server. Installing the stable copy and stamping and enforcing its amendment 26
// ownership header belong to the worker's mcp-copy module (S6, D38), not to this file.
//
// This module imports node: builtins only, so the bundle stays one file an agent can
// launch with `node <path>` and no install step. The manifest launches it through a
// bootstrap that resolves the stable copy under the Orca scripts folder, so this file
// is imported rather than run in that path: `main()` is exported and called only when
// the module is the entry, which is what keeps importing it from taking over stdin.

import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const METHOD_NOT_FOUND = -32601;
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;

/** The MCP protocol revision this server speaks, and the identity it reports. */
const PROTOCOL_VERSION = "2024-11-05";
const SERVER_NAME = "agent-profiles";
const SERVER_VERSION = "0.1.0";

/** The tools served today. Slice S7 fills this in; `tools/list` reports it as-is. */
const TOOLS: readonly { name: string; description: string; inputSchema: object }[] = [];

type Json = { [key: string]: unknown } | unknown;
type Request = { id?: number | string | null; method?: string };

function reply(id: number | string | null | undefined, result: Json): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result })}\n`);
}

function replyError(id: number | string | null | undefined, code: number, message: string): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } })}\n`);
}

function handle(line: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line) as unknown;
  } catch {
    replyError(undefined, PARSE_ERROR, "invalid JSON");
    return;
  }
  // `null`, a bare number and an array are all valid JSON and none is a request.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    replyError(undefined, INVALID_REQUEST, "expected a JSON object");
    return;
  }
  const request = parsed as Request;
  if (request.id === undefined) return; // A notification asks for no answer.

  switch (request.method) {
    case "initialize":
      reply(request.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });
      return;
    case "tools/list":
      reply(request.id, { tools: TOOLS });
      return;
    case "ping":
      reply(request.id, {});
      return;
    default:
      replyError(request.id, METHOD_NOT_FOUND, `unknown method: ${String(request.method ?? "")}`);
  }
}

/** Read JSON-RPC frames from stdin and answer them on stdout. */
export function main(): void {
  const lines = createInterface({ input: process.stdin, terminal: false });
  lines.on("line", handle);
}

/**
 * True when this file is the process entry, not something imported by the bootstrap.
 * Both sides are compared as real paths: Node loads the entry module from its real
 * path, so `node <link>/mcp-server.mjs` through a symlinked folder still counts as
 * the entry, while `process.argv[1]` keeps the link.
 */
function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) main();
