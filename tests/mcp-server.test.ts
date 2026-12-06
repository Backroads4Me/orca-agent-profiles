// The contributed MCP server must start from the manifest alone.
//
// Orca launches `contributes.mcpServers` with the agent's working directory, not the
// plugin folder, so a path relative to the install resolves against wherever the agent
// happens to be standing. The manifest therefore launches a bootstrap that resolves the
// stable copy under the Orca scripts folder. These tests run exactly what the manifest
// says, with HOME pointed at a temp folder, and ask the server the two questions every
// MCP client asks first.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { chars } from "../dev/privacy-gate.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(readFileSync(join(repoRoot, "orca-plugin.json"), "utf8")) as {
  contributes?: { mcpServers?: { name: string; command: string; args?: string[] }[] };
};

const SCRIPTS_FOLDER = chars(46, 111, 114, 99, 97); // the Orca data folder, dot-prefixed
const SERVER_PATH = ["agent-profiles", "mcp-server.mjs"];

function server(): { name: string; command: string; args: string[] } {
  const entry = manifest.contributes?.mcpServers?.[0];
  assert.ok(entry, "the manifest must contribute exactly one MCP server");
  assert.equal(manifest.contributes?.mcpServers?.length, 1);
  return { name: entry.name, command: entry.command, args: entry.args ?? [] };
}

/**
 * Ask the server, launched the way the manifest says, one JSON-RPC question per line,
 * and return the answers. `home` is the whole world the server may see.
 */
function ask(home: string, requests: unknown[]): Promise<unknown[]> {
  const { command, args } = server();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: repoRoot, env: { HOME: home, PATH: process.env["PATH"] }, stdio: ["pipe", "pipe", "pipe"] });
    const answers: unknown[] = [];
    const errors: string[] = [];
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let at = buffer.indexOf("\n");
      while (at >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line !== "") answers.push(JSON.parse(line));
        at = buffer.indexOf("\n");
      }
      if (answers.length === requests.length) {
        child.stdin.end();
        resolve(answers);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => errors.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (answers.length !== requests.length) {
        reject(new Error(`server exited ${code} after ${answers.length} answers: ${errors.join("")}`));
      }
    });
    child.stdin.write(requests.map((request) => `${JSON.stringify(request)}\n`).join(""));
  });
}

test("the manifest launches the MCP server from the stable copy, not from the plugin folder", () => {
  const { command, args } = server();
  assert.equal(command, "node", "the server is launched with node itself");
  // Nothing here may resolve against the agent's working directory.
  assert.ok(!args.some((arg) => !arg.startsWith("-") && !arg.includes("homedir")), `a bare relative path would resolve against the agent's cwd: ${args.join(" ")}`);
});

test("the server answers initialize and tools/list when the stable copy is installed", async () => {
  const tree = tempTree("agent-profiles-mcp-");
  try {
    const leaf = SERVER_PATH.slice(0, -1).join("/");
    tree.write(`${SCRIPTS_FOLDER}/scripts/${leaf}/${SERVER_PATH[SERVER_PATH.length - 1]!}`, readFileSync(join(repoRoot, "dist", "mcp-server.mjs")));

    const answers = (await ask(tree.dir, [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    ])) as { id: number; result?: { tools?: unknown[]; serverInfo?: { name?: string } } }[];

    assert.deepEqual(answers.map((answer) => answer.id), [1, 2]);
    assert.equal(answers[0]?.result?.serverInfo?.name, "agent-profiles");
    assert.deepEqual(answers[1]?.result?.tools, [], "S1 contributes no tools yet, and says so");
  } finally {
    tree.remove();
  }
});

test("a missing stable copy is a clean failure, not a hang", async () => {
  const tree = tempTree("agent-profiles-mcp-empty-");
  try {
    const { command, args } = server();
    const status = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(command, args, { cwd: tree.dir, env: { HOME: tree.dir, PATH: process.env["PATH"] }, stdio: ["pipe", "pipe", "pipe"] });
      child.on("error", reject);
      child.on("close", resolve);
      child.stdin.end();
    });
    assert.notEqual(status, 0, "a launch with nothing to serve must report a failure");
  } finally {
    tree.remove();
  }
});
