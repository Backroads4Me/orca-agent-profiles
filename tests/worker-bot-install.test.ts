import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { fakeCli } from "../dev/fake-cli.ts";
import { tempTree } from "../dev/fixtures.ts";
import { teamFileName, stableServerPath, type PathRoots } from "../src/shared/paths.ts";
import {
  BOT_INSTALL_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  installBlockers,
  type BotInstallAnswer,
  type BotInstallInput,
  type SaveDocumentInput,
  type SetMemberResult,
} from "../src/shared/protocol.ts";
import { PRESETS, presetById } from "../src/shared/presets.ts";
import { validateTeam, type TeamFile } from "../src/shared/schema.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { botToolCommand } from "../src/worker/mcp-copy.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
import { fileHash } from "../src/worker/save-team.ts";
import { nodeReadFs } from "../src/shared/team-target.ts";
import { mockOrca } from "./worker-host.ts";
import { validTeamText } from "./team-fixtures.ts";

// The lead bot as Orca knows it: a name an owner typed, an id `orca-ide bot list`
// reports, and a folder whose spelling follows neither. `bot list` carries no folder
// field, so only the folder's own `bot.json` ties this id to `bots/my-lead/`.
const BOT_ID = "6f9d2a34-1c7b-4a1e-9b52-0d4c8e7a3f11";
const BOT_NAME = "My Lead";
const BOT_FOLDER = "my-lead";
const OTHER_ID = "b7c1e5d0-2a4f-4c6b-8d3e-9f0a1b2c3d4e";

/** One `orca-ide bot list --json` record: `.result.bots[]`, with no folder field. */
function listedBot(id: string, name: string) {
  return { id, name, agent: "pi", paused: false, linked: false, specialty: "", chats: [] };
}

/** The bytes of one bot folder's `bot.json`, which is what ties a folder to an id. */
function botJson(id: string, name: string): string {
  return JSON.stringify({ id, name, agent: "pi", paused: false, linked: false, specialty: "", chats: [] });
}

/**
 * How the `bots/` folders are laid out: one folder carrying the lead's id, no folder
 * carrying it, two folders claiming it, or one corrupt `bot.json` beside the match.
 */
type FolderLayout = "match" | "noId" | "duplicate" | "corruptOther" | "leftover";

type World = {
  teamPath: string;
  botsDir: string;
  botDir: string;
  soulPath: string;
  skillPath: string;
  loopSkillPath: string;
  editSkillPath: string;
  teamCopyPath: string;
  stablePath: string;
  /** The fake home the worker installs into: `<home>/.agents/skills` and `<home>/.claude/skills` sit under it. */
  home: string;
  ask(input: BotInstallInput): Promise<BotInstallAnswer>;
  askRaw(input: BotInstallInput): Promise<BotInstallAnswer>;
  /** The save a Confirm press sends first: the panel's one write path, asked of the same worker. */
  save(input: SaveDocumentInput): Promise<SetMemberResult>;
  calls(): ReturnType<ReturnType<typeof fakeCli>["calls"]>;
  dispose(): void;
};

async function world(options: {
  botExists?: boolean;
  folders?: FolderLayout;
  /** The id the file's lead carries; `null` leaves the key out, which is how a team made from
   *  the shipped preset arrives. */
  leadBotId?: string | null;
  toolExists?: boolean;
  toolDetail?: (serverPath: string, teamPath: string) => unknown;
  toolSequence?: (serverPath: string, teamPath: string) => Array<string | null>;
  /** How many `bot tools --bot` listings to queue when `toolExists` is set. One confirm or install
   *  plans with one listing, so a test that installs twice asks for more than the three planned. */
  toolListCalls?: number;
  /** Make the first `bot tools add` fail and the next one succeed, the shape of a registration
   *  the host refused once. The tool listing then answers "No tools" until the press that
   *  registers the tool, so every press plans a registration. */
  toolsAddFails?: boolean;
  pluginCheck?: boolean;
  instructions?: boolean;
  team?: TeamFile;
  dispatchSkill?: boolean;
  /** Leave `lead.dispatchSkill` out of the file altogether, which is how a team made from the
   *  shipped preset arrives; the install then reads `DISPATCH_SKILL_DEFAULT`. */
  dispatchSkillAbsent?: boolean;
} = {}): Promise<World> {
  const tree = tempTree("agent-profiles-bot-install-");
  const cli = fakeCli();
  const roots: PathRoots = { home: cli.home, orcaRoot: join(cli.home, ".orca") };
  const botsDir = join(roots.orcaRoot, "bots");
  const botDir = join(botsDir, BOT_FOLDER);
  mkdirSync(botsDir, { recursive: true });
  const layout: FolderLayout = options.folders ?? "match";
  const bots = [listedBot(BOT_ID, BOT_NAME)];
  if (options.botExists !== false && layout !== "noId") {
    mkdirSync(botDir, { recursive: true });
    writeFileSync(join(botDir, "bot.json"), botJson(BOT_ID, BOT_NAME));
  }
  if (layout === "noId") {
    // The lead is listed, and a second bot lives beside the folder it should have had,
    // so a search that matched folders loosely would still find nothing to install into.
    bots.push(listedBot(OTHER_ID, "Verifier"));
    const otherDir = join(botsDir, "verifier");
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, "bot.json"), botJson(OTHER_ID, "Verifier"));
  } else if (layout === "duplicate") {
    const twinDir = join(botsDir, "my-lead-copy");
    mkdirSync(twinDir, { recursive: true });
    writeFileSync(join(twinDir, "bot.json"), botJson(BOT_ID, BOT_NAME));
  } else if (layout === "corruptOther") {
    bots.push(listedBot(OTHER_ID, "Verifier"));
    const otherDir = join(botsDir, "verifier");
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(otherDir, "bot.json"), "{ not json");
  } else if (layout === "leftover") {
    // The folder a deleted bot leaves behind keeps its old `bot.json`: a different id, and the
    // name the live bot carries. Only the live bot's id opens a folder, so this one is neither
    // offered to a person nor chosen by the install.
    const staleDir = join(botsDir, "my-lead-old");
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, "bot.json"), botJson(OTHER_ID, BOT_NAME));
  }

  const parsed = options.team === undefined ? JSON.parse(validTeamText()) as TeamFile : structuredClone(options.team);
  if (options.leadBotId === null) delete parsed.lead.bot;
  else parsed.lead.bot = options.leadBotId ?? BOT_ID;
  if (options.instructions === false) delete parsed.lead.instructions;
  else if (options.team === undefined) parsed.lead.instructions = "Choose the right member and explain the handoff.";
  if (options.dispatchSkillAbsent === true) delete parsed.lead.dispatchSkill;
  else parsed.lead.dispatchSkill = options.dispatchSkill ?? true;
  const teamText = `${JSON.stringify(parsed, null, 2)}\n`;
  const teamPath = tree.write("team.team.json", teamText);
  const teamCopyPath = join(botDir, "teams", `${teamFileName(parsed.team.name)}`);
  const stablePath = stableServerPath(roots);
  const toolsAnswer = (own: unknown[]) => ({ stdout: JSON.stringify({ ok: true, result: { own } }) });
  const noToolsAnswer = toolsAnswer([]);
  const haveToolsAnswer = toolsAnswer([{ name: "agent-profiles", detail: options.toolDetail === undefined ? `node ${stablePath} --team ${teamCopyPath}` : options.toolDetail(stablePath, teamCopyPath) }]);
  // A refused registration leaves the tool off every listing until the press that registers it:
  // one read per confirm and per install plan, plus the read that confirms the second add.
  const toolAnswers = options.toolSequence !== undefined
    ? options.toolSequence(stablePath, teamCopyPath).map((detail) => detail === null ? noToolsAnswer : toolsAnswer([{ name: "agent-profiles", detail }]))
    : options.toolsAddFails
    ? [noToolsAnswer, noToolsAnswer, noToolsAnswer, noToolsAnswer, haveToolsAnswer]
    : options.toolExists
      ? Array.from({ length: options.toolListCalls ?? 3 }, () => haveToolsAnswer)
      : [noToolsAnswer, noToolsAnswer, haveToolsAnswer];
  cli.setAnswers("orca-ide", {
    [JSON.stringify(["agent", "installed", "--json"])]: {
      stdout: JSON.stringify({ ok: true, result: { agents: [] } }),
    },
    [JSON.stringify(["bot", "list", "--json"])]: {
      stdout: JSON.stringify({ ok: true, result: { bots: options.botExists === false ? [] : bots } }),
    },
    [JSON.stringify(["bot", "tools", "--bot", BOT_ID, "--json"])]: toolAnswers,
    [JSON.stringify(["bot", "tools", "add", botToolCommand(stablePath, teamCopyPath), "--name", "agent-profiles", "--bot", BOT_ID])]:
      options.toolsAddFails
        ? [{ stderr: "the bot refused the tool registration\n", exit: 1 }, { stdout: "" }]
        : { stdout: "" },
  });

  const deps: WorkerDeps = {
    env: {
      ...cli.env,
      ORCA_CLI_COMMAND: join(cli.dir, "orca-ide"),
      ...(options.pluginCheck ? { ORCA_PLUGIN_CHECK: "1" } : {}),
    },
    cwd: tree.dir,
    selfDir: join(tree.dir, "plugin-self"),
    roots,
    readFs: nodeReadFs,
    writeFs: nodeWriteFs,
    serverBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"stable server\");\n"),
    skillBytes: (name) => new TextEncoder().encode(`---\nname: ${name}\n---\n\nDispatch guidance.\n`),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"team cli\");\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: cli.home, hostName: "testhost", userName: "tester", unavailable: [] }),
  };
  const orca = mockOrca();
  const handle = activateWorker(orca.api, deps);
  await handle.refresh();

  async function askRaw(input: BotInstallInput): Promise<BotInstallAnswer> {
    const request = orca.requests.get(BOT_INSTALL_REQUEST);
    if (request === undefined) throw new Error("the worker did not register the bot install request");
    return (await request(input)) as BotInstallAnswer;
  }

  return {
    teamPath,
    botsDir,
    botDir,
    soulPath: join(botDir, "SOUL.md"),
    skillPath: join(botDir, "skills", "dispatch", "SKILL.md"),
    loopSkillPath: join(botDir, "skills", "agent-profiles-team-loop", "SKILL.md"),
    editSkillPath: join(botDir, "skills", "agent-profiles-team", "SKILL.md"),
    teamCopyPath,
    stablePath,
    home: cli.home,
    async ask(input) {
      return askRaw(input);
    },
    askRaw,
    async save(input) {
      const request = orca.requests.get(SAVE_DOCUMENT_REQUEST);
      if (request === undefined) throw new Error("the worker did not register the save request");
      return (await request(input)) as SetMemberResult;
    },
    calls: () => cli.calls(),
    dispose() {
      cli.dispose();
      tree.remove();
    },
  };
}

test("the owner confirms the bot files before SOUL, skill, team and tool installation", async () => {
  const subject = await world();
  try {
    writeFileSync(subject.soulPath, "Existing bot instructions.\n");
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    assert.equal(confirmed.registerTool, true);
    assert.equal(confirmed.botName, BOT_NAME, "the confirm names the bot the way its owner named it");
    assert.equal(confirmed.memberCount, 2, "and says how many members the team carries");
    // The list is the whole of what the press would do: the five files it writes, each marked by
    // whether other bytes already stand where they would land. SOUL.md does, so it is the one file
    // the owner is warned about; the rest are new.
    assert.deepEqual(
      confirmed.files,
      [
        { path: subject.soulPath, overwrite: true },
        { path: subject.skillPath, overwrite: false },
        { path: subject.loopSkillPath, overwrite: false },
        { path: subject.editSkillPath, overwrite: false },
        { path: subject.teamCopyPath, overwrite: false },
      ],
      "the confirm lists every file and marks only the one it replaces",
    );
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Existing bot instructions.\n", "the confirm writes nothing to the bot");

    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.deepEqual(installed, {
      state: "installed",
      bot: BOT_ID,
      files: [
        { path: subject.soulPath, wrote: true },
        { path: subject.skillPath, wrote: true },
        { path: subject.loopSkillPath, wrote: true },
        { path: subject.editSkillPath, wrote: true },
        { path: subject.teamCopyPath, wrote: true },
      ],
      registeredTool: true,
    });
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Choose the right member and explain the handoff.");
    assert.ok(readFileSync(subject.skillPath, "utf8").includes("Dispatch guidance."));
    assert.ok(readFileSync(subject.loopSkillPath, "utf8").includes("name: agent-profiles-team-loop"), "the bot folder gains the team loop skill beside the dispatch skill");
    assert.ok(readFileSync(subject.editSkillPath, "utf8").includes("name: agent-profiles-team"));
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"));
    assert.ok(
      subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add"),
      "the files were followed by a tool registration",
    );
    const addCall = subject.calls().find((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add");
    assert.ok(addCall !== undefined);
    assert.equal(addCall.args[addCall.args.indexOf("--bot") + 1], BOT_ID, "the tool is registered on the bare bot id");
    assert.equal(existsSync(join(subject.botsDir, BOT_ID)), false, "no folder is ever named by the id");
  } finally {
    subject.dispose();
  }
});

test("a tool with an unknown binding is never reported as this team", async () => {
  for (const detail of [
    () => "an unrelated command",
    () => null,
  ]) {
    const subject = await world({ toolExists: true, toolDetail: detail });
    try {
      mkdirSync(dirname(subject.teamCopyPath), { recursive: true });
      writeFileSync(subject.teamCopyPath, readFileSync(subject.teamPath));
      const result = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
      assert.equal(result.state, "refused");
      assert.equal(subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && ["add", "rm"].includes(call.args[2] ?? "")), false);
    } finally {
      subject.dispose();
    }
  }
});

test("successive teams share the registered copy and only the active one is installed", async () => {
  const subject = await world({
    toolSequence: (server, team) => {
      const bound = `node ${server} --team ${team}`;
      return [null, null, bound, bound, bound, bound, bound, bound, bound];
    },
  });
  try {
    const first = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(first.state, "confirm");
    if (first.state !== "confirm") return;
    assert.equal((await subject.ask({ action: "install", confirmHash: first.confirmHash, target: { path: subject.teamPath } })).state, "installed");
    const reopenedFirst = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(reopenedFirst.state, "confirm");
    if (reopenedFirst.state !== "confirm") return;
    assert.deepEqual(reopenedFirst.files, []);
    assert.equal(reopenedFirst.registerTool, false);

    const secondTeam = JSON.parse(readFileSync(subject.teamPath, "utf8")) as TeamFile;
    secondTeam.team.name = "Second team";
    const secondPath = join(dirname(subject.teamPath), "second.team.json");
    writeFileSync(secondPath, `${JSON.stringify(secondTeam, null, 2)}\n`);
    const second = await subject.ask({ action: "confirm", target: { path: secondPath } });
    assert.equal(second.state, "confirm");
    if (second.state !== "confirm") return;
    assert.equal(second.replaceTeam, true);
    assert.equal(second.registerTool, false);
    assert.ok(second.files.some((file) => file.path === subject.teamCopyPath && file.overwrite));
    assert.equal((await subject.ask({ action: "install", confirmHash: second.confirmHash, target: { path: secondPath } })).state, "installed");
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(secondPath, "utf8"));
    assert.notEqual(readFileSync(subject.teamPath, "utf8"), readFileSync(subject.teamCopyPath, "utf8"));

    const oldTeam = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    const activeTeam = await subject.ask({ action: "confirm", target: { path: secondPath } });
    assert.equal(oldTeam.state, "confirm");
    assert.equal(activeTeam.state, "confirm");
    if (oldTeam.state !== "confirm" || activeTeam.state !== "confirm") return;
    assert.ok(oldTeam.files.some((file) => file.path === subject.teamCopyPath && file.overwrite));
    assert.deepEqual(activeTeam.files, []);
    assert.equal(activeTeam.registerTool, false);
    assert.equal(subject.calls().filter((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add").length, 1);
    assert.equal(subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "rm"), false);
  } finally {
    subject.dispose();
  }
  const stale = await world({
    toolSequence: (server, team) => [
      `node ${server} --team ${team}`,
      `node ${server} --team ${join(dirname(team), "other.team.json")}`,
    ],
  });
  try {
    const confirmed = await stale.ask({ action: "confirm", target: { path: stale.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    const result = await stale.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: stale.teamPath } });
    assert.equal(result.state, "stale");
    assert.equal(existsSync(stale.teamCopyPath), false);
  } finally {
    stale.dispose();
  }
  const changedDuringInstall = await world({
    toolSequence: (server, team) => [
      `node ${server} --team ${team}`,
      `node ${server} --team ${team}`,
      `node ${server} --team ${join(dirname(team), "other.team.json")}`,
    ],
  });
  try {
    const confirmed = await changedDuringInstall.ask({ action: "confirm", target: { path: changedDuringInstall.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    const result = await changedDuringInstall.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: changedDuringInstall.teamPath } });
    assert.equal(result.state, "partial");
  } finally {
    changedDuringInstall.dispose();
  }
});

test("both bundled presets install their lead instructions into a blank bot", async () => {
  for (const preset of PRESETS) {
    const instructions = preset.team.lead.instructions;
    assert.ok(instructions, `${preset.id} gives the lead instructions`);
    // A preset ships no model id, so the owner's choice is made here: each pi member takes
    // the placeholder model the fixtures use, and every other slot stays as it shipped.
    const team = structuredClone(preset.team);
    for (const member of team.members) {
      if (member.agent === "pi" && member.model === undefined) member.model = "local-model";
    }
    const subject = await world({ team });
    try {
      const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
      assert.equal(confirmed.state, "confirm", `${preset.id} can be confirmed`);
      if (confirmed.state !== "confirm") continue;
      assert.deepEqual(
        confirmed.files.map((file) => file.path),
        [subject.soulPath, subject.skillPath, subject.loopSkillPath, subject.editSkillPath, subject.teamCopyPath],
        `${preset.id} stays within the five-file install contract`,
      );

      const installed = await subject.ask({
        action: "install",
        confirmHash: confirmed.confirmHash,
        target: { path: subject.teamPath },
      });
      assert.equal(installed.state, "installed", `${preset.id} installs`);
      assert.equal(readFileSync(subject.soulPath, "utf8"), instructions, `${preset.id} writes its lead prompt`);
      // The lead prompt the same install writes tells the lead to follow these two skills, so the
      // names it gives are the names of the files that landed in the bot's folder.
      for (const path of [subject.skillPath, subject.loopSkillPath]) {
        const written = readFileSync(path, "utf8");
        const name = /^---\nname: (\S+)\n---/.exec(written)?.[1] ?? "";
        assert.ok(name !== "" && instructions.includes(name), `${preset.id}'s lead prompt names the installed skill ${name} at ${path}`);
      }
      assert.ok(subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add"));
    } finally {
      subject.dispose();
    }
  }
});

test("a team made from the preset with every agent blank reports no issue and installs against a fake home", async () => {
  // The lead has no agent of its own: Orca runs a bot on the agent in the bot's own
  // `bot.json`, so a preset-shaped file that names no agent anywhere - not for the lead, not
  // for a member - is refused by nothing, and the same file installs into a bot folder under
  // a fake home. `bot list` and the bot folder come from `world()`; nothing real is touched.
  const preset = presetById("reference-nine");
  assert.ok(preset !== undefined, "the plugin ships reference-nine");
  const team = structuredClone(preset.team);
  for (const member of team.members) member.agent = "";
  assert.equal("agent" in team.lead, false, "the lead names no agent of its own");
  const result = validateTeam(team);
  assert.deepEqual(result.issues, [], `nothing refuses a team made from the preset: ${JSON.stringify(result.issues)}`);
  const subject = await world({ team });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm", "the blank team reaches the confirm");
    if (confirmed.state !== "confirm") return;
    const installed = await subject.ask({
      action: "install",
      confirmHash: confirmed.confirmHash,
      target: { path: subject.teamPath },
    });
    assert.equal(installed.state, "installed", `the blank team installs: ${JSON.stringify(installed)}`);
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"), "the team file reached the bot folder as it stood");
  } finally {
    subject.dispose();
  }
});

/**
 * The roster the pi model rule is read against: a pi member whose model is absent, one
 * whose model is only spaces, and one that is switched off and has neither, which are the
 * three shapes the rule has to reach. A member on another agent and a pi member's own pi
 * fallback both hold no model too, and neither is the rule's to refuse.
 */
function piModelGapTeam(): TeamFile {
  const team = JSON.parse(validTeamText()) as TeamFile;
  const [engineer] = team.members;
  if (engineer === undefined) throw new Error("the fixture team has no first member");
  engineer.fallback = { agent: "pi", when: "When the local model is busy." };
  team.members.push(
    { name: "Verifier", whenToUse: "Runs the builds and the tests once an implementation has settled.", agent: "pi", writes: false },
    { name: "Librarian", whenToUse: "Reads the documentation a question points at and quotes it.", agent: "pi", model: "   ", writes: false },
    { name: "Archivist", whenToUse: "Keeps the old reports where the lead can find them.", agent: "pi", writes: false, enabled: false },
    { name: "Researcher", whenToUse: "Reads the wider documentation and brings the sources back.", agent: "antigravity", writes: false },
  );
  return team;
}

/** The same roster with a placeholder model on every pi member, which is the owner's fix. */
function piModelChosenTeam(): TeamFile {
  const team = piModelGapTeam();
  for (const member of team.members) {
    if (member.agent === "pi" && (member.model ?? "").trim() === "") member.model = "local-model";
  }
  return team;
}

test("an install confirm names every pi member left without a model and writes nothing", async () => {
  const subject = await world({ team: piModelGapTeam() });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "refused");
    if (confirmed.state !== "refused") return;
    assert.match(confirmed.reason, /^3 members with agent pi have no model:/, "the refusal counts the members it is refusing over");
    for (const named of ["Archivist", "Librarian", "Verifier"]) {
      assert.ok(confirmed.reason.includes(`"${named}"`), `the refusal names ${named}, which is switched off or holds no model`);
    }
    for (const other of ["Engineer", "Researcher", "Reviewer"]) {
      assert.ok(!confirmed.reason.includes(other), `the refusal leaves ${other} out: it has a model, or runs another agent, or reaches a fallback`);
    }
    assert.ok(confirmed.reason.includes("Members tab"), "the refusal says where a model is chosen");
    assert.ok(confirmed.reason.includes("Install to bot"), "and that pressing it again is what saves and installs");
    assert.equal(existsSync(join(subject.botDir, "teams")), false, "the refusal made no team folder");
    assert.equal(existsSync(subject.soulPath), false, "and no lead prompt");
    assert.equal(existsSync(subject.skillPath), false, "and no dispatch skill");
    assert.equal(subject.calls().some((call) => call.args[0] === "bot"), false, "Orca was never asked about bots");
  } finally {
    subject.dispose();
  }
});

/** The fixture roster with one fallback left without an agent: a run the lead cannot launch. */
function unchosenFallbackTeam(): TeamFile {
  const team = JSON.parse(validTeamText()) as TeamFile;
  const engineer = team.members[0];
  if (engineer === undefined) throw new Error("the fixture team has no first member");
  engineer.fallback = { agent: "", model: "hosted-model", effort: "low", when: "when the local model is busy" };
  return team;
}

test("an install refuses a team whose fallback names a model but no agent, and names that fallback", async () => {
  // `Save` takes a slot the file leaves for somebody to choose, because a team is written on one
  // machine and run on another. An install is the press that launches every profile it puts down, so
  // it refuses the team while one has no agent, and it does so before Orca is asked anything. The
  // host's own refusals and every setting nobody could check keep standing beside it and stop nothing.
  const team = unchosenFallbackTeam();
  const unanswered = validateTeam(team);
  assert.ok(unanswered.unverified.length > 0, "the fixture leaves settings nobody on this host could check");
  assert.deepEqual(
    installBlockers(unanswered.issues).map((issue) => issue.path),
    ["members.0.fallback.agent"],
    "and exactly one entry stands against the install, which is none of them",
  );
  const subject = await world({ team });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "refused", "the read-only confirm is refused as firmly as the press is");
    if (confirmed.state !== "refused") return;
    assert.match(confirmed.reason, /^1 profile in this team has no agent: /, "the refusal counts the one line it is refusing over");
    assert.ok(
      confirmed.reason.includes('"Engineer fallback"'),
      `the refusal names the fallback the agent is missing from: ${confirmed.reason}`,
    );
    assert.ok(confirmed.reason.includes("Members tab"), "the refusal says where the agent is chosen");
    assert.ok(confirmed.reason.includes("Install to bot"), "and that pressing it again is what installs");
    const installed = await subject.ask({ action: "install", confirmHash: "a".repeat(64), target: { path: subject.teamPath } });
    assert.equal(installed.state, "refused", "and so is the install that answers a confirm nobody was given");
    assert.equal(existsSync(join(subject.botDir, "teams")), false, "the refusal made no team folder");
    assert.equal(existsSync(subject.soulPath), false, "and no lead prompt");
    assert.equal(subject.calls().some((call) => call.args[0] === "bot"), false, "Orca was never asked about bots");
  } finally {
    subject.dispose();
  }
});

test("a team whose fallback names no agent is refused, and choosing the agent lets the same file install", async () => {
  // The refusal names the thing to fix, so the fix is the same file with that one field filled in:
  // the owner's own way through, and the proof that nothing but the missing agent stood in the way.
  const subject = await world({ team: unchosenFallbackTeam() });
  try {
    const blocked = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(blocked.state, "refused", "the roster starts out refused");

    const fixed = JSON.parse(readFileSync(subject.teamPath, "utf8")) as TeamFile;
    const engineer = fixed.members[0];
    if (engineer === undefined) throw new Error("the fixture team has no first member");
    if (engineer.fallback === undefined) throw new Error("the fixture's first member holds no fallback");
    engineer.fallback.agent = "claude";
    writeFileSync(subject.teamPath, `${JSON.stringify(fixed, null, 2)}\n`);

    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm", "with the agent chosen, the same file is worth asking about");
    if (confirmed.state !== "confirm") return;
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", "and the install that follows writes the team");
  } finally {
    subject.dispose();
  }
});

test("the owner chooses the missing models and the same team then confirms and installs", async () => {
  const subject = await world({ team: piModelGapTeam() });
  try {
    const blocked = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(blocked.state, "refused", "the roster starts out refused");

    // The owner's fix, written to the file the panel holds: a placeholder model on each
    // pi member that has none, which is what the refusal sends them to the Members tab for.
    const fixed = JSON.parse(readFileSync(subject.teamPath, "utf8")) as TeamFile;
    for (const member of fixed.members) {
      if (member.agent === "pi" && (member.model ?? "").trim() === "") member.model = "local-model";
    }
    writeFileSync(subject.teamPath, `${JSON.stringify(fixed, null, 2)}\n`);
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm", "a model on each pi member clears the refusal");
    if (confirmed.state !== "confirm") return;
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", "and the confirmed install goes through as it did before the rule");
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"), "the installed file is the one on disk");
  } finally {
    subject.dispose();
  }
});

test("a confirm and an install accept a member left wholly unchosen", async () => {
  // A member with no agent, no model and no effort runs on the host's own defaults, so the
  // pi model rule leaves it alone: it names no agent, and the rule reaches only members
  // whose agent is pi. One member leaves the choice blank as `""`, the other holds the key
  // beside a blank model and effort, which is every shape the file format allows.
  const team = JSON.parse(validTeamText()) as TeamFile;
  team.members.push({
    name: "Drifter",
    whenToUse: "Takes whichever task the roster has room for and reports what it touched.",
    agent: "",
    writes: true,
  });
  team.members.push({
    name: "Quiet",
    whenToUse: "Reads anything it is pointed at and answers with the sources it used.",
    agent: "",
    model: "",
    effort: "",
    writes: false,
  });
  const subject = await world({ team });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm", "the wholly unchosen members are not the pi rule's to refuse");
    if (confirmed.state !== "confirm") return;
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", "the blank members install with the team");
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"), "the installed file keeps the blanks it was saved with");
  } finally {
    subject.dispose();
  }
});

test("install refuses a pi member whose model was taken away after the confirm", async () => {
  const subject = await world({ team: piModelChosenTeam() });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    const opened = JSON.parse(readFileSync(subject.teamPath, "utf8")) as TeamFile;
    const [engineer] = opened.members;
    if (engineer === undefined) throw new Error("the fixture team has no first member");
    delete engineer.model;
    writeFileSync(subject.teamPath, `${JSON.stringify(opened, null, 2)}\n`);

    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "refused", "the install asks the model question before it compares the confirm");
    if (installed.state !== "refused") return;
    assert.ok(installed.reason.includes('"Engineer"'), "the refusal names the member that lost its model");
    assert.equal(existsSync(join(subject.botDir, "teams")), false, "nothing was written");
    assert.equal(existsSync(subject.skillPath), false, "neither was a skill");
    assert.equal(subject.calls().some((call) => call.args[2] === "add"), false, "and no tool was registered");
  } finally {
    subject.dispose();
  }
});

test("the dispatch switch leaves only the editing skill installed", async () => {
  const subject = await world({ dispatchSkill: false });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    assert.deepEqual(
      confirmed.files.map((file) => file.path),
      [subject.soulPath, subject.editSkillPath, subject.teamCopyPath],
      "the dispatch flag leaves the independent editing skill enabled",
    );
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed");
    assert.equal(existsSync(subject.skillPath), false, "the dispatch skill was not written");
    assert.equal(existsSync(subject.loopSkillPath), false, "and neither was the team loop skill beside it");
    assert.ok(readFileSync(subject.editSkillPath, "utf8").includes("name: agent-profiles-team"));
  } finally {
    subject.dispose();
  }
});

test("the editing skill cannot be installed through a linked bot skill folder", async () => {
  const subject = await world();
  try {
    const skills = join(subject.botDir, "skills");
    const outside = join(subject.home, "outside");
    mkdirSync(skills, { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, join(skills, "agent-profiles-team"));
    const answer = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(answer.state, "refused");
    assert.equal(existsSync(join(outside, "SKILL.md")), false);
  } finally {
    subject.dispose();
  }
});

test("a bot file changed after confirmed requires a new owner confirmation", async () => {
  const subject = await world();
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    writeFileSync(subject.soulPath, "Changed outside the panel.\n");

    const result = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(result.state, "stale");
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Changed outside the panel.\n");
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add"));
  } finally {
    subject.dispose();
  }
});

test("byte-identical bot files and an existing tool are left alone", async () => {
  const subject = await world({ toolExists: true });
  try {
    const teamText = readFileSync(subject.teamPath);
    const skillText = (name: string) => `---\nname: ${name}\n---\n\nDispatch guidance.\n`;
    for (const [path, content] of [
      [subject.soulPath, "Choose the right member and explain the handoff."],
      [subject.skillPath, skillText("agent-profiles-dispatch")],
      [subject.loopSkillPath, skillText("agent-profiles-team-loop")],
      [subject.editSkillPath, skillText("agent-profiles-team")],
      [subject.teamCopyPath, teamText],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }

    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    assert.deepEqual(confirmed.files, [], "a bot that already holds these files is shown no file at all");
    assert.equal(confirmed.registerTool, false);

    const result = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.deepEqual(result, {
      state: "installed",
      bot: BOT_ID,
      files: [
        { path: subject.soulPath, wrote: false },
        { path: subject.skillPath, wrote: false },
        { path: subject.loopSkillPath, wrote: false },
        { path: subject.editSkillPath, wrote: false },
        { path: subject.teamCopyPath, wrote: false },
      ],
      registeredTool: false,
    });
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add"));
  } finally {
    subject.dispose();
  }
});

test("a team without a role prompt does not erase the bot's existing SOUL", async () => {
  const subject = await world({ instructions: false });
  try {
    writeFileSync(subject.soulPath, "Keep the bot's existing instructions.\n");
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    assert.ok(!confirmed.files.some((file) => file.path === subject.soulPath));

    const result = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(result.state, "installed");
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Keep the bot's existing instructions.\n");
  } finally {
    subject.dispose();
  }
});

test("a team that names no lead bot is refused in one plain line and writes nothing", async () => {
  // The shipped preset names no bot, so this is the state a team a new user just made is in.
  // The refusal is one plain sentence, and no path is planned, so no bot folder is touched.
  const subject = await world({ leadBotId: null });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "refused", `a team with no bot chosen was confirmed anyway: ${JSON.stringify(confirmed)}`);
    if (confirmed.state !== "refused") return;
    assert.match(confirmed.reason, /no lead bot/i, "the refusal says what is missing");
    assert.ok(confirmed.reason.includes("Team tab"), "and where the bot is chosen");
    assert.ok(confirmed.reason.includes("Install to bot"), "and that pressing it again is what saves and installs");
    assert.ok(!/Error|undefined|\[object/.test(confirmed.reason), `the reason is one plain sentence: ${confirmed.reason}`);
    assert.equal(existsSync(subject.soulPath), false, "no lead prompt was written");
    assert.equal(existsSync(subject.skillPath), false, "no dispatch skill was written");
    assert.equal(existsSync(subject.loopSkillPath), false, "no team loop skill was written");
    assert.equal(existsSync(subject.teamCopyPath), false, "no team copy was written");
    assert.equal(existsSync(join(subject.botDir, "teams")), false, "and no team folder was made");

    // The press that answers a confirm has no confirm to answer, and it writes nothing either.
    const installed = await subject.ask({ action: "install", confirmHash: "0".repeat(64), target: { path: subject.teamPath } });
    assert.equal(installed.state, "refused", `an install went ahead with no bot: ${JSON.stringify(installed)}`);
    assert.equal(existsSync(subject.teamCopyPath), false, "and still no team copy stands in any bot folder");
    assert.ok(
      !subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add"),
      "no tool was registered on a bot nobody chose",
    );
  } finally {
    subject.dispose();
  }
});

test("a missing lead bot is never created by the plugin", async () => {
  const subject = await world({ botExists: false });
  try {
    const result = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(result.state, "missingBot");
    assert.ok(!result.reason.includes(BOT_ID), "and the refusal keeps the id the file holds off the words the owner reads");
    assert.match(result.reason, /Choose the lead's bot on the panel's Team tab/, "and says where the bot is chosen");
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools"));
  } finally {
    subject.dispose();
  }
});

test("an id no bot carries is refused with guidance to name an existing bot", async () => {
  // The preset placeholder: a file whose lead names `lead` has to be told what to write
  // instead, because no bot in Orca answers to that id.
  const subject = await world({ leadBotId: "lead" });
  try {
    const result = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(result.state, "missingBot");
    assert.match(result.reason, /The lead's bot is not one of Orca's bots/);
    assert.ok(result.reason.includes("Team tab"), "the refusal says where the bot is chosen");
    assert.ok(!/\bid\b/.test(result.reason), `no refusal of a bot speaks in ids: ${result.reason}`);
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools"));
    assert.equal(existsSync(join(subject.botsDir, "lead")), false, "no folder is made for the placeholder");
  } finally {
    subject.dispose();
  }
});

test("a missing bot folder is refused without writing", async () => {
  const subject = await world({ folders: "noId" });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "refused");
    assert.ok(confirmed.state === "refused" && confirmed.reason.includes(BOT_NAME));
    assert.ok(confirmed.state === "refused" && !confirmed.reason.includes(BOT_ID));
    const installed = await subject.ask({ action: "install", confirmHash: "anything", target: { path: subject.teamPath } });
    assert.equal(installed.state, "refused");
    assert.equal(existsSync(subject.soulPath), false);
    assert.equal(existsSync(join(subject.botDir, "teams")), false);
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools"));
  } finally {
    subject.dispose();
  }
});

test("ambiguous bot folders require a valid choice before installing", async () => {
  const subject = await world({ folders: "duplicate" });
  try {
    const unchosen = await subject.askRaw({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(unchosen.state, "chooseFolder");
    assert.deepEqual(unchosen.state === "chooseFolder" && unchosen.folders, [BOT_FOLDER, `${BOT_FOLDER}-copy`]);
    const traversal = await subject.askRaw({ action: "confirm", target: { path: subject.teamPath }, botFolder: "../elsewhere" });
    assert.equal(traversal.state, "chooseFolder");
    const result = await subject.ask({ action: "confirm", target: { path: subject.teamPath }, botFolder: BOT_FOLDER });
    assert.equal(result.state, "confirm");
    assert.equal(existsSync(subject.soulPath), false);
    if (result.state !== "confirm") return;
    const installed = await subject.ask({ action: "install", confirmHash: result.confirmHash, target: { path: subject.teamPath }, botFolder: BOT_FOLDER });
    assert.equal(installed.state, "installed");
    assert.equal(existsSync(subject.soulPath), true);
    assert.equal(existsSync(join(subject.botsDir, `${BOT_FOLDER}-copy`, "SOUL.md")), false);
  } finally {
    subject.dispose();
  }
  const wrong = await world({ folders: "noId" });
  try {
    const result = await wrong.askRaw({ action: "confirm", target: { path: wrong.teamPath }, botFolder: "verifier" });
    assert.equal(result.state, "refused");
    assert.equal(existsSync(wrong.soulPath), false);
  } finally {
    wrong.dispose();
  }
});

test("linked bot folders and metadata are not used as matches", async () => {
  const subject = await world();
  try {
    symlinkSync(subject.botDir, join(subject.botsDir, "linked-lead"));
    const linkedMetadata = join(subject.botsDir, "linked-metadata");
    mkdirSync(linkedMetadata);
    symlinkSync(join(subject.botDir, "bot.json"), join(linkedMetadata, "bot.json"));
    const answer = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(answer.state, "confirm");
    assert.equal(existsSync(subject.soulPath), false);
  } finally {
    subject.dispose();
  }
});

test("a new duplicate after confirmation stops the install", async () => {
  const subject = await world();
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    const duplicate = join(subject.botsDir, "second-copy");
    mkdirSync(duplicate);
    writeFileSync(join(duplicate, "bot.json"), botJson(BOT_ID, BOT_NAME));
    const answer = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(answer.state, "chooseFolder");
    assert.equal(existsSync(subject.soulPath), false);
    assert.equal(existsSync(join(duplicate, "SOUL.md")), false);
  } finally {
    subject.dispose();
  }
});

test("a corrupt bot.json in another bot folder does not stop the install", async () => {
  const subject = await world({ folders: "corruptOther" });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm", "an unreadable bot.json next door says nothing about this bot's folder");
    if (confirmed.state !== "confirm") return;
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed");
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Choose the right member and explain the handoff.");
  } finally {
    subject.dispose();
  }
});

test("a stale cached selection does not override the matching live bot", async () => {
  const subject = await world({ folders: "leftover" });
  const staleDir = join(subject.botsDir, "my-lead-old");
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath }, botFolder: "my-lead-old" });
    assert.equal(confirmed.state, "confirm", `the leftover folder stopped the confirm: ${JSON.stringify(confirmed)}`);
    if (confirmed.state !== "confirm") return;
    assert.deepEqual(
      confirmed.files.map((file) => file.path),
      [subject.soulPath, subject.skillPath, subject.loopSkillPath, subject.editSkillPath, subject.teamCopyPath],
      "every planned path is inside the live bot's own folder",
    );
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath }, botFolder: "my-lead-old" });
    assert.equal(installed.state, "installed", JSON.stringify(installed));
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Choose the right member and explain the handoff.");
    assert.equal(existsSync(join(staleDir, "SOUL.md")), false, "the leftover folder was not written into");
    assert.equal(existsSync(join(staleDir, "teams")), false, "and holds no team copy either");
  } finally {
    subject.dispose();
  }
});

test("plugin check does not query or change a bot", async () => {
  const subject = await world({ pluginCheck: true });
  try {
    const result = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(result.state, "refused");
    assert.equal(subject.calls().length, 0);
    assert.equal(readFileSync(subject.teamPath, "utf8").includes("Choose the right member"), true);
  } finally {
    subject.dispose();
  }
});

test("Install writes all skills only inside the selected bot", async () => {
  const subject = await world();
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", JSON.stringify(installed));
    for (const [path, name] of [
      [subject.skillPath, "agent-profiles-dispatch"],
      [subject.loopSkillPath, "agent-profiles-team-loop"],
      [subject.editSkillPath, "agent-profiles-team"],
    ]) {
      assert.equal(readFileSync(path, "utf8"), `---\nname: ${name}\n---\n\nDispatch guidance.\n`);
    }
    for (const root of [".agents", ".claude"]) {
      assert.equal(existsSync(join(subject.home, root, "skills")), false);
    }
  } finally {
    subject.dispose();
  }
});

test("a team file that leaves lead.dispatchSkill out still installs the team loop skill into the bot's folder", async () => {
  // The shipped preset's lead carries no `dispatchSkill`, so the absent key is the ordinary path for
  // a team a new owner has just made from it. The default says install, and the lead prompt the same
  // install writes names both skills, so both files have to be in the bot's folder.
  const subject = await world({ dispatchSkillAbsent: true });
  try {
    const file = JSON.parse(readFileSync(subject.teamPath, "utf8")) as TeamFile;
    assert.equal(Object.hasOwn(file.lead, "dispatchSkill"), false, "the file says nothing about the dispatch skill");
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm");
    if (confirmed.state !== "confirm") return;
    assert.deepEqual(
      confirmed.files.map((entry) => entry.path),
      [subject.soulPath, subject.skillPath, subject.loopSkillPath, subject.editSkillPath, subject.teamCopyPath],
      "an absent flag plans the same files as the flag being on",
    );
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", JSON.stringify(installed));
    assert.ok(
      readFileSync(subject.loopSkillPath, "utf8").includes("name: agent-profiles-team-loop"),
      `the bot's own folder holds the team loop skill at ${subject.loopSkillPath}`,
    );
    assert.ok(
      readFileSync(subject.skillPath, "utf8").includes("name: agent-profiles-dispatch"),
      `and the dispatch skill beside it at ${subject.skillPath}`,
    );
  } finally {
    subject.dispose();
  }
});

test("installing the same team twice writes no bytes the second time", async () => {
  // A second Install is an ordinary press, not an error: with nothing changed it plans no write and
  // performs none, the team loop skill's copy in the bot's folder included.
  const subject = await world({ toolExists: true, toolListCalls: 6 });
  try {
    const first = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(first.state, "confirm");
    if (first.state !== "confirm") return;
    const firstInstall = await subject.ask({ action: "install", confirmHash: first.confirmHash, target: { path: subject.teamPath } });
    assert.equal(firstInstall.state, "installed", JSON.stringify(firstInstall));
    assert.equal(existsSync(subject.loopSkillPath), true, "the first install wrote the team loop skill");
    const mtime = statSync(subject.loopSkillPath).mtimeMs;
    const second = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(second.state, "confirm");
    if (second.state !== "confirm") return;
    assert.deepEqual(second.files, [], `the second confirm promises no write at all: ${JSON.stringify(second.files)}`);
    const again = await subject.ask({ action: "install", confirmHash: second.confirmHash, target: { path: subject.teamPath } });
    assert.deepEqual(again, {
      state: "installed",
      bot: BOT_ID,
      files: [
        { path: subject.soulPath, wrote: false },
        { path: subject.skillPath, wrote: false },
        { path: subject.loopSkillPath, wrote: false },
        { path: subject.editSkillPath, wrote: false },
        { path: subject.teamCopyPath, wrote: false },
      ],
      registeredTool: false,
    });
    assert.equal(statSync(subject.loopSkillPath).mtimeMs, mtime, "the team loop skill was not rewritten in place");
  } finally {
    subject.dispose();
  }
});

test("a tool registration the host refused answers partial, and the next install completes it", async () => {
  // The tool is the one step that runs after every byte is on disk, so its failure has to say
  // both halves truly: the five files landed, the registration did not. The install answers
  // `partial` with the host's own words, and a second press reads the disk afresh, finds
  // nothing left to write and the tool still missing, and registers it.
  const subject = await world({ toolsAddFails: true });
  try {
    const confirmed = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm", JSON.stringify(confirmed));
    if (confirmed.state !== "confirm") return;
    assert.equal(confirmed.registerTool, true, "the listing holds no tool, so the press plans a registration");

    const first = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(first.state, "partial", JSON.stringify(first));
    if (first.state !== "partial") return;
    assert.equal(
      first.reason,
      "the files were written, but the MCP tool could not be registered: the bot refused the tool registration",
      "the reason names the half that landed and carries the host's own words for the half that did not",
    );
    assert.deepEqual(
      first.files,
      [
        { path: subject.soulPath, wrote: true },
        { path: subject.skillPath, wrote: true },
        { path: subject.loopSkillPath, wrote: true },
        { path: subject.editSkillPath, wrote: true },
        { path: subject.teamCopyPath, wrote: true },
      ],
      "every file that landed is listed as written",
    );
    for (const path of [subject.soulPath, subject.skillPath, subject.loopSkillPath, subject.editSkillPath, subject.teamCopyPath]) {
      assert.ok(existsSync(path), `${path} stands on disk beside the failed registration`);
    }

    const again = await subject.ask({ action: "confirm", target: { path: subject.teamPath } });
    assert.equal(again.state, "confirm", JSON.stringify(again));
    if (again.state !== "confirm") return;
    assert.deepEqual(again.files, [], "the files that landed are not promised a second time");
    assert.equal(again.registerTool, true, "and the tool still reads as missing, because it is");

    const second = await subject.ask({ action: "install", confirmHash: again.confirmHash, target: { path: subject.teamPath } });
    assert.equal(second.state, "installed", JSON.stringify(second));
    if (second.state !== "installed") return;
    assert.equal(second.registeredTool, true, "the press after the refusal registers the tool");
    assert.deepEqual(
      second.files,
      [
        { path: subject.soulPath, wrote: false },
        { path: subject.skillPath, wrote: false },
        { path: subject.loopSkillPath, wrote: false },
        { path: subject.editSkillPath, wrote: false },
        { path: subject.teamCopyPath, wrote: false },
      ],
      "and rewrites no byte that already stands",
    );
    const addCalls = subject.calls().filter((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add");
    assert.equal(addCalls.length, 2, "one registration asked per press: the refused one and the one that answered");
  } finally {
    subject.dispose();
  }
});

test("an install of edits promises the team file and the prompt those edits hold, then writes them", async () => {
  // The press that carries a document is the press of a screen holding edits. The confirm has to
  // speak of what the person typed, and the install that follows has to put those same bytes on the
  // bot. SOUL.md stands in the bot's folder with other bytes, so it is the one bot file the confirm
  // marks as overwritten; the team file is listed because the edits have not been saved yet.
  const subject = await world();
  try {
    writeFileSync(subject.soulPath, "An older bot prompt.\n");
    const standing = readFileSync(subject.teamPath, "utf8");
    const doc = JSON.parse(standing) as Record<string, unknown>;
    const lead = doc["lead"] as Record<string, unknown>;
    lead["instructions"] = "Ask the Verifier before any branch is merged.";
    const confirmed = await subject.ask({ action: "confirm", doc, baseHash: fileHash(standing), target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "confirm", JSON.stringify(confirmed));
    if (confirmed.state !== "confirm") return;
    assert.deepEqual(
      confirmed.files,
      [
        { path: subject.teamPath, overwrite: true },
        { path: subject.soulPath, overwrite: true },
        { path: subject.skillPath, overwrite: false },
        { path: subject.loopSkillPath, overwrite: false },
        { path: subject.editSkillPath, overwrite: false },
        { path: subject.teamCopyPath, overwrite: false },
      ],
      "the edits put the team file on the list, and only a file with other bytes standing there is called an overwrite",
    );
    // A confirm is a question, not a write: neither the team file nor any bot file moved.
    assert.equal(readFileSync(subject.teamPath, "utf8"), standing, "the confirm left the team file as the screen read it");
    assert.equal(readFileSync(subject.soulPath, "utf8"), "An older bot prompt.\n", "the confirm left the bot's own prompt alone");
    assert.equal(existsSync(subject.teamCopyPath), false, "the confirm wrote no team copy");

    // Confirm: the draft goes to disk through the one write path, and the install is asked only once
    // those bytes are there, so what reaches the bot is the file the person was shown.
    const saved = await subject.save({ baseHash: fileHash(standing), doc, target: { path: subject.teamPath } });
    assert.equal(saved.status, "saved", JSON.stringify(saved));
    const installed = await subject.ask({ action: "install", confirmHash: confirmed.confirmHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", JSON.stringify(installed));
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Ask the Verifier before any branch is merged.", "the edited prompt is what reached SOUL.md");
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"), "the bot's copy is the file the save wrote");
  } finally {
    subject.dispose();
  }
});

test("a confirm of a file that moved under the screen is refused, and nothing is written", async () => {
  // The document on screen was read from bytes somebody has since replaced. The confirm refuses with
  // the save's own words, because a confirm of those bytes would promise an install of a file nobody
  // has read since.
  const subject = await world();
  try {
    const read = readFileSync(subject.teamPath, "utf8");
    const doc = JSON.parse(read) as Record<string, unknown>;
    const team = doc["team"] as Record<string, unknown>;
    team["description"] = "A description nobody saved yet.";
    const moved = read.replace("local-model", "local-model-two");
    writeFileSync(subject.teamPath, moved, "utf8");
    const confirmed = await subject.ask({ action: "confirm", doc, baseHash: fileHash(read), target: { path: subject.teamPath } });
    assert.equal(confirmed.state, "refused", JSON.stringify(confirmed));
    if (confirmed.state !== "refused") return;
    assert.ok(confirmed.reason.includes(subject.teamPath), `the refusal names the file it refused to speak for: ${confirmed.reason}`);
    assert.match(confirmed.reason, /changed after this screen read it/, "and says in the save's own words why");
    assert.equal(readFileSync(subject.teamPath, "utf8"), moved, "the confirm left the moved file alone");
    assert.equal(existsSync(subject.soulPath), false, "and wrote nothing to the bot");
  } finally {
    subject.dispose();
  }
});
