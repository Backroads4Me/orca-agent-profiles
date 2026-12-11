import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const BOT = "lead-bot";

type World = {
  teamPath: string;
  soulPath: string;
  skillPath: string;
  teamCopyPath: string;
  stablePath: string;
  ask(input: BotInstallInput): Promise<BotInstallAnswer>;
  calls(): ReturnType<ReturnType<typeof fakeCli>["calls"]>;
  dispose(): void;
};

async function world(options: {
  botExists?: boolean;
  toolExists?: boolean;
  pluginCheck?: boolean;
  instructions?: boolean;
  team?: TeamFile;
} = {}): Promise<World> {
  const tree = tempTree("agent-profiles-bot-install-");
  const cli = fakeCli();
  const roots: PathRoots = { home: cli.home, orcaRoot: join(cli.home, ".orca") };
  const botDir = join(roots.orcaRoot, "bots", BOT);
  if (options.botExists !== false) mkdirSync(botDir, { recursive: true });

  const parsed = options.team === undefined ? JSON.parse(validTeamText()) as TeamFile : structuredClone(options.team);
  parsed.lead.bot = BOT;
  if (options.instructions === false) delete parsed.lead.instructions;
  else if (options.team === undefined) parsed.lead.instructions = "Choose the right member and explain the handoff.";
  parsed.lead.dispatchSkill = true;
  const teamText = `${JSON.stringify(parsed, null, 2)}\n`;
  const teamPath = tree.write("team.team.json", teamText);
  const teamCopyPath = join(botDir, "teams", `${teamFileName(parsed.team.name)}`);
  const stablePath = stableServerPath(roots);
  const toolAnswers = options.toolExists
    ? [{ stdout: `${"agent-profiles"}\n` }, { stdout: `${"agent-profiles"}\n` }, { stdout: `${"agent-profiles"}\n` }]
    : [{ stdout: "No tools\n" }, { stdout: "No tools\n" }, { stdout: "agent-profiles\n" }];
  cli.setAnswers("orca-ide", {
    [JSON.stringify(["agent", "installed", "--json"])]: {
      stdout: JSON.stringify({ ok: true, result: { agents: [] } }),
    },
    [JSON.stringify(["bot", "list", "--json"])]: {
      stdout: JSON.stringify({ ok: true, result: { bots: options.botExists === false ? [] : [{ name: BOT }] } }),
    },
    [JSON.stringify(["bot", "tools", "--bot", BOT])]: toolAnswers,
    [JSON.stringify(["bot", "tools", "add", botToolCommand(stablePath, teamCopyPath), "--name", "agent-profiles", "--bot", BOT])]: {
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
    soulPath: join(botDir, "SOUL.md"),
    skillPath: join(botDir, "skills", "dispatch", "SKILL.md"),
    teamCopyPath,
    stablePath,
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
    assert.deepEqual(preview.files.map((file) => file.path), [subject.soulPath, subject.skillPath, subject.teamCopyPath]);
    assert.equal(preview.files[0]?.before, "Existing bot instructions.\n");
    assert.equal(preview.files[0]?.after, "Choose the right member and explain the handoff.");
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Existing bot instructions.\n", "preview does not modify the bot");

    const installed = await subject.ask({ action: "install", previewHash: preview.previewHash, target: { path: subject.teamPath } });
    assert.deepEqual(installed, {
      state: "installed",
      bot: BOT,
      files: [
        { path: subject.soulPath, wrote: true },
        { path: subject.skillPath, wrote: true },
        { path: subject.teamCopyPath, wrote: true },
      ],
      registeredTool: true,
    });
    assert.equal(readFileSync(subject.soulPath, "utf8"), "Choose the right member and explain the handoff.");
    assert.ok(readFileSync(subject.skillPath, "utf8").includes("Dispatch guidance."));
    assert.equal(readFileSync(subject.teamCopyPath, "utf8"), readFileSync(subject.teamPath, "utf8"));
    assert.ok(subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add"));
  } finally {
    subject.dispose();
  }
});

test("both bundled presets install their lead instructions into a blank bot", async () => {
  for (const preset of PRESETS) {
    const instructions = preset.team.lead.instructions;
    assert.ok(instructions, `${preset.id} gives the lead instructions`);
    const subject = await world({ team: preset.team });
    try {
      const preview = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
      assert.equal(preview.state, "preview", `${preset.id} can be previewed`);
      if (preview.state !== "preview") continue;
      assert.deepEqual(
        preview.files.map((file) => file.path),
        [subject.soulPath, subject.skillPath, subject.teamCopyPath],
        `${preset.id} stays within the three-file install contract`,
      );
      assert.equal(preview.files[0]?.after, instructions, `${preset.id} previews the preset lead prompt as SOUL.md`);

      const installed = await subject.ask({
        action: "install",
        previewHash: preview.previewHash,
        target: { path: subject.teamPath },
      });
      assert.equal(installed.state, "installed", `${preset.id} installs`);
      assert.equal(readFileSync(subject.soulPath, "utf8"), instructions, `${preset.id} writes its lead prompt`);
      assert.ok(subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools" && call.args[2] === "add"));
    } finally {
      subject.dispose();
    }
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
    const skillText = `---\nname: agent-profiles-dispatch\n---\n\nDispatch guidance.\n`;
    for (const [path, content] of [
      [subject.soulPath, "Choose the right member and explain the handoff."],
      [subject.skillPath, skillText],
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
      bot: BOT,
      files: [
        { path: subject.soulPath, wrote: false },
        { path: subject.skillPath, wrote: false },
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

test("a missing lead bot is never created by the plugin", async () => {
  const subject = await world({ botExists: false });
  try {
    const result = await subject.ask({ action: "preview", target: { path: subject.teamPath } });
    assert.equal(result.state, "missingBot");
    assert.ok(!subject.calls().some((call) => call.args[0] === "bot" && call.args[1] === "tools"));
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
