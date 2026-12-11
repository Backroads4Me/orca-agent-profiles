// The bind command the owner pastes to put a lead's bot on a team file.
//
// The owner binds a lead by registering a bot tool, and no screen has ever shown them the
// command to do it with (dev-docs/plan.md:135). `botToolCommand` in `src/worker/mcp-copy.ts`
// builds the server half of that command and refuses a path a shell could act on; this file
// holds the other half: the request the panel asks when it has a team file open, and the two
// lines it answers with.
//
// Five claims carry the file.
//
//   - The answer for a saved team file names the file on disk, the lead bot that file holds,
//     and the stable copy of the server this plugin installed. The lines are the whole
//     instruction: `orca-ide bot tools add '<server command>' --name agent-profiles
//     --bot '<bot>'` with `orca-ide bot tools rm agent-profiles --bot '<bot>'` beside it, for
//     the bot that already carries the tool. The bot is quoted because the owner pastes the line
//     into a shell, and a name is the one part of it the worker did not read off its own disk.
//   - The line is honest as pasted. It is run here in `sh` against the fake-CLI harness's
//     stand-in `orca-ide`, which records the argv it was handed, so what is certified is the
//     argument list the owner's own shell would pass - for a path holding a space and one
//     holding a single quote, the two the quoting has to survive. The real `orca-ide` never
//     runs: the stand-in directory is first on the child's `PATH` and nowhere else is it sought.
//   - The command describes the file as saved. Each ask is answered from the bytes on disk, so
//     a file whose lead bot was rewritten since the last answer is answered with the bot the
//     file holds now, and the file the person aimed at is the file the command binds.
//   - A refusal says why and hands over nothing. A path `botToolCommand` refuses comes back
//     with that refusal's own reason and no command, and so does a stable path that holds no
//     server this plugin installed, whether nothing stands there or a file somebody else wrote
//     stands there. A half-line is worse than none: a pasted command that names a file the
//     owner never chose starts their lead on the wrong team, and a command for a server nobody
//     installed registers a bot tool that dies the first time the lead is dispatched.
//   - Nothing here runs what it hands over. The fake CLI records every call its stand-ins
//     receive, and the plugin makes none: handing the line over is the whole job.
//
// Every world is a temp tree with its own fake home. The install, the team file and the shell
// all stay inside that tree, so no real `~/.claude`, `~/.agents` or `~/.orca` is read or
// written, and the worker is activated with injected deps rather than the production ones.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { fakeCli } from "../dev/fake-cli.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { stableServerPath, type PathRoots } from "../src/shared/paths.ts";
import { TEAM_STATUS_REQUEST, WORKER_REQUESTS, type TargetedRequest, type TeamAnswer } from "../src/shared/protocol.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { botToolCommand, botToolLines, ownershipHeader, readOwnership } from "../src/worker/mcp-copy.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
import { mockOrca } from "./worker-host.ts";
import { realReadFs, silentWriteFs, validTeamText } from "./team-fixtures.ts";

/** The request the panel asks for the bind command. */
const BIND_COMMAND_REQUEST = "agent-profiles.bindCommand";

/** The name the tool is registered under, which is the plugin's own id. */
const TOOL_NAME = "agent-profiles";

/**
 * The answer the worker owes the panel. It is spelled out here, rather than imported, so the
 * screen and the worker are held to one written contract.
 */
type BindCommandAnswer =
  | {
      state: "ready";
      /** The team file the command binds, as the disk holds it. */
      path: string;
      /** The lead bot the saved file names. */
      bot: string;
      /** The stable copy of the MCP server the command starts. */
      serverPath: string;
      /** The one line to paste: `orca-ide bot tools add '<server command>' --name ... --bot ...`. */
      addCommand: string;
      /** The line to paste first when the bot already carries the tool. */
      removeCommand: string;
    }
  | { state: "noTeamFile"; reason: string }
  | { state: "noServer"; serverPath: string; reason: string }
  | { state: "refused"; reason: string };

const LEAD_BOT = "team-delivery";

function teamText(bot: string = LEAD_BOT): string {
  return validTeamText({ lead: { name: "Coordinator", bot, agent: "pi" } });
}

/** POSIX single-quoting: one pair, with any quote inside it leaving the pair and returning. */
function quoted(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** The arguments the owner's shell must hand `orca-ide` for the add line. */
function addArguments(serverPath: string, teamPath: string, bot: string): string[] {
  return ["bot", "tools", "add", botToolCommand(serverPath, teamPath), "--name", TOOL_NAME, "--bot", bot];
}

/** The arguments the owner's shell must hand `orca-ide` for the remove line. */
function removeArguments(bot: string): string[] {
  return ["bot", "tools", "rm", TOOL_NAME, "--bot", bot];
}

type World = {
  tree: TempTree;
  roots: PathRoots;
  stablePath: string;
  /** The file the plugin's own search reaches: the tree's own `team.team.json`. */
  teamPath: string;
  /** A second file, deeper in the tree, that only an aim can reach. */
  aimedPath: string;
  ask<Answer>(name: string, input?: unknown): Promise<Answer>;
  hostCalls(): { method: string; params: unknown }[];
  /** Finish the check activation started, so the stable copy is the one the worker installed. */
  settle(): Promise<void>;
  remove(): void;
};

/**
 * A worker answering requests through the handlers it registered, which is the only path a
 * screen takes, in a temp tree that is its own fake home.
 *
 * `folder` is the name the temp tree itself is made under, so a case that needs a path a shell
 * has to survive is spelled here rather than smuggled in later. `orcaFolder` moves the Orca
 * root, which is where the stable copy - the server half of the command - is written.
 * `installs: false` hands the worker a writer that records what it was asked for and touches no
 * disk, which is how a stable path holding nothing is built.
 */
async function openWorld(
  options: {
    folder?: string;
    orcaFolder?: string;
    /** The text of the file the search reaches; `null` leaves the tree holding no team file. */
    teamText?: string | null;
    /** The text of the deeper file an aim can reach, absent when the case needs none. */
    aimedText?: string;
    /** Put a file of somebody else's at the stable path before the worker starts. */
    foreignServer?: string;
    installs?: boolean;
    env?: Record<string, string>;
  } = {},
): Promise<World> {
  const tree = tempTree(options.folder === undefined ? "agent-profiles-bind-" : `${options.folder}-`);
  const roots: PathRoots = { home: tree.dir, orcaRoot: join(tree.dir, options.orcaFolder ?? ".orca") };
  const teamPath = join(tree.dir, "team.team.json");
  if (options.teamText !== null) tree.write("team.team.json", options.teamText ?? teamText());
  const aimedPath = join(tree.dir, "elsewhere", "aimed.team.json");
  if (options.aimedText !== undefined) tree.write("elsewhere/aimed.team.json", options.aimedText);
  const stablePath = stableServerPath(roots);
  if (options.foreignServer !== undefined) tree.write(relative(tree.dir, stablePath), options.foreignServer);

  const orca = mockOrca();
  const deps: WorkerDeps = {
    // An env of the test's own: the plugin-check guard reads this object, and the test process
    // runs under `APS_TESTING`, so what is guarded is what each case asks for, never luck.
    env: { HOME: tree.dir, ...options.env },
    cwd: tree.dir,
    selfDir: join(tree.dir, "plugin-self"),
    roots,
    readFs: realReadFs,
    writeFs: options.installs === false ? silentWriteFs() : nodeWriteFs,
    serverBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the stable server\");\n"),
    skillBytes: (name) =>
      new TextEncoder().encode(`---\nname: ${name}\ndescription: The guidance a session reads.\n---\n\nthe skill text\n`),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testhost", userName: "tester", unavailable: [] }),
  };
  const handle = activateWorker(orca.api, deps);

  return {
    tree,
    roots,
    stablePath,
    teamPath,
    aimedPath,
    hostCalls: () => orca.calls,
    async settle(): Promise<void> {
      await handle.refresh();
    },
    async ask<Answer>(name: string, input?: unknown): Promise<Answer> {
      const handler = orca.requests.get(name);
      if (handler === undefined) throw new Error(`the worker registered no handler for ${name}`);
      return (await handler(input)) as Answer;
    },
    remove(): void {
      tree.remove();
    },
  };
}

/** Run a line the way the owner pastes it, and return the argv the stand-in `orca-ide` was handed. */
function paste(
  line: string,
  options: { cwd: string; expects: string[] },
): { args: string[]; status: number | null; stderr: string } {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(options.expects)]: { stdout: "" } } });
  try {
    const run = spawnSync("sh", ["-c", line], { cwd: options.cwd, env: cli.env, encoding: "utf8" });
    const calls = cli.calls();
    assert.equal(calls.length, 1, `the pasted line ran \`orca-ide\` exactly once; the stand-in recorded ${String(calls.length)}`);
    const call = calls[0];
    assert.ok(call !== undefined, "and the recording stand-in is the one that answered it");
    assert.equal(call.command, "orca-ide", "the line asked for the Orca CLI, not another program");
    assert.equal(run.status, 0, `the stand-in answered the arguments it was promised; stderr was ${run.stderr}`);
    return { args: call.args, status: run.status, stderr: run.stderr };
  } finally {
    cli.dispose();
  }
}

/** The reason `botToolCommand` itself gives for refusing a pair of paths. */
function refusalFor(serverPath: string, teamPath: string): string {
  try {
    botToolCommand(serverPath, teamPath);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  assert.fail(`botToolCommand accepted a path it owes a refusal for: ${teamPath}`);
}

/** A ready answer, narrowed so the fields only a ready answer carries are readable. */
function ready(answer: BindCommandAnswer, what: string): Extract<BindCommandAnswer, { state: "ready" }> {
  assert.equal(answer.state, "ready", `${what}; the worker answered ${JSON.stringify(answer)}`);
  if (answer.state !== "ready") throw new Error("unreachable");
  return answer;
}

/** No command at all: not a line, not half a line, not a line about to be built. */
function assertNoCommand(answer: BindCommandAnswer, what: string): void {
  assert.ok(!("addCommand" in answer), `${what}, and the answer carries no add line: ${JSON.stringify(answer)}`);
  assert.ok(!("removeCommand" in answer), `${what}, and the answer carries no remove line: ${JSON.stringify(answer)}`);
}

/** The state the worker's own reading of the file is in, which the bind answer has to agree with. */
async function fileState(world: World, input?: unknown): Promise<TeamAnswer["state"]> {
  return (await world.ask<TeamAnswer>(TEAM_STATUS_REQUEST, input)).state;
}

test("the worker answers the bind request the protocol names", async () => {
  assert.ok(
    (WORKER_REQUESTS as readonly string[]).includes(BIND_COMMAND_REQUEST),
    `${BIND_COMMAND_REQUEST} is one of the requests the worker answers; WORKER_REQUESTS is ${WORKER_REQUESTS.join(", ")}`,
  );
  const world = await openWorld();
  try {
    await world.settle();
    await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
  } finally {
    world.remove();
  }
});

test("a saved team file is answered with the one line that adds the tool for the bot the file names", async () => {
  const world = await openWorld();
  try {
    await world.settle();
    assert.equal(await fileState(world), "team", "the fixture is a saved team file the worker reads");
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    const readyAnswer = ready(answer, "the owner is handed a command");
    assert.equal(readyAnswer.path, world.teamPath, "the command binds the team file that is open");
    assert.equal(readyAnswer.bot, LEAD_BOT, "the command names the lead bot the saved file holds");
    assert.equal(readyAnswer.serverPath, world.stablePath, "the command starts the stable copy of the server");
    assert.equal(
      readyAnswer.addCommand,
      `orca-ide bot tools add ${quoted(botToolCommand(world.stablePath, world.teamPath))} --name ${TOOL_NAME} --bot ${quoted(LEAD_BOT)}`,
      "the whole line, spelled as the owner pastes it",
    );
    assert.equal(
      readyAnswer.removeCommand,
      `orca-ide bot tools rm ${TOOL_NAME} --bot ${quoted(LEAD_BOT)}`,
      "and the line that takes an existing tool off the bot first",
    );
    assert.ok(
      readOwnership(readFileSync(world.stablePath)) !== undefined,
      "the copy the line points at is one this plugin installed, which is what makes the line worth pasting",
    );
  } finally {
    world.remove();
  }
});

test("the line the contract states is one a shell splits into the arguments it states", async () => {
  // What the contract asks the worker to hand over, composed here rather than read from the
  // product: this row certifies the contract itself, so a worker that answers it exactly cannot
  // be failed by an expectation the test got wrong. The folder holds a space and a single
  // quote, the two characters the quoting around the server command has to survive.
  const world = await openWorld({ folder: "it's a team" });
  try {
    assert.ok(
      world.teamPath.includes(" ") && world.teamPath.includes("'"),
      `the fixture really is such a path: ${world.teamPath}`,
    );
    const expected = addArguments(world.stablePath, world.teamPath, LEAD_BOT);
    const line = `orca-ide bot tools add ${quoted(botToolCommand(world.stablePath, world.teamPath))} --name ${TOOL_NAME} --bot ${quoted(LEAD_BOT)}`;
    const pasted = paste(line, { cwd: world.tree.dir, expects: expected });
    assert.deepEqual(pasted.args, expected, `the line the contract states was ${line}`);
  } finally {
    world.remove();
  }
});

test("the add line pasted into a shell hands orca-ide exactly the arguments it names", async () => {
  // The folder name carries a space and a single quote, the two characters the quoting around
  // the server command has to survive: a space a bare split would break on, and a quote that
  // closes its own pair and lets the rest of the path reach `orca-ide` as further arguments.
  const world = await openWorld({ folder: "it's a team" });
  try {
    await world.settle();
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    const readyAnswer = ready(answer, "a path with a space and a single quote is still bindable");
    assert.ok(
      readyAnswer.path.includes(" ") && readyAnswer.path.includes("'"),
      `the fixture really is such a path: ${readyAnswer.path}`,
    );
    const expected = addArguments(world.stablePath, world.teamPath, LEAD_BOT);
    const pasted = paste(readyAnswer.addCommand, { cwd: world.tree.dir, expects: expected });
    assert.deepEqual(
      pasted.args,
      expected,
      `the arguments the owner's shell hands orca-ide, one per argument; the line was ${readyAnswer.addCommand}`,
    );
  } finally {
    world.remove();
  }
});

test("the remove line pasted into a shell hands orca-ide exactly the arguments it names", async () => {
  const world = await openWorld({ folder: "it's a team" });
  try {
    await world.settle();
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    const readyAnswer = ready(answer, "a bot that already carries the tool can still be cleared");
    const expected = removeArguments(LEAD_BOT);
    const pasted = paste(readyAnswer.removeCommand, { cwd: world.tree.dir, expects: expected });
    assert.deepEqual(
      pasted.args,
      expected,
      `the bot's tool is taken off by name and bot alone; the line was ${readyAnswer.removeCommand}`,
    );
  } finally {
    world.remove();
  }
});

test("the command binds the file the screen is aimed at, not the one the search would reach", async () => {
  const world = await openWorld({ aimedText: teamText("aimed-bot") });
  try {
    await world.settle();
    const input: TargetedRequest = { target: { path: world.aimedPath } };
    assert.equal(await fileState(world, input), "team", "the aimed file is the one the worker reads");
    assert.equal(await fileState(world), "team", "and so is the one the search reaches without an aim");
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, input);
    const readyAnswer = ready(answer, "an aimed file is a file the owner can bind");
    assert.equal(readyAnswer.path, world.aimedPath, "the command names the aimed file, not the searched one");
    assert.equal(readyAnswer.bot, "aimed-bot", "and the lead bot that file holds, not the searched one's");
    const expected = addArguments(world.stablePath, world.aimedPath, "aimed-bot");
    const pasted = paste(readyAnswer.addCommand, { cwd: world.tree.dir, expects: expected });
    assert.deepEqual(pasted.args, expected, "as the shell would pass them");
  } finally {
    world.remove();
  }
});

test("each ask answers from the file as it stands, so a save changes the command", async () => {
  const world = await openWorld();
  try {
    await world.settle();
    const before = ready(await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined), "the first ask hands over a command");
    assert.equal(before.bot, LEAD_BOT);

    // A save is what changes the command: the bytes on disk now name another bot, and the
    // screen that re-reads after the save has to hand over the line for that bot.
    writeFileSync(world.teamPath, teamText("rewritten-bot"), "utf8");
    const after = ready(await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined), "the next ask reads the file again");
    assert.equal(after.bot, "rewritten-bot", "the saved file's own bot is the one the command names");
    assert.notEqual(after.addCommand, before.addCommand, "and the line the owner pastes is the new one");
    const expected = addArguments(world.stablePath, world.teamPath, "rewritten-bot");
    const pasted = paste(after.addCommand, { cwd: world.tree.dir, expects: expected });
    assert.deepEqual(pasted.args, expected, "as the shell would pass them");
  } finally {
    world.remove();
  }
});

test("a team file path the command builder refuses is answered with its reason and no command", async () => {
  const world = await openWorld({ teamText: null });
  try {
    await world.settle();
    const dirty = world.tree.write("cost$work/team.team.json", teamText());
    const input: TargetedRequest = { target: { path: dirty } };
    assert.equal(await fileState(world, input), "team", "the refused path is a real team file the worker reads");
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, input);
    assert.equal(answer.state, "refused", `a path a shell would act on is refused, not escaped: ${JSON.stringify(answer)}`);
    assertNoCommand(answer, "no line is handed over for a path the builder refused");
    if (answer.state !== "refused") return;
    assert.ok(answer.reason.trim() !== "", "and the refusal says why in a sentence of its own");
    assert.ok(
      answer.reason.includes(refusalFor(world.stablePath, dirty)),
      `the reason carries the builder's own words; it says ${answer.reason}`,
    );
    assert.ok(answer.reason.includes(dirty), "and it names the path the owner has to change");
  } finally {
    world.remove();
  }
});

test("a stable copy path the command builder refuses is answered with its reason and no command", async () => {
  // The server half of the pair is refused by the same rule, so the answer has to come from
  // the whole pair rather than a line built from the half that survived.
  const world = await openWorld({ folder: "server-refused", orcaFolder: "scripts$root" });
  try {
    await world.settle();
    assert.equal(await fileState(world), "team", "the file itself is one the worker reads");
    assert.ok(existsSync(world.stablePath), "the server is installed under the name the builder refuses");
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    assert.equal(answer.state, "refused", `a server path a shell would act on is refused too: ${JSON.stringify(answer)}`);
    assertNoCommand(answer, "no line is handed over for a server path the builder refused");
    if (answer.state !== "refused") return;
    assert.ok(answer.reason.includes(world.stablePath), `and it names the path it refused: ${answer.reason}`);
  } finally {
    world.remove();
  }
});

test("a stable path holding nothing is answered that no server is installed, with no command", async () => {
  const world = await openWorld({ installs: false });
  try {
    await world.settle();
    assert.equal(await fileState(world), "team", "the file is there; only the server is missing");
    assert.equal(existsSync(world.stablePath), false, "the fixture really is a stable path holding nothing");
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    assert.equal(answer.state, "noServer", `nobody installed a server there: ${JSON.stringify(answer)}`);
    assertNoCommand(answer, "no command is handed over for a server that is not there");
    if (answer.state !== "noServer") return;
    assert.equal(answer.serverPath, world.stablePath, "the answer names the path it looked at");
    assert.ok(answer.reason.trim() !== "", "and says so in a sentence of its own");
  } finally {
    world.remove();
  }
});

test("a foreign file at the stable path is not a server this plugin installed", async () => {
  const foreign = "#!/usr/bin/env node\nconsole.log(\"somebody else's server\");\n";
  const world = await openWorld({ foreignServer: foreign });
  try {
    await world.settle();
    assert.equal(await fileState(world), "team", "the file is there; only the server is somebody else's");
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    assert.equal(answer.state, "noServer", `a file without this plugin's header is not its own: ${JSON.stringify(answer)}`);
    assertNoCommand(answer, "no command is handed over for a server the plugin did not install");
    if (answer.state !== "noServer") return;
    assert.equal(answer.serverPath, world.stablePath, "the answer names the path it looked at");
    assert.equal(readFileSync(world.stablePath, "utf8"), foreign, "and the owner's own file is left where it stood");
  } finally {
    world.remove();
  }
});

test("a server at the stable path that names another plugin in its header is not this plugin's", async () => {
  // The install decides whose file the stable path holds by the plugin id inside the ownership
  // header, not by the header's mere presence, and the bind answer owes the owner the same
  // decision: a line pasted for this file registers it as this plugin's tool. This fixture is
  // the file only the install's half of that decision refuses, and `settle` proves the install
  // refused it by leaving the bytes exactly as they stood.
  const claimed = `${ownershipHeader({ plugin: "some-other-plugin", pluginName: "Some Other Plugin", version: "9.9.9" })}console.log("not this plugin's server");\n`;
  const world = await openWorld({ foreignServer: claimed });
  try {
    await world.settle();
    assert.equal(await fileState(world), "team", "the team file is there; only the server belongs to somebody else");
    assert.notEqual(readOwnership(claimed), undefined, "the fixture carries a header that reads, so this is about whose file it is, not whether it has a header");

    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    assert.equal(answer.state, "noServer", `another plugin's server is not this plugin's to hand over: ${JSON.stringify(answer)}`);
    assertNoCommand(answer, "no command is handed over for a server this plugin's install would refuse");
    if (answer.state !== "noServer") return;
    assert.equal(answer.serverPath, world.stablePath, "the answer names the path it looked at");
    assert.ok(answer.reason.includes("some-other-plugin"), `the reason says whose file stands at the path; it says ${answer.reason}`);
    assert.equal(readFileSync(world.stablePath, "utf8"), claimed, "and the other plugin's file is left where it stood");
  } finally {
    world.remove();
  }
});

/**
 * Bot names a shell would act on if the line carried one bare. None is a name the schema admits
 * (`LEAD_BOT_PATTERN` in `src/shared/schema.ts` confines `lead.bot` to a plain lowercase id), and none
 * reaches the screen today; the quoting is certified against them because the line is pasted
 * into a shell, and a quoting that leans on a rule kept in another module breaks the day that
 * rule widens. `marker` is the file the payload would leave in the working folder.
 */
const HOSTILE_BOTS: readonly { bot: string; marker?: string }[] = [
  { bot: "team-delivery" },
  { bot: "team lead" },
  { bot: "it's-bot" },
  { bot: "$HOME" },
  { bot: "-bot" },
  { bot: "t;touch PWNED_BSEMI", marker: "PWNED_BSEMI" },
  { bot: "t&touch PWNED_BAMP", marker: "PWNED_BAMP" },
  { bot: "t\ntouch PWNED_BNL", marker: "PWNED_BNL" },
  { bot: "t`touch PWNED_BBT`", marker: "PWNED_BBT" },
  { bot: "t$(touch PWNED_BPAR)u", marker: "PWNED_BPAR" },
];

test("the bot the line names arrives as one argument and runs nothing, whatever the name holds", async () => {
  // Composed from `botToolLines` directly rather than through the worker, because the schema
  // stops a hostile name before the worker ever reads it: what this row holds is the composition,
  // which is the part that meets the shell.
  const world = await openWorld();
  try {
    await world.settle();
    for (const { bot, marker } of HOSTILE_BOTS) {
      const lines = botToolLines({ serverPath: world.stablePath, teamFile: world.teamPath, toolName: TOOL_NAME, bot });
      const add = addArguments(world.stablePath, world.teamPath, bot);
      const remove = removeArguments(bot);
      assert.deepEqual(
        paste(lines.addCommand, { cwd: world.tree.dir, expects: add }).args,
        add,
        `the add line hands the bot over as one argument; the line was ${JSON.stringify(lines.addCommand)}`,
      );
      assert.deepEqual(
        paste(lines.removeCommand, { cwd: world.tree.dir, expects: remove }).args,
        remove,
        `and the remove line does the same; the line was ${JSON.stringify(lines.removeCommand)}`,
      );
      assert.ok(
        marker === undefined || !existsSync(join(world.tree.dir, marker)),
        `a payload the bot name carried ran: ${marker}`,
      );
    }
    assert.deepEqual(
      readdirSync(world.tree.dir).filter((name) => name.startsWith("PWNED")),
      [],
      "no marker file from any bot name stands in the working folder",
    );
  } finally {
    world.remove();
  }
});

test("no team file on screen is answered with no command", async () => {
  const world = await openWorld({ teamText: null });
  try {
    await world.settle();
    assert.equal(await fileState(world), "none", "the fixture really is a search that found no team file");
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    assert.equal(answer.state, "noTeamFile", `with no file open there is nothing to bind: ${JSON.stringify(answer)}`);
    assertNoCommand(answer, "no command is handed over when no team file is open");
  } finally {
    world.remove();
  }
});

test("handing the command over runs nothing: the plugin never calls orca-ide itself", async () => {
  const cli = fakeCli();
  const world = await openWorld();
  try {
    await world.settle();
    const answer = await world.ask<BindCommandAnswer>(BIND_COMMAND_REQUEST, undefined);
    ready(answer, "the command is handed over");
    assert.deepEqual(cli.calls(), [], "no stand-in executable was called, so the plugin ran no `orca-ide` of its own");
    const running = world
      .hostCalls()
      .map((call) => call.method)
      .filter((method) => /exec|spawn|shell|run|terminal|command/i.test(method));
    assert.deepEqual(running, [], "and the worker reached no host method that runs a program");
  } finally {
    cli.dispose();
    world.remove();
  }
});
