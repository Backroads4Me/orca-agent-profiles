// S5's done check: the lead's own command reaches the team file the owner bound.
//
// The owner binds a lead by registering a per-bot tool, and the registered string is what
// `botToolCommand` returns: `node "<stable copy>" --team "<team file>"`. Orca splits that
// string into arguments itself, and the split it makes is not documented (amendment 45), so
// the only honest test of the binding runs the string as written. Nothing here reads
// `botToolCommand`'s parts back out of a fixture: it installs the server with the product's
// own installer, asks the product for the command, splits what it was given the way a shell
// splits one, and launches exactly the result.
//
// Four claims carry the file.
// Five claims carry the file.
//   - The copy the installer leaves in a fake home really runs. The ownership header sits
//     after the shebang rather than in front of it, so a header placed at byte 0 would make
//     every lead's command die before it answered anything.
//   - The team it answers with is the one `--team` named. The path holds a space, because
//     that is the case an unquoted command loses: the host would hand the server `--team`
//     and a truncated path, and the lead would read some other team without being told.
//   - A named file that is not there is refused. It is the same shape of mistake as a path
//     cut at a space: the server could quietly answer with the `team.json` beside itself or
//     with a `*.team.json` in the folder it was launched from, and the lead would dispatch
//     from a team nobody chose.
//   - A path holding a character a shell acts on is refused before it becomes part of the
//     command. A double quote closes the quoting around its own path and the rest of the
//     path arrives as further arguments, a dollar sign or a backtick opens an expansion the
//     shell carries out inside the pair, and a backslash is the escape character a split
//     honours, so any of them can put the lead on a file the owner never named. Because the
//     split is undocumented, there is no escaping to trust in place of the refusal.
//   - A path that is not absolute is refused. The server resolves a relative name against
//     the working folder of the session that launches it, and the session a registered
//     command runs in is the lead's, so a relative name binds the lead to whatever file the
//     lead's folder holds under that name rather than the file the owner pointed at.
//
// The home, the working folder and the team file each sit in their own temp tree, so a
// folder that could be mistaken for the bound one is a folder this test can see. Nothing
// reaches a real home, a bot folder or the Orca install, and no real `orca-ide` runs.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { tempTree, type TempTree } from "../dev/fixtures.ts";
import type { PathRoots } from "../src/shared/paths.ts";
import { botToolCommand, installStableCopy, stableCopyPath, type Ownership } from "../src/worker/mcp-copy.ts";
import { validTeamText } from "./team-fixtures.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const BUILT_SERVER = join(repoRoot, "dist", "mcp-server.mjs");

/** The plugin's own identity, read from the manifest rather than repeated here. */
const manifest = JSON.parse(readFileSync(join(repoRoot, "orca-plugin.json"), "utf8")) as {
  id: string;
  name: string;
  version: string;
};
const OWNERSHIP: Ownership = { plugin: manifest.id, pluginName: manifest.name, version: manifest.version };

/** How long one conversation may take before the child is killed and the test fails. */
const TIMEOUT_MS = 10_000;

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test-client", version: "1" } },
};

function call(id: number, name: string): unknown {
  return { jsonrpc: "2.0", id, method: "tools/call", params: { name } };
}

type Answer = {
  id?: number;
  result?: { content?: { text?: string }[]; isError?: boolean; serverInfo?: { name?: string } };
};

/** The three folders a lead's launch touches, none of them the real home. */
type World = { home: TempTree; cwd: TempTree; teams: TempTree; remove(): void };

function world(): World {
  const home = tempTree("agent-profiles-lead-home-");
  const cwd = tempTree("agent-profiles-lead-cwd-");
  const teams = tempTree("agent-profiles-lead-teams-");
  assert.ok(!existsSync(join(cwd.dir, "dist")), "the working folder holds no build for the server to fall back on");
  return {
    home,
    cwd,
    teams,
    remove() {
      home.remove();
      cwd.remove();
      teams.remove();
    },
  };
}

/** The stable copy, installed into the fake home by the code that installs it for real. */
function installStableCopyInto(home: TempTree): string {
  const roots: PathRoots = { home: home.dir, orcaRoot: join(home.dir, ".orca") };
  const path = stableCopyPath(roots);
  const outcome = installStableCopy({ server: readFileSync(BUILT_SERVER), ownership: OWNERSHIP, path });
  assert.equal(outcome.status, "installed", `the stable copy did not install: ${outcome.reason ?? outcome.status}`);
  assert.ok(path.startsWith(`${home.dir}${"/"}`), `the copy must live in the fake home, not ${path}`);
  assert.ok(existsSync(path), "the owner's command points at a file that is there");
  return path;
}

/**
 * Split a registered command the way a shell does: runs of spaces separate arguments, and
 * double quotes hold a run together. This is the split Orca makes of the string
 * `botToolCommand` returns, so the arguments the server receives are the ones it produces.
 */
function splitCommand(command: string): string[] {
  const args: string[] = [];
  let current = "";
  let quoted = false;
  let begun = false;
  for (const character of command) {
    if (character === '"') {
      quoted = !quoted;
      begun = true;
      continue;
    }
    if (!quoted && (character === " " || character === "\t")) {
      if (begun) args.push(current);
      current = "";
      begun = false;
      continue;
    }
    current += character;
    begun = true;
  }
  if (begun) args.push(current);
  return args;
}

/**
 * Launch a command as written and return every answer, in order. The child gets a thin
 * environment on purpose: only `HOME` and `PATH`, so a stray `AGENT_PROFILES_TEAM` in the
 * test runner's own environment cannot name a team the test never bound.
 */
async function askCommand(
  command: string,
  world_: World,
  requests: unknown[],
): Promise<{ answers: Answer[]; code: number | null; stderr: string }> {
  const argv = splitCommand(command);
  const expects = requests.filter((request) => (request as { id?: unknown }).id !== undefined).length;
  const child = spawn(argv[0] ?? "", argv.slice(1), {
    cwd: world_.cwd.dir,
    env: { HOME: world_.home.dir, PATH: process.env["PATH"] },
    stdio: ["pipe", "pipe", "pipe"],
  });

  try {
    return await new Promise<{ answers: Answer[]; code: number | null; stderr: string }>((resolve, reject) => {
      const answers: Answer[] = [];
      let stderr = "";
      let buffer = "";
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        child.kill();
        reject(new Error(`no exit after ${String(TIMEOUT_MS)} ms with ${String(answers.length)} answers: ${stderr}`));
      }, TIMEOUT_MS);
      const finish = (value: { answers: Answer[]; code: number | null; stderr: string }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (line === "") continue;
          try {
            answers.push(JSON.parse(line) as Answer);
          } catch {
            settled = true;
            clearTimeout(timer);
            child.kill();
            reject(new Error(`the server wrote a line that is not JSON: ${line}`));
            return;
          }
        }
        // Closing stdin is how a client ends the session.
        if (answers.length >= expects) child.stdin.end();
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      // A child that exits before reading its input makes the write fail with EPIPE; the
      // exit code and the missing answers already report that.
      child.stdin.on("error", () => undefined);
      child.on("error", (error) => {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`the command could not start: ${String(error)}`));
      });
      child.on("close", (code) => finish({ answers, code, stderr }));

      for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
    });
  } finally {
    child.kill();
  }
}

function toolAnswer(answer: Answer): { text: string; isError: boolean } {
  assert.ok(
    answer.result?.content !== undefined && answer.result.content.length > 0,
    `a tool answer carries content: ${JSON.stringify(answer)}`,
  );
  return { text: answer.result.content[0]?.text ?? "", isError: answer.result.isError === true };
}

function toolValue(answer: Answer): Record<string, unknown> {
  const { text, isError } = toolAnswer(answer);
  assert.equal(isError, false, `the tool refused: ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

/** The team the owner bound to this lead: its own name, and members no other file carries. */
function boundTeamText(): string {
  return validTeamText({
    team: { name: "Bound team", description: "The team the lead's registered command names." },
    members: [
      {
        name: "Bindings Engineer",
        whenToUse: "Wires the lead's command to the team file and checks that it answers.",
        notFor: "Reviewing a change its own author has just pushed.",
        agent: "pi",
        model: "local-model",
        effort: "medium",
        instructions: "Run the tests before pushing the branch.",
        writes: true,
        folders: ["src/"],
      },
      {
        name: "Bindings Reviewer",
        whenToUse: "Reads the whole diff line by line and reports what it finds.",
        notFor: "Writing the change it is reading.",
        agent: "antigravity",
        model: "hosted-model",
        effort: "high",
        writes: false,
      },
    ],
  });
}

/** A team that must never answer: planted somewhere the server could reach without `--team`. */
function nearbyTeamText(label: string): string {
  return validTeamText({
    team: { name: label },
    members: [
      {
        name: `Impostor ${label}`,
        whenToUse: "Answers for a team nobody named.",
        notFor: "Being read when another file was named.",
        agent: "pi",
        writes: false,
      },
    ],
  });
}

test("the installed stable copy answers list_profiles with the team the lead's command names", async () => {
  const each = world();
  try {
    const serverPath = installStableCopyInto(each.home);

    // The path holds spaces in both its folder and its file name, which is the case an
    // unquoted registered command loses.
    const teamPath = each.teams.write(join("bound teams", "the lead.team.json"), boundTeamText());
    assert.ok(teamPath.includes(" "), "the bound team's path must hold a space for this to test the quoting");

    // A `team.json` beside the server is the next step the resolution order would take, so
    // planting one here means only `--team` can explain the answer.
    each.home.write(join("scripts", "agent-profiles", "team.json"), nearbyTeamText("Beside server"));

    const command = botToolCommand(serverPath, teamPath);
    const argv = splitCommand(command);
    assert.deepEqual(
      argv,
      ["node", serverPath, "--team", teamPath],
      `the registered command must reach the server as four arguments, got ${JSON.stringify(argv)}`,
    );

    const { answers, code, stderr } = await askCommand(command, each, [INIT, call(2, "list_profiles")]);
    assert.equal(code, 0, `the server exited ${String(code)}; stderr: ${stderr}`);
    assert.equal(answers.length, 2, `two questions, two answers: ${JSON.stringify(answers)}`);
    assert.equal(
      answers[0]?.result?.serverInfo?.name,
      "agent-profiles",
      "the installed copy is the plugin's own server, started from the header-carrying file",
    );

    const listing = toolValue(answers[1] ?? {}) as { team: string; lead: { name: string }; members: { name: string }[] };
    assert.equal(listing.team, "Bound team", "the answer names the bound team");
    assert.deepEqual(listing.members.map((member) => member.name), ["Bindings Engineer", "Bindings Reviewer"]);
    const said = JSON.stringify(listing);
    assert.ok(!said.includes("Impostor"), `the answer came from a nearby team file instead: ${said}`);
  } finally {
    each.remove();
  }
});

test("a named team file that is missing is refused, with no nearby team file answering for it", async () => {
  const each = world();
  try {
    const serverPath = installStableCopyInto(each.home);

    // The file the command names was never written, and both places the server could fall
    // back to hold a team of their own.
    const missing = join(each.teams.dir, "bound teams", "the lead.team.json");
    assert.ok(!existsSync(missing), "the named team file must be absent for this case to mean anything");
    each.home.write(join("scripts", "agent-profiles", "team.json"), nearbyTeamText("Beside server"));
    each.cwd.write("work.team.json", nearbyTeamText("Working folder"));

    const command = botToolCommand(serverPath, missing);
    const { answers, code, stderr } = await askCommand(command, each, [INIT, call(2, "list_profiles")]);
    assert.equal(code, 0, `the server exited ${String(code)}; stderr: ${stderr}`);
    assert.equal(answers.length, 2, `two questions, two answers: ${JSON.stringify(answers)}`);

    const { text, isError } = toolAnswer(answers[1] ?? {});
    assert.equal(isError, true, `a missing team file must be a refusal, not a listing: ${text}`);
    assert.ok(text.includes(missing), `the refusal must name the path the owner bound: ${text}`);
    assert.ok(!text.includes("Beside server"), `it fell back to the copy beside the server: ${text}`);
    assert.ok(!text.includes("Working folder"), `it fell back to a team file in the working folder: ${text}`);
    assert.ok(!text.includes("Impostor"), `it listed a team nobody named: ${text}`);
  } finally {
    each.remove();
  }
});

test("a path holding a double quote is refused instead of registered as another file's name", () => {
  // A double quote inside a path closes the quoting `botToolCommand` puts around it, and the
  // rest of the path reaches the server as further arguments: the lead would run against a
  // file the owner never named. Orca's split of the registered string is not documented
  // (amendment 45), so there is no escaping to trust in place of the refusal.
  const plainServer = "/srv/some one/.orca/scripts/agent-profiles/mcp-server.mjs";
  const quotedTeam = '/srv/some one/the "lead".team.json';
  assert.throws(
    () => botToolCommand(plainServer, quotedTeam),
    (error: unknown) => error instanceof Error && error.message.includes(quotedTeam) && /double quote/i.test(error.message),
    `a team path holding a double quote is refused, and the refusal names that path: ${quotedTeam}`,
  );

  const quotedServer = '/srv/some one/the "server".mjs';
  assert.throws(
    () => botToolCommand(quotedServer, "/srv/some one/team.team.json"),
    (error: unknown) => error instanceof Error && error.message.includes(quotedServer) && /double quote/i.test(error.message),
    `a server path holding a double quote is refused the same way: ${quotedServer}`,
  );
});

test("a path holding a character a shell expands is refused, with the path named", () => {
  // The quoting `botToolCommand` puts around each path carries a space and nothing else a
  // shell acts on. Inside the pair a dollar sign still opens an expansion and a backtick
  // still runs what it wraps, so either can hand the server a file other than the one the
  // owner named. Orca's split of the registered string is not documented (amendment 45), so
  // there is no escaping to trust in place of the refusal.
  const plainServer = "/srv/some one/.orca/scripts/agent-profiles/mcp-server.mjs";
  const plainTeam = "/srv/some one/the lead.team.json";
  const cases = [
    {
      dirty: "team",
      label: "team file path",
      path: "/srv/some one/the $(echo /tmp/other.team.json).team.json",
      name: /dollar sign/i,
    },
    {
      dirty: "server",
      label: "server path",
      path: "/srv/some one/$(echo mcp-server).mjs",
      name: /dollar sign/i,
    },
    {
      dirty: "team",
      label: "team file path",
      path: "/srv/some one/the `echo /tmp/other`.team.json",
      name: /backtick/i,
    },
    {
      dirty: "server",
      label: "server path",
      path: "/srv/some one/`echo mcp-server`.mjs",
      name: /backtick/i,
    },
  ] as const;
  for (const each of cases) {
    assert.throws(
      () => botToolCommand(each.dirty === "server" ? each.path : plainServer, each.dirty === "team" ? each.path : plainTeam),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(each.path) &&
        error.message.includes(each.label) &&
        each.name.test(error.message),
      `a ${each.label} holding ${each.path} must be refused, and the refusal must name that path and the character in it`,
    );
  }
});

test("a path holding a backslash is refused, with the path named", () => {
  // The quoting `botToolCommand` puts around each path carries a backslash through unchanged,
  // and a split that honours escapes reads it as the character that escapes whatever follows.
  // A trailing one escapes the closing quote, so the rest of the command joins the path the
  // server is handed. Orca's split of the registered string is not documented (amendment 45),
  // so there is no escaping to trust in place of the refusal.
  const plainServer = "/srv/some one/.orca/scripts/agent-profiles/mcp-server.mjs";
  const plainTeam = "/srv/some one/the lead.team.json";
  const cases = [
    {
      dirty: "team",
      label: "team file path",
      path: "/srv/some one/the lead\\.team.json",
    },
    {
      dirty: "team",
      label: "team file path",
      path: "/srv/some one/the lead.team.json\\",
    },
    {
      dirty: "server",
      label: "server path",
      path: "/srv/some one/mcp\\-server.mjs",
    },
    {
      dirty: "server",
      label: "server path",
      path: "/srv/some one/.orca/scripts/agent-profiles\\",
    },
  ] as const;
  for (const each of cases) {
    assert.throws(
      () => botToolCommand(each.dirty === "server" ? each.path : plainServer, each.dirty === "team" ? each.path : plainTeam),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(each.path) &&
        error.message.includes(each.label) &&
        /backslash/i.test(error.message),
      `a ${each.label} holding ${each.path} must be refused, and the refusal must name that path and the backslash in it`,
    );
  }
});

test("a path that is not absolute is refused, with the path named", () => {
  // A relative name reaches the server as it was written and the server resolves it against
  // the working folder it was launched in (`resolve(options.cwd, ...)` in
  // `src/shared/team-target.ts`). For a registered bot tool that folder is the lead's own, so
  // a relative team path points the lead at a file in the lead's folder instead of the file
  // the owner bound, and a relative server path leaves the launcher looking for the server
  // wherever the lead happens to be standing.
  const plainServer = "/srv/some one/.orca/scripts/agent-profiles/mcp-server.mjs";
  const plainTeam = "/srv/some one/the lead.team.json";
  const cases = [
    { dirty: "team", label: "team file path", path: "the lead.team.json" },
    { dirty: "team", label: "team file path", path: "./teams/the lead.team.json" },
    { dirty: "team", label: "team file path", path: "../shared/the lead.team.json" },
    { dirty: "server", label: "server path", path: ".orca/scripts/agent-profiles/mcp-server.mjs" },
    { dirty: "server", label: "server path", path: "./mcp-server.mjs" },
  ] as const;
  for (const each of cases) {
    assert.throws(
      () => botToolCommand(each.dirty === "server" ? each.path : plainServer, each.dirty === "team" ? each.path : plainTeam),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(each.path) &&
        error.message.includes(each.label) &&
        /absolute/i.test(error.message),
      `a ${each.label} given as the relative path ${each.path} must be refused, and the refusal must name that path and say the path is not absolute`,
    );
  }
});
