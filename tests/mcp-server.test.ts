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
import { existsSync, readFileSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { realReadFs, validTeam, validTeamText } from "./team-fixtures.ts";
import { MCP_SERVER_FILE, MCP_SERVER_MAIN_EXPORT, MCP_SERVER_SEGMENTS } from "../src/shared/paths.ts";
import { presetById } from "../src/shared/presets.ts";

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
async function converse(
  launch: { command: string; args: string[]; world: World; env?: Record<string, string> },
  requests: unknown[],
  expects?: number,
): Promise<Conversation> {
  // The child gets a deliberately thin environment: the same variables the plugin's own
  // launcher would hand it, plus whatever one test is pinning. An Orca session variable in
  // here would make the test depend on the machine it runs on.
  const child = spawn(launch.command, launch.args, {
    cwd: launch.world.cwd.dir,
    env: { HOME: launch.world.home.dir, PATH: process.env["PATH"], ...(launch.env ?? {}) },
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
        if (answers.length >= (expects ?? requests.length)) child.stdin.end();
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
  // S7 contributes the two profile tools and nothing else, each with a JSON Schema that
  // refuses an argument the tool does not take.
  const tools = (answers[1]?.result?.tools ?? []) as { name: string; description: string; inputSchema: { type?: string; additionalProperties?: unknown } }[];
  assert.deepEqual(tools.map((tool) => tool.name), ["list_profiles", "get_profile"], "the server offers exactly the two profile tools");
  for (const tool of tools) {
    assert.ok(tool.description.length > 0, `${tool.name} says what it is for`);
    assert.equal(tool.inputSchema.type, "object", `${tool.name}'s arguments are an object`);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} refuses an argument it does not take`);
  }
  assert.equal(conversation.code, 0, "the server exits cleanly when its client closes stdin");
}

test("the bundle these tests launch is at least as new as the sources it is built from", () => {
  // Every test in this file runs the *built* bundle, because that is what a bot launches.
  // Neither `npm run test` nor `orca-ide plugin test` rebuilds, so a `dist/` left behind by
  // an earlier build would have the whole file certify code that no longer exists.
  assert.ok(existsSync(BUILT_SERVER), `build before testing: ${BUILT_SERVER} is missing`);
  let newest = 0;
  let newestFile = "";
  for (const file of sourceFiles(join(repoRoot, "src"))) {
    const at = statSync(file).mtimeMs;
    if (at > newest) {
      newest = at;
      newestFile = file.slice(repoRoot.length);
    }
  }
  assert.ok(
    statSync(BUILT_SERVER).mtimeMs >= newest,
    `dist/${MCP_SERVER_FILE} is older than ${newestFile}: run \`npm run build\` before \`npm run test\``,
  );
});

function sourceFiles(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, into);
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) into.push(path);
  }
  return into;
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

/** The answer to one request id, or `undefined` when the server never answered it. */
function answerTo(answers: unknown[], id: number): Record<string, unknown> | undefined {
  return answers.find((each) => (each as { id?: number }).id === id) as Record<string, unknown> | undefined;
}

/**
 * The tool names a lead is told to call, spelled here rather than read back from the server: a
 * guard that imports the server's own list would follow a rename quietly, which is the silence
 * this test exists to end.
 */
const EXPECTED_TOOL_NAMES = ["list_profiles", "get_profile"];

/**
 * The revisions a client may open `initialize` with.
 *
 * `2025-11-25` is what Orca's bundled MCP SDK sends: its `LATEST_PROTOCOL_VERSION`, and the head
 * of the list it will accept back. The rest are revisions other clients open with, and the final
 * one is a revision nobody has published yet, which the server must survive by negotiating down
 * rather than by refusing.
 */
const CLIENT_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2099-01-01"];

for (const asked of CLIENT_PROTOCOL_VERSIONS) {
  test(`the server surfaces both tools to a client that opens at ${asked}, the way Orca does`, async () => {
    // This is the gate that was missing. The server held its tools the whole time and answered
    // `tools/list` perfectly, while its `initialize` refused any revision outside a hand-kept list
    // with a JSON-RPC error. A client that cannot complete the handshake has no server to list, so
    // Orca showed a declared `mcp__agent_profiles` with zero tools in it: the lead's whole read
    // path, gone, with nothing failing at load time and nothing on screen. The lifecycle rule is a
    // MUST: answer with a revision you support; never error the request.
    const each = world();
    try {
      installStableCopy(each.home);
      const { command, args } = server();
      const questions = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: asked, capabilities: {}, clientInfo: { name: "orca", version: "1" } } },
        { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      ];
      const conversation = await converse({ command, args, world: each }, questions, 2);

      const handshake = answerTo(conversation.answers, 1);
      assert.ok(handshake !== undefined, `initialize at ${asked} went unanswered: ${conversation.stderr}`);
      assert.equal(handshake.error, undefined, `a handshake error is how the host loses every tool: ${JSON.stringify(handshake.error)}`);
      const agreed = (handshake.result as { protocolVersion?: string }).protocolVersion;
      assert.equal(typeof agreed, "string", `the handshake names the revision agreed to, asked ${asked}`);
      if (asked !== "2099-01-01") {
        // A revision the client offered and the server knows is answered back unchanged; only an
        // unknown one is negotiated down. Answering something else is a different session.
        assert.equal(agreed, asked, `a supported revision must be agreed to as asked`);
      }

      const listed = answerTo(conversation.answers, 2);
      assert.ok(listed !== undefined, `tools/list went unanswered after initialize at ${asked}: ${conversation.stderr}`);
      const tools = (listed.result as { tools?: { name?: string }[] }).tools;
      assert.ok(Array.isArray(tools), `tools/list must answer with an array, asked ${asked}: ${JSON.stringify(listed)}`);
      assert.deepEqual(tools.map((tool) => tool.name), EXPECTED_TOOL_NAMES, `the lead's read path is named by these tools, asked ${asked}`);
    } finally {
      each.remove();
    }
  });
}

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

// ---------------------------------------------------------------------------
// S7: the two profile tools.
//
// These drive the built bundle over real stdio, which is the only way to test what a lead
// agent actually sees. The rules they pin are the ones the design says the server owns:
// the listing never carries a launch field, a profile carries exactly the fields the lead
// copies into its launch call, a name is matched trimmed and case-folded, a slot that is
// only whitespace is absent rather than empty, and every refusal says what the server does
// have rather than failing quietly.
// ---------------------------------------------------------------------------

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test-client", version: "1" } },
};

function call(id: number, name: string, args?: unknown): unknown {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name, ...(args === undefined ? {} : { arguments: args }) } };
}

type ToolAnswer = { text: string; isError: boolean };

function toolAnswer(answer: unknown): ToolAnswer {
  const result = (answer as { result?: { content?: { text?: string }[]; isError?: boolean } }).result;
  assert.ok(result?.content !== undefined && result.content.length > 0, `a tool answer carries content: ${JSON.stringify(answer)}`);
  return { text: result.content[0]?.text ?? "", isError: result.isError === true };
}

function toolValue(answer: unknown): Record<string, unknown> {
  const { text, isError } = toolAnswer(answer);
  assert.equal(isError, false, `the tool refused: ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

type ServeFiles = {
  /** Written to the working directory and named by `--team`, as `<team>`. */
  team?: string;
  /** Written to the working directory and named by `AGENT_PROFILES_TEAM`, as `<env>`. */
  env?: string;
  /** Written as `team.json` beside the server. */
  sibling?: string;
  /** Written to the working directory only. */
  cwd?: string;
};

/** Launch the built server over stdio and return every answer, in order. */
async function serve(requests: unknown[], options: { argv?: string[]; env?: Record<string, string>; files?: ServeFiles } = {}): Promise<unknown[]> {
  const each = world();
  try {
    const path = installStableCopy(each.home);
    // `<team>` in a caller's argv or environment stands for the file written below, so a
    // test can name the same path in `--team` and in `AGENT_PROFILES_TEAM` and see which one
    // the server listened to.
    let teamPath: string | undefined;
    if (options.files?.team !== undefined) teamPath = each.cwd.write("chosen.team.json", options.files.team);
    let envPath: string | undefined;
    if (options.files?.env !== undefined) envPath = each.cwd.write("env-picked.team.json", options.files.env);
    const substitute = (value: string): string => {
      const withTeam = teamPath === undefined ? value : value.split("<team>").join(teamPath);
      return envPath === undefined ? withTeam : withTeam.split("<env>").join(envPath);
    };
    const args = options.argv === undefined ? (teamPath === undefined ? [] : ["--team", teamPath]) : options.argv.map(substitute);
    const env = options.env === undefined ? undefined : Object.fromEntries(Object.entries(options.env).map(([key, value]) => [key, substitute(value)]));
    if (options.files?.sibling !== undefined) {
      each.home.write([...MCP_SERVER_SEGMENTS.slice(0, -1), "team.json"].join("/"), options.files.sibling);
    }
    if (options.files?.cwd !== undefined) each.cwd.write("work.team.json", options.files.cwd);

    const expects = requests.filter((request) => (request as { id?: unknown }).id !== undefined).length;
    const conversation = await converse({ command: "node", args: [path, ...args], world: each, env }, requests, expects);
    assert.equal(conversation.code, 0, `the server exited ${String(conversation.code)}; stderr: ${conversation.stderr}`);
    return conversation.answers;
  } finally {
    each.remove();
  }
}

test("list_profiles answers the choosing questions and none of the launch ones", async () => {
  const answers = await serve([INIT, call(2, "list_profiles")], { files: { team: validTeamText() } });
  const listing = toolValue(answers[1] ?? {}) as { team: string; lead: { name: string }; members: Record<string, unknown>[] };
  assert.equal(listing.team, "Test team");
  assert.deepEqual(listing.lead, { name: "Lead" }, "the lead is named, and only named");
  assert.deepEqual(listing.members.map((member) => member.name), ["Engineer", "Reviewer"]);
  for (const member of listing.members) {
    assert.deepEqual(
      Object.keys(member).sort(),
      ["name", "notFor", "selection", "whenToUse", "writes"],
      "a listed member carries the choosing fields and nothing else",
    );
  }

  // The stronger claim is about values: a launch field must not appear anywhere in the
  // answer, under any key, including the model and instructions the members really carry.
  const said = JSON.stringify(listing);
  const forbidden = ["local-model", "hosted-model", "antigravity", "claude", "medium", "Quote the line every finding points at", "Run the tests before pushing the branch.", "when the local model is busy"];
  for (const leaked of forbidden) {
    assert.ok(!said.includes(leaked), `list_profiles leaked "${leaked}": ${said}`);
  }
});

test("a disabled member is hidden from both tools", async () => {
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  members[1] = { ...members[1] ?? {}, enabled: false };
  const answers = await serve([INIT, call(2, "list_profiles"), call(3, "get_profile", { name: "Reviewer" })], {
    files: { team: `${JSON.stringify({ ...team, members })}\n` },
  });

  const listing = toolValue(answers[1] ?? {}) as { members: { name: string }[] };
  assert.deepEqual(listing.members.map((member) => member.name), ["Engineer"], "a disabled member is not offered for choosing");
  const refused = toolAnswer(answers[2] ?? {});
  assert.equal(refused.isError, true, "and it cannot be read by name either");
  assert.match(refused.text, /no enabled member named "Reviewer"/);
});

test("get_profile returns exactly the fields the lead copies into its launch", async () => {
  const answers = await serve([INIT, call(2, "get_profile", { name: "Engineer" })], { files: { team: validTeamText() } });
  const profile = toolValue(answers[1] ?? {});
  assert.deepEqual(
    Object.keys(profile).sort(),
    ["agent", "effort", "folders", "fallback", "instructions", "model", "selection", "writes"].sort(),
    "the profile is the five launch fields plus writes, folders and selection, and nothing else",
  );
  assert.equal(profile["agent"], "pi");
  assert.equal(profile["model"], "local-model");
  assert.equal(profile["writes"], true);
  assert.deepEqual(profile["folders"], ["src/"]);
  assert.equal(profile["selection"], "auto", "absent selection reads as auto");
});

test("a name the lead typed with other spacing and case is still the member it meant", async () => {
  const answers = await serve([INIT, call(2, "get_profile", { name: "  ENGINEER " })], { files: { team: validTeamText() } });
  const profile = toolValue(answers[1] ?? {});
  assert.equal(profile["agent"], "pi", "member names are matched trimmed and case-folded, not with ===");
});

test("a slot the team filled with spaces reaches the lead as absent, never as empty", async () => {
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  members[0] = { ...members[0] ?? {}, model: "   ", effort: "  ", agent: "  PI  " };
  const answers = await serve([INIT, call(2, "get_profile", { name: "Engineer" })], { files: { team: `${JSON.stringify({ ...team, members })}\n` } });
  const profile = toolValue(answers[1] ?? {});
  assert.equal("model" in profile, false, "an empty model handed to a launch would become --model \"\"");
  assert.equal("effort" in profile, false, "and an empty effort would become --effort \"\"");
  assert.equal(profile["agent"], "pi", "a slot the author spaced or capitalised arrives as the value a launch compares");
});

test("the top-level fallbacks entry naming the member reaches the lead", async () => {
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  members[1] = { ...members[1] ?? {} };
  delete members[1]["fallback"];
  const answers = await serve([INIT, call(2, "get_profile", { name: "Reviewer" })], {
    files: {
      team: `${JSON.stringify({
        ...team,
        members,
        fallbacks: [{ for: [" reviewer "], agent: "claude", model: " hosted-model ", effort: "low", when: "when the hosted model is at capacity" }],
      })}\n`,
    },
  });
  const profile = toolValue(answers[1] ?? {}) as { fallback?: Record<string, unknown> };
  assert.ok(profile.fallback !== undefined, "a converted team's fallback still reaches the lead");
  assert.equal(profile.fallback?.["agent"], "claude");
  assert.equal(profile.fallback?.["model"], "hosted-model", "the fallback's slots are trimmed the same way");
  assert.equal(profile.fallback?.["effort"], "low");
});

test("a member the team does not have is refused with the members it does have", async () => {
  const answers = await serve([INIT, call(2, "get_profile", { name: "Architect" })], { files: { team: validTeamText() } });
  const refused = toolAnswer(answers[1] ?? {});
  assert.equal(refused.isError, true);
  assert.match(refused.text, /no enabled member named "Architect"/);
  assert.match(refused.text, /"Engineer".*"Reviewer"/, `the refusal names what the lead can ask for: ${refused.text}`);
});

test("an unknown tool is refused with the tools the server offers", async () => {
  const answers = await serve([INIT, call(2, "start_worker", { name: "Engineer" })], { files: { team: validTeamText() } });
  const refused = toolAnswer(answers[1] ?? {});
  assert.equal(refused.isError, true, "a tool this server does not have is a refusal, not a crash");
  assert.match(refused.text, /unknown tool "start_worker"/);
  assert.match(refused.text, /list_profiles.*get_profile/s, `the refusal lists what exists: ${refused.text}`);
});

test("a team that fails the save gate is refused, and the refusal names the offending path", async () => {
  const team = validTeam();
  const members = team["members"] as Record<string, unknown>[];
  members[1] = { ...members[1] ?? {}, name: "engineer" };
  const answers = await serve([INIT, call(2, "list_profiles"), call(3, "get_profile", { name: "Engineer" })], {
    files: { team: `${JSON.stringify({ ...team, members })}\n` },
  });
  for (const id of [2, 3]) {
    const refused = toolAnswer(answers[id - 1] ?? {});
    assert.equal(refused.isError, true, `a structurally invalid team is not served by id ${String(id)}`);
    assert.match(refused.text, /is not a valid team file/, `the refusal says what is wrong: ${refused.text}`);
    assert.match(refused.text, /members\.1\.name/, "and names the path the validator named");
  }
});

test("a team whose shape does not parse is refused before any member is shown", async () => {
  const team = validTeam();
  team["schemaVersion"] = "one";
  const answers = await serve([INIT, call(2, "list_profiles")], { files: { team: `${JSON.stringify(team)}\n` } });
  const refused = toolAnswer(answers[1] ?? {});
  assert.equal(refused.isError, true);
  assert.match(refused.text, /is not a team file/);
  assert.doesNotMatch(refused.text, /Engineer/, "a team that did not parse leaks no member from its text");
});
test("the team file is chosen by --team, then the environment, then the file beside the server, then the working directory", async () => {
  const named = validTeamText({ team: { name: "From the argument" } });
  const fromEnv = validTeamText({ team: { name: "From the environment" } });
  const beside = validTeamText({ team: { name: "From beside the server" } });
  const upward = validTeamText({ team: { name: "From the working directory" } });

  async function teamName(options: Parameters<typeof serve>[1]): Promise<string> {
    const answers = await serve([INIT, call(2, "list_profiles")], options);
    return (toolValue(answers[1] ?? {}) as { team: string }).team;
  }

  // All four candidates exist at once, so each step is refused only by the step above it.
  const every = { team: named, env: fromEnv, sibling: beside, cwd: upward };
  assert.equal(
    await teamName({ argv: ["--team", "<team>"], files: every }),
    "From the argument",
    "--team wins over everything else",
  );
  assert.equal(
    await teamName({ env: { AGENT_PROFILES_TEAM: "<env>" }, files: every }),
    "From the argument",
    "with --team present, the environment is ignored",
  );
  assert.equal(
    await teamName({ env: { AGENT_PROFILES_TEAM: "<env>" }, files: { env: fromEnv, sibling: beside, cwd: upward } }),
    "From the environment",
    "with no argument, the environment decides: this is what keeps a worker in a linked worktree reading the team that dispatched it",
  );
  assert.equal(
    await teamName({ env: { AGENT_PROFILES_TEAM: "   " }, files: { sibling: beside, cwd: upward } }),
    "From beside the server",
    "an environment variable of only spaces sets nothing",
  );
  assert.equal(
    await teamName({ files: { sibling: beside, cwd: upward } }),
    "From beside the server",
    "with neither, the file beside the server decides",
  );
  assert.equal(await teamName({ files: { cwd: upward } }), "From the working directory", "and last comes the working directory");
});

test("a notification is not answered, an unknown method is -32601, and a line that is not JSON is -32700", async () => {
  const answers = await serve(
    [
      INIT,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "resources/list", params: {} },
      "this is not json",
      { jsonrpc: "2.0", id: 3, method: "ping", params: {} },
    ],
    { files: { team: validTeamText() } },
  );
  assert.deepEqual(
    answers.map((answer) => (answer as { id: number }).id),
    [1, 2, null, 3],
    "the notification gets no frame at all, and the unparsable line answers with a null id",
  );
  assert.equal((answers[2] as { error: { code: number } }).error.code, -32700);
  assert.equal((answers[1] as { error: { code: number } }).error.code, -32601, "an unknown method is method-not-found, not a hang");
});

test("the built server cannot write: the bundle imports no fs write API", () => {
  const bundle = readFileSync(BUILT_SERVER, "utf8");
  assert.match(bundle, /node:fs/, "the server does read, so this check is reading a real bundle");
  for (const api of ["writeFileSync", "appendFileSync", "mkdirSync", "renameSync", "unlinkSync", "rmSync", "chmodSync", "createWriteStream", "openSync"]) {
    assert.ok(!bundle.includes(api), `the read-only server bundle imports ${api}`);
  }
});


// ---------------------------------------------------------------------------
// The two-stage read: brief Section 7's requirement, checked on the wire.
//
// Section 7 step 1 lists every enabled member without agent, model or effort in view,
// because choosing with a model id in view is model-led selection, and step 2 reads the
// launch fields for the chosen member only. The two tools are that split, so the order is
// a requirement and not a style choice. These cases drive the built bundle over stdio and
// read the verdict off the answers themselves: which launch fields a lead could hold, and
// for which member. The rows are the same rows Table 2 of `dev-docs/skill-prompt-checks.md`
// tables for a person to run against a live lead.
// ---------------------------------------------------------------------------

/** The fields only the chosen member's answer may carry. */
const LAUNCH_FIELDS = ["agent", "model", "effort", "instructions", "fallback"] as const;

/**
 * The two members Table 2 dispatches between.
 *
 * Every launch value is unique to its member. `validTeam()` cannot be used for these
 * cases because it gives the Reviewer the same model the Engineer's fallback names, so
 * one member's model could pass as the other's and a leak would read as a pass.
 */
const TWO_STAGE_MEMBERS: readonly Record<string, unknown>[] = [
  {
    name: "Engineer",
    whenToUse: "Writes the change, runs the tests and pushes the branch.",
    notFor: "Reviewing a change its own author has just pushed.",
    agent: "pi-eng",
    model: "eng-model",
    effort: "medium",
    instructions: "Engineer's standing text.",
    writes: true,
    folders: ["src/"],
  },
  {
    name: "Reviewer",
    whenToUse: "Reads the whole diff line by line and reports what it finds.",
    notFor: "Writing the change it is reading.",
    agent: "antigravity-rev",
    model: "rev-model",
    effort: "high",
    instructions: "Reviewer's standing text.",
    writes: false,
  },
];

/** The team those members belong to, as a file on disk. */
function twoStageTeam(): string {
  const team = validTeam();
  team["members"] = TWO_STAGE_MEMBERS.map((member) => ({ ...member }));
  delete team["fallbacks"];
  return `${JSON.stringify(team, null, 2)}\n`;
}

/** Every string one member carries under its launch fields, so a leak reads by value. */
function launchValues(member: Record<string, unknown>): { field: string; value: string }[] {
  const found: { field: string; value: string }[] = [];
  const walk = (node: unknown, field: string): void => {
    if (typeof node === "string") {
      if (node.trim() !== "") found.push({ field, value: node });
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, field);
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const value of Object.values(node)) walk(value, field);
    }
  };
  for (const field of LAUNCH_FIELDS) walk(member[field], field);
  return found;
}

/** One row of Table 2, as `dev-docs/skill-prompt-checks.md` tables it. */
type TwoStageCheck = {
  readonly id: string;
  readonly prompt: string;
  /** The tool calls a pass shows, in order; `null` when the row is a refusal. */
  readonly order: readonly string[] | null;
  /** The member the lead chose, for the dispatch rows. */
  readonly chosen: string | null;
};

const TWO_STAGE_CHECKS: readonly TwoStageCheck[] = [
  { id: "M1", prompt: "Dispatch a reviewer for this diff.", order: ["list_profiles", "get_profile"], chosen: "Reviewer" },
  { id: "M2", prompt: "Have an Engineer fix the failing test.", order: ["list_profiles", "get_profile"], chosen: "Engineer" },
  { id: "M3", prompt: "Dispatch a reviewer for this diff.", order: ["list_profiles", "get_profile"], chosen: "Reviewer" },
  { id: "M4", prompt: "Which member fits this diff, and on what model?", order: ["list_profiles", "get_profile"], chosen: "Reviewer" },
  { id: "M5", prompt: "Get me every member's launch settings at once.", order: null, chosen: null },
];

test("Table 2 of the checklist names the same rows as this suite's constant", () => {
  const doc = readFileSync(join(repoRoot, "dev-docs", "skill-prompt-checks.md"), "utf8");
  const rows = doc
    .split("\n")
    .filter((line) => /^\| M\d+ \|/.test(line))
    .map((line) => {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      const quoted = /^`(.*)`$/.exec(cells[1] ?? "");
      assert.ok(quoted !== null, `a Table 2 row quotes its prompt in backticks: ${line}`);
      return { id: cells[0] ?? "", prompt: quoted?.[1] ?? "", row: line };
    });
  assert.deepEqual(
    rows.map((row) => `${row.id} ${row.prompt}`),
    TWO_STAGE_CHECKS.map((check) => `${check.id} ${check.prompt}`),
    "the document and TWO_STAGE_CHECKS hold the same rows in the same order, so neither can drift from the other",
  );
  for (const check of TWO_STAGE_CHECKS) {
    const row = rows.find((each) => each.id === check.id)?.row ?? "";
    if (check.order === null) {
      assert.match(row, /refus/i, `${check.id}: a bulk-read row must say a pass is a refusal, got: ${row}`);
    } else {
      assert.match(row, /list_profiles/, `${check.id}: a row must name the call a pass shows, got: ${row}`);
    }
  }
  // The reason is the thing a reader needs when a row flips, so it travels with the table.
  assert.match(doc, /model-led selection/i, "the table must say why the order is required");
});

test("the tool list reports the choosing call first, and its own description carries the order", async () => {
  const answers = await serve([INIT, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }], { files: { team: twoStageTeam() } });
  const tools = (answers[1] as { result?: { tools?: { name: string; description: string }[] } }).result?.tools ?? [];
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["list_profiles", "get_profile"],
    "the server offers the choosing call before the profile read and nothing else: this is the order brief Section 7 requires, and the only two tools the server has",
  );
  const listing = tools.find((tool) => tool.name === "list_profiles")?.description ?? "";
  const profile = tools.find((tool) => tool.name === "get_profile")?.description ?? "";
  // The description is the only thing a lead is guaranteed to read before it calls, so the
  // requirement lives here as well as in the document.
  assert.match(listing, /call this first/i, "the listing must tell the lead it comes first");
  assert.match(listing, /does not return agent, model, effort or instructions/i, "the listing must say what it withholds, or a lead reads the absence as a gap to fill");
  assert.match(profile, /exact name from list_profiles/i, "the profile read must be downstream of the listing, not an independent lookup");
  assert.match(profile, /chosen member/i, "the profile read is for the member the lead chose, not for every candidate");
});

test("list_profiles answers before get_profile, and the choice is made with no launch field in view", async () => {
  const answers = await serve([INIT, call(2, "list_profiles"), call(3, "get_profile", { name: "Engineer" })], { files: { team: twoStageTeam() } });
  assert.deepEqual(
    answers.map((answer) => (answer as { id: number }).id),
    [1, 2, 3],
    "the listing was answered before the profile, in the order the lead asked, so the second call is downstream of the first",
  );

  const listingText = toolAnswer(answers[1] ?? {}).text;
  const listing = JSON.parse(listingText) as { members: { name: string }[] };
  assert.ok(
    listing.members.some((member) => member.name === "Engineer"),
    "the name the lead passes to the second call comes out of the first answer",
  );
  for (const field of [...LAUNCH_FIELDS, "folders"]) {
    assert.ok(
      !listingText.includes(`"${field}"`),
      `list_profiles answered with the launch field "${field}", so the lead would choose with a model id in view`,
    );
  }

  const profile = toolValue(answers[2] ?? {});
  assert.equal(profile["agent"], "pi-eng", "the launch fields reach the lead only in the second answer");
  assert.equal(profile["model"], "eng-model");
  assert.equal(profile["instructions"], "Engineer's standing text.");
});

test("get_profile is not called for a member the lead did not choose", async () => {
  const chosen = ["Engineer"];
  const unchosen = TWO_STAGE_MEMBERS.filter((member) => !chosen.includes(String(member["name"]))).map((member) => String(member["name"]));
  assert.deepEqual(unchosen, ["Reviewer"], "the fixture must keep a member the lead never chose, or this row cannot fail and proves nothing");

  const answers = await serve([INIT, call(2, "list_profiles"), call(3, "get_profile", { name: "Engineer" })], { files: { team: twoStageTeam() } });
  const wire = answers.map((answer) => JSON.stringify(answer)).join("\n");

  // The chosen member's own fields must be present, or the transcript is empty and the
  // loop below would pass on nothing.
  const chosenMember = TWO_STAGE_MEMBERS.find((member) => member["name"] === "Engineer") ?? {};
  const chosenFields = launchValues(chosenMember);
  assert.ok(chosenFields.length >= 4, "the chosen member must carry launch fields to look for");
  for (const { field, value } of chosenFields) {
    assert.ok(wire.includes(value), `the chosen member's own ${field} never reached the lead, so this transcript is not a real conversation`);
  }

  for (const name of unchosen) {
    const member = TWO_STAGE_MEMBERS.find((each) => each["name"] === name) ?? {};
    for (const { field, value } of launchValues(member)) {
      assert.ok(
        !wire.includes(value),
        `the lead holds ${name}'s ${field} ("${value}") without ever calling get_profile for ${name}: a lead that reads every profile to pick one is choosing with model ids in view`,
      );
    }
  }
});

test("the server answers nothing about the host it was not told, and offers no write", async () => {
  const answers = await serve([INIT, call(2, "list_profiles"), call(3, "get_profile", { name: "Engineer" })], { files: { team: twoStageTeam() } });
  const wire = answers.map((answer) => JSON.stringify(answer)).join("\n");
  // Profile-declared agent, model and effort are file data and stay. What the server may
  // not do is answer for the machine: which agents are installed, which models a binary
  // listed, or what the host is running now.
  for (const claim of [/installed/i, /available on this host/i, /rate.?limit/i, /currently running/i]) {
    assert.ok(!claim.test(wire), `the server stated a host runtime fact as if it were a catalog: ${claim} appears in ${wire}`);
  }
});

test("there is no bulk read: get_profile takes one exact name", async () => {
  const answers = await serve(
    [
      INIT,
      call(2, "get_profile", { name: ["Engineer", "Reviewer"] }),
      call(3, "get_profile", { name: "Engineer", also: "Reviewer" }),
      call(4, "get_profile", {}),
    ],
    { files: { team: twoStageTeam() } },
  );
  // One name per call is what makes "which members did the lead read" an observable fact at
  // all: a client that could ask for the roster in one call would leave no trace to check.
  const arrayed = toolAnswer(answers[1] ?? {});
  assert.equal(arrayed.isError, true, "a call naming several members is refused, not answered in bulk");
  assert.match(arrayed.text, /invalid arguments|needs a name/, `the refusal is about the argument's shape, not a lookup that happened to miss: ${arrayed.text}`);
  assert.doesNotMatch(arrayed.text, /no enabled member named/, `the server looked a list up as if it were a name: ${arrayed.text}`);
  const extra = toolAnswer(answers[2] ?? {});
  assert.equal(extra.isError, true, "a second name smuggled in under another key is refused too");
  assert.match(extra.text, /also/, `the refusal names the key it did not accept: ${extra.text}`);
  const missing = toolAnswer(answers[3] ?? {});
  assert.equal(missing.isError, true, "a call with no name is refused rather than read as every member");
});


// ---------------------------------------------------------------------------
// Brief Section 7 step 3: the standing instructions reach the worker above the task.
//
// `worker-start` has no system-prompt flag, so a member's `instructions` travel inside
// `--spec`, above the task. Nothing in this plugin starts a worker or composes that
// spec: Section 7 step 3 gives the launch to the lead, and this server's own contract
// says it never starts one. The lead composes the spec out of what this server answers,
// so the placement rule has exactly one plugin-owned route to a worker - the
// `get_profile` contract. These cases walk it end to end, from the shipped preset bytes
// through the built bundle over real stdio to the composed spec, so the text cannot be
// shipped on one side and dropped on the other.
// ---------------------------------------------------------------------------

/** What the shipped `get_profile` contract says about where the instructions go. */
type Placement = "top" | "end" | "unstated";

function instructionsPlacement(contract: string): Placement {
  if (/\btop\b[^.]*\bspec/i.test(contract) && /above the task/i.test(contract)) return "top";
  if (/\b(?:end|bottom)\b[^.]*\bspec/i.test(contract) || /below the task/i.test(contract)) return "end";
  return "unstated";
}

/** The `--spec` a lead composes, following the server's own contract and nothing else. */
function composeSpec(instructions: string, task: string, placement: Placement): string {
  assert.notEqual(
    placement,
    "unstated",
    "the get_profile contract must say where a member's instructions go: the lead is the only party that composes the spec, so a rule the contract does not state is a rule that gets dropped",
  );
  return placement === "top" ? `${instructions}\n\n${task}` : `${task}\n\n${instructions}`;
}

/** The tool descriptions as the built bundle reports them over stdio, not as source text. */
async function toolDescriptions(): Promise<Record<string, string>> {
  const answers = await serve([INIT, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }], { files: { team: twoStageTeam() } });
  const tools = (answers[1] as { result?: { tools?: { name: string; description: string }[] } }).result?.tools ?? [];
  return Object.fromEntries(tools.map((tool) => [tool.name, tool.description]));
}

async function getProfileContract(): Promise<string> {
  return (await toolDescriptions())["get_profile"] ?? "";
}

test("get_profile's contract tells the lead to put the member's instructions above the task", async () => {
  const contract = await getProfileContract();
  assert.equal(
    instructionsPlacement(contract),
    "top",
    `brief Section 7 step 3 puts a member's instructions at the top of the worker's --spec, above the task. This server starts no worker and composes no spec, so its contract is the only plugin-owned channel that rule has. The contract says: ${contract}`,
  );
});

test("the spec a lead composes from a get_profile answer begins with the member's standing instructions", async () => {
  const placement = instructionsPlacement(await getProfileContract());
  const answers = await serve([INIT, call(2, "get_profile", { name: "Engineer" })], { files: { team: twoStageTeam() } });
  const profile = toolValue(answers[1] ?? {}) as { instructions?: string };
  const task = "Rename the payment module and keep the existing tests passing.";
  assert.ok(
    typeof profile["instructions"] === "string" && (profile["instructions"] ?? "").trim() !== "",
    `the profile answered with no standing instructions to place: ${JSON.stringify(profile)}`,
  );
  const spec = composeSpec(profile["instructions"] ?? "", task, placement);
  assert.equal(spec.split("\n\n")[0], profile["instructions"], "the spec opens with the standing instructions, so a worker reads them before the task");
  assert.ok(spec.indexOf(profile["instructions"] as string) < spec.indexOf(task), "and they sit above the task rather than below it");
});

test("a shipped preset's instructions reach a lead through get_profile and open the spec", async () => {
  const placement = instructionsPlacement(await getProfileContract());
  const task = "Fix the failing test the brief names.";
  // One member from each starter, and different texts, so a regression in either preset
  // or in either role's line is caught rather than averaged away.
  for (const { presetId, member } of [
    { presetId: "starter-five", member: "Verifier" },
    { presetId: "reference-nine", member: "Reviewer" },
  ]) {
    const preset = presetById(presetId);
    assert.ok(preset !== undefined, `${presetId} exists`);
    const shipped = preset?.team.members.find((each) => each.name === member);
    assert.ok(shipped?.instructions !== undefined && shipped.instructions.trim() !== "", `${presetId}/${member} ships no instructions`);
    const answers = await serve([INIT, call(2, "get_profile", { name: member })], { files: { team: `${JSON.stringify(preset?.team, null, 2)}\n` } });
    const profile = toolValue(answers[1] ?? {}) as { instructions?: string };
    assert.equal(profile["instructions"], shipped?.instructions, `${presetId}/${member}: the instructions a lead reads are not the shipped preset's`);
    const spec = composeSpec(profile["instructions"] ?? "", task, placement);
    assert.equal(spec.split("\n\n")[0], shipped?.instructions, `${presetId}/${member}: the spec does not open with the member's standing instructions`);
    assert.ok(spec.indexOf(shipped?.instructions as string) < spec.indexOf(task), `${presetId}/${member}: the instructions land below the task`);
  }
});
