// The contributed MCP server must start from the manifest alone.
//
// Orca launches `contributes.mcpServers` with the agent's working directory, not the
// plugin folder, so a path relative to the install resolves against wherever the agent
// happens to be standing. The manifest therefore launches a bootstrap that resolves the
// stable copy under the home directory, at the location `src/shared/paths.ts` names.
// These tests run exactly what the manifest says, and the direct `node <server>` launch
// a per-bot registration uses, each with HOME pointed at one temp folder and the
// working directory at another that holds no `dist/`, and ask the server the two
// questions every MCP client asks first.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { MCP_SERVER_FILE, MCP_SERVER_MAIN_EXPORT, MCP_SERVER_SEGMENTS } from "../src/shared/paths.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const BUILT_SERVER = join(repoRoot, "dist", "mcp-server.mjs");
const manifest = JSON.parse(readFileSync(join(repoRoot, "orca-plugin.json"), "utf8")) as {
  contributes?: { mcpServers?: { name: string; command: string; args?: string[] }[] };
};

/** How long one conversation may take before the child is killed and the test fails. */
const TIMEOUT_MS = 10_000;

const QUESTIONS = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
];

type Answer = { id: number; result?: { tools?: unknown[]; serverInfo?: { name?: string } } };

function server(): { name: string; command: string; args: string[] } {
  const entry = manifest.contributes?.mcpServers?.[0];
  assert.ok(entry, "the manifest must contribute exactly one MCP server");
  assert.equal(manifest.contributes?.mcpServers?.length, 1);
  return { name: entry.name, command: entry.command, args: entry.args ?? [] };
}

/** A temp HOME and a separate temp working directory that holds no build output. */
type World = { home: TempTree; cwd: TempTree; remove(): void };

function world(): World {
  const home = tempTree("agent-profiles-mcp-home-");
  const cwd = tempTree("agent-profiles-mcp-cwd-");
  assert.ok(!existsSync(join(cwd.dir, "dist")), "the working directory must not hold a build to fall back on");
  return {
    home,
    cwd,
    remove() {
      home.remove();
      cwd.remove();
    },
  };
}

/** Install the built server where the stable copy lives, and return its path. */
function installStableCopy(home: TempTree): string {
  return home.write(MCP_SERVER_SEGMENTS.join("/"), readFileSync(BUILT_SERVER));
}

type Conversation = { answers: unknown[]; code: number | null; stderr: string };

/**
 * Launch a server, send one JSON-RPC question per line, close stdin once every
 * question is answered, and wait for the child to exit. A hang or an unparsable line
 * fails the test, and the child is killed on every path out.
 */
async function converse(launch: { command: string; args: string[]; world: World }, requests: unknown[]): Promise<Conversation> {
  const child = spawn(launch.command, launch.args, {
    cwd: launch.world.cwd.dir,
    env: { HOME: launch.world.home.dir, PATH: process.env["PATH"] },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Conversation>((resolve, reject) => {
      const answers: unknown[] = [];
      let stderr = "";
      let buffer = "";
      timer = setTimeout(() => {
        reject(new Error(`no exit after ${TIMEOUT_MS} ms with ${answers.length} answers: ${stderr}`));
      }, TIMEOUT_MS);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (line === "") continue;
          try {
            answers.push(JSON.parse(line));
          } catch {
            reject(new Error(`the server wrote a line that is not JSON: ${line}`));
            return;
          }
        }
        // Closing stdin is how a client ends the session.
        if (answers.length >= requests.length) child.stdin.end();
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      // A child that exits before reading its input makes the write fail with EPIPE;
      // the exit code and the missing answers already report that.
      child.stdin.on("error", () => undefined);
      child.on("error", reject);
      child.on("close", (code) => resolve({ answers, code, stderr }));
      if (requests.length === 0) child.stdin.end();
      else child.stdin.write(requests.map((request) => `${JSON.stringify(request)}\n`).join(""));
    });
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}

function assertAnswered(conversation: Conversation): void {
  const answers = conversation.answers as Answer[];
  assert.deepEqual(answers.map((answer) => answer.id), [1, 2], `stderr: ${conversation.stderr}`);
  assert.equal(answers[0]?.result?.serverInfo?.name, "agent-profiles");
  assert.deepEqual(answers[1]?.result?.tools, [], "S1 contributes no tools yet, and says so");
  assert.equal(conversation.code, 0, "the server exits cleanly when its client closes stdin");
}

test("the manifest launches the MCP server from the stable copy, not from the plugin folder", () => {
  const { command, args } = server();
  assert.equal(command, "node", "the server is launched with node itself");
  // Nothing here may resolve against the agent's working directory.
  assert.ok(!args.some((arg) => !arg.startsWith("-") && !arg.includes("homedir")), `a bare relative path would resolve against the agent's cwd: ${args.join(" ")}`);
});

test("the manifest's bootstrap resolves the stable copy src/shared/paths.ts names, and calls its main", () => {
  const bootstrap = server().args.find((arg) => arg.includes("homedir"));
  assert.ok(bootstrap, "the manifest must carry the bootstrap");
  const joined = /\.join\(o\.homedir\(\),((?:'[^']*',?)+)\)/.exec(bootstrap);
  assert.ok(joined?.[1], `the bootstrap must join the stable copy path under the home directory: ${bootstrap}`);
  const segments = [...joined[1].matchAll(/'([^']*)'/g)].map((match) => match[1]);
  assert.deepEqual(segments, [...MCP_SERVER_SEGMENTS], "the manifest and src/shared/paths.ts must name the same stable copy");
  assert.ok(bootstrap.includes(`m.${MCP_SERVER_MAIN_EXPORT}()`), `the bootstrap must call the server's ${MCP_SERVER_MAIN_EXPORT}()`);
});

test("the server answers initialize and tools/list when launched as the manifest says", async () => {
  const each = world();
  try {
    installStableCopy(each.home);
    const { command, args } = server();
    assertAnswered(await converse({ command, args, world: each }, QUESTIONS));
  } finally {
    each.remove();
  }
});

test("the server answers when launched directly as the process entry, the way a bot registers it", async () => {
  const each = world();
  try {
    const path = installStableCopy(each.home);
    const team = each.home.write("team.team.json", "{}\n");
    assertAnswered(await converse({ command: "node", args: [path, "--team", team], world: each }, QUESTIONS));
  } finally {
    each.remove();
  }
});

test("the server answers when launched directly through a symlinked folder", async () => {
  const each = world();
  try {
    const path = installStableCopy(each.home);
    const link = join(each.home.dir, "linked-scripts");
    symlinkSync(dirname(path), link, "dir");
    assertAnswered(await converse({ command: "node", args: [join(link, MCP_SERVER_FILE)], world: each }, QUESTIONS));
  } finally {
    each.remove();
  }
});

test("a missing stable copy is a clean failure, not a hang", async () => {
  const each = world();
  try {
    const { command, args } = server();
    const conversation = await converse({ command, args, world: each }, []);
    assert.notEqual(conversation.code, 0, "a launch with nothing to serve must report a failure");
    assert.match(conversation.stderr, /agent-profiles:/, "the failure names the plugin");
  } finally {
    each.remove();
  }
});
