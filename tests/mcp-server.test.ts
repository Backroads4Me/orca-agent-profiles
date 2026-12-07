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
