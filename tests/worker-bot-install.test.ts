import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { fakeCli } from "../dev/fake-cli.ts";
import { tempTree } from "../dev/fixtures.ts";
import { teamFileName, stableServerPath, type PathRoots } from "../src/shared/paths.ts";
import { BOT_INSTALL_REQUEST, type BotInstallAnswer, type BotInstallInput } from "../src/shared/protocol.ts";
import { PRESETS } from "../src/shared/presets.ts";
import type { TeamFile } from "../src/shared/schema.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { botToolCommand } from "../src/worker/mcp-copy.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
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
type FolderLayout = "match" | "noId" | "duplicate" | "corruptOther";

type World = {
  teamPath: string;
  botsDir: string;
  botDir: string;
  soulPath: string;
  skillPath: string;
  loopSkillPath: string;
  teamCopyPath: string;
  stablePath: string;
  /** The fake home the worker installs into: `<home>/.agents/skills` and `<home>/.claude/skills` sit under it. */
  home: string;
  ask(input: BotInstallInput): Promise<BotInstallAnswer>;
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
  /** How many `bot tools --bot` listings to queue when `toolExists` is set. One preview or install
   *  plans with one listing, so a test that installs twice asks for more than the three planned. */
  toolListCalls?: number;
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
  const toolAnswers = options.toolExists
    ? Array.from({ length: options.toolListCalls ?? 3 }, () => ({ stdout: `${"agent-profiles"}\n` }))
    : [{ stdout: "No tools\n" }, { stdout: "No tools\n" }, { stdout: "agent-profiles\n" }];
  cli.setAnswers("orca-ide", {
    [JSON.stringify(["agent", "installed", "--json"])]: {
      stdout: JSON.stringify({ ok: true, result: { agents: [] } }),
    },
    [JSON.stringify(["bot", "list", "--json"])]: {
      stdout: JSON.stringify({ ok: true, result: { bots: options.botExists === false ? [] : bots } }),
    },
    [JSON.stringify(["bot", "tools", "--bot", BOT_ID])]: toolAnswers,
    [JSON.stringify(["bot", "tools", "add", botToolCommand(stablePath, teamCopyPath), "--name", "agent-profiles", "--bot", BOT_ID])]: {
      stdout: "",
    },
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

  return {
    teamPath,
    botsDir,
    botDir,
    soulPath: join(botDir, "SOUL.md"),
    skillPath: join(botDir, "skills", "dispatch", "SKILL.md"),
    loopSkillPath: join(botDir, "skills", "agent-profiles-team-loop", "SKILL.md"),
    teamCopyPath,
    stablePath,
    home: cli.home,
    async ask(input) {
      const request = orca.requests.get(BOT_INSTALL_REQUEST);
      if (request === undefined) throw new Error("the worker did not register the bot install request");
      return (await request(input)) as BotInstallAnswer;
    },
    calls: () => cli.calls(),
    dispose() {
      cli.dispose();
      tree.remove();
    },
  };
}

test("the owner previews bot files before SOUL, skill, team and tool installation", async () => {
  const subject = await world();
  try {
    writeFileSync(subject.soulPath, "Existing bot instructions.\n");
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    assert.equal(preview.registerTool, true);
    assert.deepEqual(preview.files.map((file) => file.path), [subject.soulPath, subject.skillPath, subject.loopSkillPath, subject.teamCopyPath]);
    assert.equal(preview.files[0]?.before, "Existing bot instructions.\n");
    assert.equal(preview.files[0]?.after, "Choose the right member and explain the handoff.");
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Existing bot instructions.\n", "preview does not modify the bot");

    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.deepEqual(installed, {
      state: "installed",
      bot: BOT_ID,
      files: [
        { path: subject.soulPath, wrote: true },
        { path: subject.skillPath, wrote: true },
        { path: subject.loopSkillPath, wrote: true },
        { path: subject.teamCopyPath, wrote: true },
      ],
      registeredTool: true,
    });
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Choose the right member and explain the handoff.");
    assert.ok(readFileSync(subject.skillPath, "utf8").includes("Dispatch guidance."));
    assert.ok(readFileSync(subject.loopSkillPath, "utf8").includes("name: agent-profiles-team-loop"), "the bot folder gains the team loop skill beside the dispatch skill");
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
      const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
      assert.equal(preview.state, "preview", `${preset.id} can be previewed`);
      if (preview.state !== "preview") continue;
      assert.deepEqual(
        preview.files.map((file) => file.path),
        [subject.soulPath, subject.skillPath, subject.loopSkillPath, subject.teamCopyPath],
        `${preset.id} stays within the four-file install contract`,
      );
      assert.equal(preview.files[0]?.after, instructions, `${preset.id} previews the preset lead prompt as SOUL.md`);

      const installed = await subject.ask({
        action: "install",
        previewHash: preview.previewHash,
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

test("an install preview names every pi member left without a model and writes nothing", async () => {
  const subject = await world({ team: piModelGapTeam() });
  try {
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "refused");
    if (preview.state !== "refused") return;
    assert.match(preview.reason, /^3 members with agent pi have no model:/, "the refusal counts the members it is refusing over");
    for (const named of ["Archivist", "Librarian", "Verifier"]) {
      assert.ok(preview.reason.includes(`"${named}"`), `the refusal names ${named}, which is switched off or holds no model`);
    }
    for (const other of ["Engineer", "Researcher", "Reviewer"]) {
      assert.ok(!preview.reason.includes(other), `the refusal leaves ${other} out: it has a model, or runs another agent, or reaches a fallback`);
    }
    assert.ok(preview.reason.includes("Members tab"), "the refusal says where a model is chosen");
    assert.ok(preview.reason.includes("save the team"), "and that the file is saved before installing again");
    assert.equal(existsSync(join(subject.botDir, "teams")), false, "the refusal made no team folder");
    assert.equal(existsSync(subject.soulPath), false, "and no lead prompt");
    assert.equal(existsSync(subject.skillPath), false, "and no dispatch skill");
    assert.equal(subject.calls().some((call) => call.args[0] === "bot"), false, "Orca was never asked about bots");
  } finally {
    subject.dispose();
  }
});

test("the owner chooses the missing models and the same team then previews and installs", async () => {
  const subject = await world({ team: piModelGapTeam() });
  try {
    const blocked = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(blocked.state, "refused", "the roster starts out refused");

    // The owner's fix, written to the file the panel holds: a placeholder model on each
    // pi member that has none, which is what the refusal sends them to the Members tab for.
    const fixed = JSON.parse(readFileSync(subject.teamPath, "utf8")) as TeamFile;
    for (const member of fixed.members) {
      if (member.agent === "pi" && (member.model ?? "").trim() === "") member.model = "local-model";
    }
    writeFileSync(subject.teamPath, `${JSON.stringify(fixed, null, 2)}\n`);
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview", "a model on each pi member clears the refusal");
    if (preview.state !== "preview") return;
    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", "and the confirmed install goes through as it did before the rule");
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"), "the installed file is the one on disk");
  } finally {
    subject.dispose();
  }
});

test("preview and install accept a member left wholly unchosen", async () => {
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
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview", "the wholly unchosen members are not the pi rule's to refuse");
    if (preview.state !== "preview") return;
    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", "the blank members install with the team");
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"), "the installed file keeps the blanks it was saved with");
  } finally {
    subject.dispose();
  }
});

test("install refuses a pi member whose model was taken away after the preview", async () => {
  const subject = await world({ team: piModelChosenTeam() });
  try {
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    const opened = JSON.parse(readFileSync(subject.teamPath, "utf8")) as TeamFile;
    const [engineer] = opened.members;
    if (engineer === undefined) throw new Error("the fixture team has no first member");
    delete engineer.model;
    writeFileSync(subject.teamPath, `${JSON.stringify(opened, null, 2)}\n`);

    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "refused", "the confirmation asks the model question before it compares the preview");
    if (installed.state !== "refused") return;
    assert.ok(installed.reason.includes('"Engineer"'), "the refusal names the member that lost its model");
    assert.equal(existsSync(join(subject.botDir, "teams")), false, "nothing was written");
    assert.equal(existsSync(subject.skillPath), false, "neither was a skill");
    assert.equal(subject.calls().some((call) => call.args[2] === "add"), false, "and no tool was registered");
  } finally {
    subject.dispose();
  }
});

test("a lead whose dispatch skill is off is handed neither of the two skills a lead reads", async () => {
  const subject = await world({ dispatchSkill: false });
  try {
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    assert.deepEqual(
      preview.files.map((file) => file.path),
      [subject.soulPath, subject.teamCopyPath],
      "the one flag covers both skills a lead reads, so the preview lists neither",
    );
    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed");
    assert.equal(existsSync(subject.skillPath), false, "the dispatch skill was not written");
    assert.equal(existsSync(subject.loopSkillPath), false, "and neither was the team loop skill beside it");
  } finally {
    subject.dispose();
  }
});

test("a bot file changed after preview requires a new owner confirmation", async () => {
  const subject = await world();
  try {
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    writeFileSync(subject.soulPath, "Changed outside the panel.\n");

    const result = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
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
      [subject.teamCopyPath, teamText],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }

    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    assert.ok(preview.files.every((file) => file.unchanged));
    assert.equal(preview.registerTool, false);

    const result = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.deepEqual(result, {
      state: "installed",
      bot: BOT_ID,
      files: [
        { path: subject.soulPath, wrote: false },
        { path: subject.skillPath, wrote: false },
        { path: subject.loopSkillPath, wrote: false },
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
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    assert.ok(!preview.files.some((file) => file.path === subject.soulPath));

    const result = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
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
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "refused", `a team with no bot chosen was previewed anyway: ${JSON.stringify(preview)}`);
    if (preview.state !== "refused") return;
    assert.match(preview.reason, /no lead bot/i, "the refusal says what is missing");
    assert.ok(preview.reason.includes("Team tab"), "and where the bot is chosen");
    assert.ok(preview.reason.includes("save the team"), "and that the file is saved before installing again");
    assert.ok(!/Error|undefined|\[object/.test(preview.reason), `the reason is one plain sentence: ${preview.reason}`);
    assert.equal(existsSync(subject.soulPath), false, "no lead prompt was written");
    assert.equal(existsSync(subject.skillPath), false, "no dispatch skill was written");
    assert.equal(existsSync(subject.loopSkillPath), false, "no team loop skill was written");
    assert.equal(existsSync(subject.teamCopyPath), false, "no team copy was written");
    assert.equal(existsSync(join(subject.botDir, "teams")), false, "and no team folder was made");

    // The press that confirms a preview has no preview to confirm, and it writes nothing either.
    const installed = await subject.ask({ action: "install", previewHash: "0".repeat(64), target: { path: subject.teamPath } });
    assert.equal(installed.state, "refused", `a confirmed install went ahead with no bot: ${JSON.stringify(installed)}`);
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
    const result = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(result.state, "missingBot");
    assert.ok(result.reason.includes(BOT_ID), "the refusal quotes the id the file carries");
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
    const result = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(result.state, "missingBot");
    assert.match(result.reason, /Set the lead's bot to the id of a bot that exists/);
    assert.ok(result.reason.includes("orca-ide bot list"), "the refusal says where the real id is read");
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools"));
    assert.equal(existsSync(join(subject.botsDir, "lead")), false, "no folder is made for the placeholder");
  } finally {
    subject.dispose();
  }
});

test("a listed bot whose id stands in no bot.json is refused and writes nothing", async () => {
  const subject = await world({ folders: "noId" });
  try {
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "refused");
    assert.ok(preview.state === "refused" && preview.reason.includes(BOT_NAME), "the refusal names the bot as Orca lists it");
    assert.ok(preview.state === "refused" && preview.reason.includes(BOT_ID), "and quotes the id it searched for");
    const installed = await subject.ask({ action: "install", previewHash: "anything", target: { path: subject.teamPath } });
    assert.equal(installed.state, "refused", "install refuses from the same reading, without writing");
    assert.equal(existsSync(subject.soulPath), false);
    assert.equal(existsSync(join(subject.botDir, "teams")), false);
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools"));
  } finally {
    subject.dispose();
  }
});

test("two bot folders claiming one id are refused", async () => {
  const subject = await world({ folders: "duplicate" });
  try {
    const result = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(result.state, "refused");
    assert.ok(result.state === "refused" && result.reason.includes(BOT_NAME), "the refusal names the bot the owner sees");
    assert.ok(
      result.state === "refused" && result.reason.includes(join(subject.botsDir, BOT_FOLDER)),
      "the refusal lists both folders so the owner can tell them apart",
    );
    assert.ok(result.state === "refused" && result.reason.includes(join(subject.botsDir, "my-lead-copy")));
    assert.equal(existsSync(subject.soulPath), false, "nothing is written into either folder");
  } finally {
    subject.dispose();
  }
});

test("a corrupt bot.json in another bot folder does not stop the install", async () => {
  const subject = await world({ folders: "corruptOther" });
  try {
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview", "an unreadable bot.json next door says nothing about this bot's folder");
    if (preview.state !== "preview") return;
    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed");
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Choose the right member and explain the handoff.");
  } finally {
    subject.dispose();
  }
});

test("plugin check does not query or change a bot", async () => {
  const subject = await world({ pluginCheck: true });
  try {
    const result = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(result.state, "refused");
    assert.equal(subject.calls().length, 0);
    assert.equal(readFileSync(subject.teamPath, "utf8").includes("Choose the right member"), true);
  } finally {
    subject.dispose();
  }
});

test("Install writes the team loop skill into the bot's own skills folder and into neither home skills root", async () => {
  // Orca loads a bot's skills from the bot's own folder, so that folder is the only place this
  // plugin writes the team loop skill. A copy under `~/.agents/skills` or `~/.claude/skills` would
  // be guidance no lead reads, kept alive by an activation nobody asked for. The other two skills
  // keep the homes they have always had.
  const subject = await world();
  try {
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.equal(installed.state, "installed", JSON.stringify(installed));
    assert.ok(
      readFileSync(subject.loopSkillPath, "utf8").includes("name: agent-profiles-team-loop"),
      `the bot's own folder holds the skill the lead follows, at ${subject.loopSkillPath}`,
    );
    for (const folder of [
      join(subject.home, ".agents", "skills", "agent-profiles-team-loop"),
      join(subject.home, ".claude", "skills", "agent-profiles-team-loop"),
    ]) {
      assert.equal(existsSync(folder), false, `no team loop skill stands in the home at ${folder}`);
    }
    assert.ok(existsSync(join(subject.home, ".agents", "skills", "agent-profiles-team", "SKILL.md")), "the editing skill still installs at the shared root");
    assert.ok(existsSync(join(subject.home, ".agents", "skills", "agent-profiles-dispatch", "SKILL.md")), "the dispatch skill still installs at the shared root");
    assert.ok(existsSync(join(subject.home, ".claude", "skills", "agent-profiles-dispatch", "SKILL.md")), "and the dispatch skill still has the copy a lead on claude reads");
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
    const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(preview.state, "preview");
    if (preview.state !== "preview") return;
    assert.deepEqual(
      preview.files.map((entry) => entry.path),
      [subject.soulPath, subject.skillPath, subject.loopSkillPath, subject.teamCopyPath],
      "an absent flag plans the same files as the flag being on",
    );
    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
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
  const subject = await world({ toolExists: true, toolListCalls: 4 });
  try {
    const first = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(first.state, "preview");
    if (first.state !== "preview") return;
    const firstInstall = await subject.ask({ action: "install", previewHash: first.previewHash, target: { path: subject.teamPath } });
    assert.equal(firstInstall.state, "installed", JSON.stringify(firstInstall));
    assert.equal(existsSync(subject.loopSkillPath), true, "the first install wrote the team loop skill");
    const mtime = statSync(subject.loopSkillPath).mtimeMs;
    const second = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(second.state, "preview");
    if (second.state !== "preview") return;
    assert.ok(second.files.every((entry) => entry.unchanged), `the second preview plans no write: ${JSON.stringify(second.files)}`);
    const again = await subject.ask({ action: "install", previewHash: second.previewHash, target: { path: subject.teamPath } });
    assert.deepEqual(again, {
      state: "installed",
      bot: BOT_ID,
      files: [
        { path: subject.soulPath, wrote: false },
        { path: subject.skillPath, wrote: false },
        { path: subject.loopSkillPath, wrote: false },
        { path: subject.teamCopyPath, wrote: false },
      ],
      registeredTool: false,
    });
    assert.equal(statSync(subject.loopSkillPath).mtimeMs, mtime, "the team loop skill was not rewritten in place");
  } finally {
    subject.dispose();
  }
});
