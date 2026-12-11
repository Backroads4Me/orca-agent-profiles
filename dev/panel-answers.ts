// The answers behind every screen `orca plugin check` prints.
//
// `dev/panel.check.ts` is this file's output. Run `node dev/panel-answers.ts` to read the fixture
// and `node dev/panel-answers.ts --write` to rewrite it, then `npm run build` so `dist/` carries
// the copy `plugin check` loads. `tests/panel-check-answers.test.ts` holds the file on disk to
// what the worker answers now, so a screen cannot quietly keep showing a field, a problem, or a
// status line the plugin stopped producing.
//
// Each scenario is one worker, one fixture tree, and the requests in the order the panel's own
// load sends them - the read of the file, then the writes a press can send, then what the screen
// re-reads afterwards. Nothing here chooses what a screen says: the answers come out of the
// handlers in `src/worker/main.ts` reading the files in `dev/fixtures.ts`, through the same
// stand-in host the worker suites drive.
//
// The tree is a fresh temp directory, and every string in an answer that names it is rewritten to
// `PANEL_CHECK_DIR` on the way out, so a printed screen says the same thing on every machine and
// carries no real home directory into the repository.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  PANEL_CHECK_DIR,
  PANEL_CHECK_SAVE_EDIT,
  PANEL_CHECK_TEAM_FILE,
  panelCheckNonUtf8Bytes,
  panelCheckTeamText,
  panelCheckTwoProblemsText,
  tempTree,
  type TempTree,
} from "./fixtures.ts";
import { mockOrca, type MockOrca } from "./worker-host.ts";
import { fakeCli, type FakeCli } from "./fake-cli.ts";
import { CHECK_MEMBERS_SCREEN, CHECK_NEW_TEAM_SCREEN, CHECK_SCREEN_KEY } from "../src/panel/check-screen.ts";
import { applyEdit, fieldsFor } from "../src/panel/team-form.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";
import { nodeReadFs } from "../src/shared/team-target.ts";
import {
  AGENT_CHOICES_REQUEST,
  BIND_COMMAND_REQUEST,
  BOT_CHOICES_REQUEST,
  BOT_INSTALL_REQUEST,
  CREATE_TEAM_REQUEST,
  NEW_TEAM_PREVIEW_REQUEST,
  PANEL_REQUESTS,
  RECHECK_REQUEST,
  SAVE_DOCUMENT_REQUEST,
  STATUS_REQUEST,
  TEAM_DOCUMENT_REQUEST,
  TEAM_LIST_REQUEST,
  TEAM_STATUS_REQUEST,
  type AgentChoices,
  type BindCommandAnswer,
  type BotChoices,
  type BotInstallAnswer,
  type NewTeamPreview,
  type PanelRequestName,
  type SetMemberResult,
  type TeamAnswer,
  type TeamDocumentAnswer,
  type TeamList,
  type WorkerStatus,
} from "../src/shared/protocol.ts";

/** The file a screen is drawn from. */
type Fixture = "no-file" | "team" | "two-problems" | "not-text";

/** One screen: every answer to every request the panel makes. */
export type PanelCheckScreen = {
  requests: Record<PanelRequestName, unknown>;
  /** Set when the screen is one a press normally reaches: what the mount's storage holds first. */
  storage?: Record<string, unknown>;
};

/** One row of the table the check prints. */
type ScenarioSpec = {
  /** The name `orca plugin check` lists, and the first words of the printed screen. */
  name: string;
  /** The comment the generated fixture carries above the scenario. */
  comment: string;
  /** The file the worker reads for this screen. */
  fixture: Fixture;
  /** The press the screen is drawn after, when it is drawn after one. */
  pressed?: "save";
  /** The screen a press normally opens, which the mount is told to open instead. */
  section?: "new-team" | "members";
};

/**
 * The screens the check prints. Three of them are the ones the redesign is built around - a roster
 * of two, the new-team box open, and the screen a save leaves behind - beside the file with two
 * problems and the three states the panel has always been drawn in: no file at all, a file the
 * rules refused, and a file whose bytes are no text.
 */
const SCENARIOS: readonly ScenarioSpec[] = [
  {
    name: "no team file",
    comment: "The walk found nothing: the empty state, and no claim of a team anywhere on the screen.",
    fixture: "no-file",
  },
  {
    name: "plain team",
    comment: "A file that reads, with two members: the fields, the roster of two, and the two lines that bind the lead.",
    fixture: "team",
  },
  {
    name: "members tab, second member",
    comment: "The roster with the second member picked out of it: the list, and that one member's editor below it.",
    fixture: "team",
    section: "members",
  },
  {
    name: "team without a document",
    comment: "The same team in bytes no text editor can hold: no field is drawn, and the worker's reason is.",
    fixture: "not-text",
  },
  {
    name: "two problems",
    comment: "A file the shape rules refused, with the two entries they raised listed on it.",
    fixture: "two-problems",
  },
  {
    name: "new team open",
    comment: "The new-team box open over the file on screen, with the preset the worker has on offer.",
    fixture: "team",
    section: "new-team",
  },
  {
    name: "after a save",
    comment: "The screen a press of Save leaves: the file holds the edit, and the fields and the bind line were read back from it.",
    fixture: "team",
    pressed: "save",
  },
];

/** Put the fixture's file where the worker's own search reaches it. */
function writeFixture(tree: TempTree, fixture: Fixture): void {
  if (fixture === "no-file") return;
  if (fixture === "two-problems") {
    tree.write(PANEL_CHECK_TEAM_FILE, panelCheckTwoProblemsText());
    return;
  }
  if (fixture === "not-text") {
    tree.write(PANEL_CHECK_TEAM_FILE, panelCheckNonUtf8Bytes());
    return;
  }
  tree.write(PANEL_CHECK_TEAM_FILE, panelCheckTeamText());
}

/**
 * An ordinary session over the fixture tree: the real filesystem inside a temp directory the tree
 * owns, and no plugin-check guard, so the check installs its stable copy and the bind command the
 * screen hands over is the one a real check hands over. The guard reads the env this worker is
 * handed rather than the process's, so what is guarded is what this file asks for.
 *
 * The host this worker stands on is the fake one: the installed-agent list, the model
 * listings and the `--help` efforts all answer through the stand-in executables of
 * `dev/fake-cli.ts`, so the printed screens carry host facts without ever asking this
 * machine's `orca-ide`, `pi`, `agy` or `claude`.
 */
function depsFor(tree: TempTree, cli: FakeCli): WorkerDeps {
  return {
    env: {
      HOME: tree.dir,
      PATH: cli.env["PATH"],
      ORCA_CLI_COMMAND: join(cli.dir, "orca-ide"),
    },
    cwd: tree.dir,
    // A directory of the plugin's own that holds nothing, so the `team.json` beside the running
    // file stays out of the answer and the search lands on the fixture.
    selfDir: join(tree.dir, "plugin-self"),
    roots: { home: tree.dir, orcaRoot: join(tree.dir, ".orca") },
    readFs: nodeReadFs,
    writeFs: nodeWriteFs,
    serverBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the stable server\");\n"),
    skillBytes: (name) =>
      new TextEncoder().encode(`---\nname: ${name}\ndescription: The guidance a session reads.\n---\n\nthe skill text\n`),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
    probe: async () => ({ ok: true, protocolVersion: "2024-11-05", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: tree.dir, hostName: "testhost", userName: "tester", unavailable: [] }),
  };
}

/** Deliver one request to the handler this worker registered, and wait for its answer. */
async function ask<Answer>(orca: MockOrca, name: PanelRequestName, input: unknown): Promise<Answer> {
  const handler = orca.requests.get(name);
  if (handler === undefined) throw new Error(`the worker registers no handler for ${name}`);
  // SAFETY: the worker registers one handler per request name and `WORKER_REQUESTS` pairs each
  // name with its input and output, so the caller's `Answer` is the answer that handler returns.
  return (await handler(input)) as Answer;
}

/** The tree's own path is a fact about the machine running this, so no answer keeps it. */
function printedFrom<T>(value: T, treeDir: string): T {
  // Every answer crosses the panel's wire as JSON, so a round trip reaches every string in it.
  const printed = JSON.parse(JSON.stringify(value), (_key: string, held: unknown) =>
    typeof held === "string" ? held.replaceAll(treeDir, PANEL_CHECK_DIR) : held,
  );
  return printed as T;
}

/**
 * The host the check's workers stand on. Three installed agents, a pi table with a
 * thinking column, an agy listing with its progress line and folded effort suffixes,
 * and the three `--help` outputs that name the effort levels. These are the shapes of
 * the real binaries; the binaries themselves are never asked.
 */
function fakeHostCli(): FakeCli {
  return fakeCli({
    "orca-ide": {
      [JSON.stringify(["agent", "installed", "--json"])]: {
        stdout: JSON.stringify({
          ok: true,
          result: { agents: [{ id: "pi" }, { id: "antigravity" }, { id: "claude" }] },
        }),
      },
      // The owner's bots, as `orca-ide bot list --json` reports them: the id the team file holds
      // in `lead.bot`, and the name the owner typed for it. The fixture's lead is one of them, so
      // the printed screens name that bot rather than marking it as one Orca does not have.
      [JSON.stringify(["bot", "list", "--json"])]: {
        stdout: JSON.stringify({
          ok: true,
          result: {
            bots: [
              { id: "lead-bot", name: "Lead bot", agent: "pi", paused: false, linked: false, specialty: "", chats: [] },
              { id: "9f2c4d81-7ab6-4c03-9d15-2e6b0a4f7c13", name: "Second bot", agent: "pi", paused: true, linked: false, specialty: "", chats: [] },
            ],
          },
        }),
      },
    },
    pi: {
      [JSON.stringify(["--list-models"])]: {
        stdout: "provider   model      context  max-out  thinking  images\ntestllm    one        8K       4K       yes       yes\ntinyllm    tiny-7b    4K       2K       no        no\n",
      },
      [JSON.stringify(["--help"])]: {
        stdout: "Usage: pi [options]\n  --model <pattern>    Model pattern or ID\n  --thinking <level>   Set thinking level: off, minimal, low, medium, high, xhigh, max\n",
      },
    },
    agy: {
      [JSON.stringify(["models"])]: {
        stdout: "Fetching available models...\nhosted-one\tHosted One\nhosted-one-high\tHosted One, high effort\nbare-hosted\tBare Hosted\n",
      },
      [JSON.stringify(["--help"])]: {
        stdout: "Usage: agy [flags]\n  --effort                        Reasoning effort for the current CLI session (low|medium|high|xhigh|max)\n  --model                         Model for the current CLI session\n",
      },
    },
    claude: {
      [JSON.stringify(["--help"])]: {
        stdout: "Usage: claude [options]\n  --effort <level>          Effort level for the current session\n                            (low, medium, high, xhigh, max)\n  --model <model>           Model for the current session\n",
      },
    },
  });
}
/**
 * The answers one screen is drawn from, taken from one worker over one fixture tree in the order
 * the panel asks: the requests its load sends together, then the three a press of Install sends -
 * the confirm of what the screen holds, the save of those bytes, and the document and bind line it
 * asks again once they are on disk.
 */

async function screenFor(spec: ScenarioSpec): Promise<PanelCheckScreen> {
  const tree = tempTree("agent-profiles-panel-check-");
  const cli = fakeHostCli();
  try {
    writeFixture(tree, spec.fixture);
    const orca = mockOrca();
    const handle = activateWorker(orca.api, depsFor(tree, cli));
    // The check activation runs is the one the status bar shows; every answer below is asked after
    // it has finished, so nothing on the screen is the half-finished reading of a starting worker.
    await handle.refresh();

    const status = await ask<WorkerStatus>(orca, STATUS_REQUEST, undefined);
    const listing = await ask<TeamList>(orca, TEAM_LIST_REQUEST, undefined);
    const team = await ask<TeamAnswer>(orca, TEAM_STATUS_REQUEST, undefined);
    const document = await ask<TeamDocumentAnswer>(orca, TEAM_DOCUMENT_REQUEST, undefined);
    const bind = await ask<BindCommandAnswer>(orca, BIND_COMMAND_REQUEST, undefined);
    const botInstall = await ask<BotInstallAnswer>(orca, BOT_INSTALL_REQUEST, { action: "confirm" });
    const preview = await ask<NewTeamPreview>(orca, NEW_TEAM_PREVIEW_REQUEST, undefined);
    const recheck = await ask<WorkerStatus>(orca, RECHECK_REQUEST, undefined);
    const choices = await ask<AgentChoices>(orca, AGENT_CHOICES_REQUEST, undefined);
    const bots = await ask<BotChoices>(orca, BOT_CHOICES_REQUEST, undefined);

    // The two requests a press sends. A screen that was not drawn by that press still carries an
    // answer the worker really gives: the file's own bytes handed back earn `unchanged`, and a
    // create with nothing typed in its box earns the worker's own refusal. Neither invents a write.
    const preset = preview.presets[0];
    if (preset === undefined) throw new Error("the worker offered no preset to name in the create");
    const unchanged: SetMemberResult =
      document.state === "document"
        ? await ask<SetMemberResult>(orca, SAVE_DOCUMENT_REQUEST, { baseHash: document.hash, doc: JSON.parse(document.text) as unknown })
        : await ask<SetMemberResult>(orca, SAVE_DOCUMENT_REQUEST, undefined);
    const declinedCreate = await ask<SetMemberResult>(orca, CREATE_TEAM_REQUEST, {
      presetId: preset.id,
      target: { path: "   " },
    });

    const requests: Record<PanelRequestName, unknown> = {
      [STATUS_REQUEST]: status,
      [TEAM_LIST_REQUEST]: listing,
      [TEAM_STATUS_REQUEST]: team,
      [TEAM_DOCUMENT_REQUEST]: document,
      [BIND_COMMAND_REQUEST]: bind,
      [BOT_INSTALL_REQUEST]: botInstall,
      [AGENT_CHOICES_REQUEST]: choices,
      [BOT_CHOICES_REQUEST]: bots,
      [NEW_TEAM_PREVIEW_REQUEST]: preview,
      [RECHECK_REQUEST]: recheck,
      [SAVE_DOCUMENT_REQUEST]: unchanged,
      [CREATE_TEAM_REQUEST]: declinedCreate,
    };

    if (spec.pressed === "save") {
      if (document.state !== "document") throw new Error(`the ${spec.name} screen saves a file with no document to edit`);
      const doc = JSON.parse(document.text) as Record<string, unknown>;
      const field = fieldsFor(doc).find((each) => each.path === PANEL_CHECK_SAVE_EDIT.path);
      if (field === undefined) throw new Error(`the form draws no control for ${PANEL_CHECK_SAVE_EDIT.path}`);
      applyEdit(doc, field, PANEL_CHECK_SAVE_EDIT.value);
      // The press, in the order the panel makes it. The confirm is asked about the edits while the
      // screen still holds them, which is the one moment it can speak of them; the save then puts
      // those bytes on disk, and the document and the bind line are asked again because they changed.
      requests[BOT_INSTALL_REQUEST] = await ask<BotInstallAnswer>(orca, BOT_INSTALL_REQUEST, { action: "confirm", doc, baseHash: document.hash });
      requests[SAVE_DOCUMENT_REQUEST] = await ask<SetMemberResult>(orca, SAVE_DOCUMENT_REQUEST, { baseHash: document.hash, doc });
      requests[TEAM_DOCUMENT_REQUEST] = await ask<TeamDocumentAnswer>(orca, TEAM_DOCUMENT_REQUEST, undefined);
      requests[BIND_COMMAND_REQUEST] = await ask<BindCommandAnswer>(orca, BIND_COMMAND_REQUEST, undefined);
    }

    const screen: PanelCheckScreen = { requests: printedFrom(requests, tree.dir) };
    if (spec.section === "new-team") {
      screen.storage = { [CHECK_SCREEN_KEY]: CHECK_NEW_TEAM_SCREEN };
    } else if (spec.section === "members") {
      screen.storage = { [CHECK_SCREEN_KEY]: CHECK_MEMBERS_SCREEN };
    }
    return screen;
  } finally {
    cli.dispose();
    tree.remove();
  }
}

/** The count the `two problems` screen's name claims: what the worker counted against that file. */
export async function panelCheckProblemCount(name: string): Promise<number> {
  const spec = SCENARIOS.find((each) => each.name === name);
  if (spec === undefined) throw new Error(`no check scenario is named ${name}`);
  return ((await screenFor(spec)).requests[STATUS_REQUEST] as WorkerStatus).problems.length;
}

/** Every screen, in the order the check prints them. */
export async function panelCheckScreens(): Promise<Record<string, PanelCheckScreen>> {
  const screens: Record<string, PanelCheckScreen> = {};
  for (const spec of SCENARIOS) screens[spec.name] = await screenFor(spec);
  return screens;
}

// ---------------------------------------------------------------------------
// The fixture's own text.
// ---------------------------------------------------------------------------

/** The wire type each answer is checked against in the generated file. */
const ANSWER_TYPE: Record<PanelRequestName, string> = {
  [STATUS_REQUEST]: "WorkerStatus",
  [TEAM_LIST_REQUEST]: "TeamList",
  [TEAM_STATUS_REQUEST]: "TeamAnswer",
  [TEAM_DOCUMENT_REQUEST]: "TeamDocumentAnswer",
  [SAVE_DOCUMENT_REQUEST]: "SetMemberResult",
  [RECHECK_REQUEST]: "WorkerStatus",
  [NEW_TEAM_PREVIEW_REQUEST]: "NewTeamPreview",
  [CREATE_TEAM_REQUEST]: "SetMemberResult",
  [BIND_COMMAND_REQUEST]: "BindCommandAnswer",
  [BOT_INSTALL_REQUEST]: "BotInstallAnswer",
  [AGENT_CHOICES_REQUEST]: "AgentChoices",
  [BOT_CHOICES_REQUEST]: "BotChoices",
};

/** The const each request's answer is held under, named for the file it was read from. */
const ANSWER_CONST: Record<PanelRequestName, string> = {
  [STATUS_REQUEST]: "STATUS",
  [TEAM_LIST_REQUEST]: "LISTING",
  [TEAM_STATUS_REQUEST]: "TEAM_ANSWER",
  [TEAM_DOCUMENT_REQUEST]: "DOCUMENT",
  [SAVE_DOCUMENT_REQUEST]: "SAVE",
  [RECHECK_REQUEST]: "RECHECK",
  [NEW_TEAM_PREVIEW_REQUEST]: "PREVIEW",
  [CREATE_TEAM_REQUEST]: "CREATE",
  [BIND_COMMAND_REQUEST]: "BIND",
  [BOT_INSTALL_REQUEST]: "BOT_INSTALL",
  [AGENT_CHOICES_REQUEST]: "CHOICES",
  [BOT_CHOICES_REQUEST]: "BOT_CHOICES",
};
/** What the file behind a scenario is called, in the names of its answers. */
const FIXTURE_NAME: Record<Fixture, string> = {
  "no-file": "ABSENT",
  team: "HEALTHY",
  "not-text": "NO_TEXT",
  "two-problems": "REFUSED",
};

/** A value's source: two-space nesting, with a leaf short enough to read at once kept on one line. */
function source(value: unknown, depth: number): string {
  const compact = JSON.stringify(value);
  if (compact === undefined) return "null";
  if (compact.length <= 96 || typeof value !== "object" || value === null) return compact;
  const pad = "  ".repeat(depth);
  if (Array.isArray(value)) {
    const rows = value.map((entry) => `${pad}  ${source(entry, depth + 1)},`).join("\n");
    return `[\n${rows}\n${pad}]`;
  }
  const rows = Object.entries(value)
    .map(([key, held]) => `${pad}  ${JSON.stringify(key)}: ${source(held, depth + 1)},`)
    .join("\n");
  return `{\n${rows}\n${pad}}`;
}

/**
 * The answers every scenario shares, held once each under a name that says which file they came
 * from. Two screens drawn from one file hold one answer, and writing it out twice would be two
 * bytes that could disagree.
 */
function answerConsts(screens: Record<string, PanelCheckScreen>): { consts: string; uses: Map<string, string> } {
  // How many files one answer is the answer for: an answer more than one file earns is the
  // worker's reply to the same question, so its name carries no file.
  const served = new Map<string, Set<Fixture>>();
  for (const spec of SCENARIOS) {
    const screen = screens[spec.name] as PanelCheckScreen;
    for (const name of PANEL_REQUESTS) {
      const key = JSON.stringify(screen.requests[name]);
      const by = served.get(key) ?? new Set<Fixture>();
      by.add(spec.fixture);
      served.set(key, by);
    }
  }

  const uses = new Map<string, string>();
  const consts: string[] = [];
  for (const spec of SCENARIOS) {
    const screen = screens[spec.name] as PanelCheckScreen;
    for (const name of PANEL_REQUESTS) {
      const value = screen.requests[name];
      const key = JSON.stringify(value);
      if (uses.has(key)) continue;
      const own = (served.get(key)?.size ?? 0) > 1 ? "" : `_${FIXTURE_NAME[spec.fixture]}`;
      const rewritten = spec.pressed === "save" && (name === TEAM_DOCUMENT_REQUEST || name === BIND_COMMAND_REQUEST || name === SAVE_DOCUMENT_REQUEST);
      const identifier = `${ANSWER_CONST[name]}${own}${rewritten ? "_SAVED" : ""}`;
      uses.set(key, identifier);
      consts.push(`const ${identifier}: ${ANSWER_TYPE[name]} = ${source(value, 0)};`);
    }
  }
  return { consts: consts.join("\n"), uses };
}

/** One scenario: its comment, then a reference to each answer the worker gave it. */
function renderScenario(spec: ScenarioSpec, screen: PanelCheckScreen, uses: Map<string, string>): string {
  const answers = PANEL_REQUESTS.map((name) => {
    const identifier = uses.get(JSON.stringify(screen.requests[name])) as string;
    return `      ${JSON.stringify(name)}: ${identifier},`;
  }).join("\n");
  // The seed is written with the two names the panel reads, so a fixture that drifted from the
  // panel's own key stops compiling rather than drawing the closed screen forever.
  const asked = screen.storage?.[CHECK_SCREEN_KEY];
  const seedName =
    asked === undefined ? "" : asked === CHECK_NEW_TEAM_SCREEN ? "CHECK_NEW_TEAM_SCREEN" : asked === CHECK_MEMBERS_SCREEN ? "CHECK_MEMBERS_SCREEN" : "";
  if (asked !== undefined && seedName === "") {
    throw new Error(`the ${spec.name} screen seeds a value the panel never opens: ${String(asked)}`);
  }
  const seed = asked === undefined ? "" : `    storage: { [CHECK_SCREEN_KEY]: ${seedName} },\n`;
  return `  /** ${spec.comment} */\n  ${JSON.stringify(spec.name)}: {\n    requests: {\n${answers}\n    },\n${seed}  },`;
}

/** The header the generated fixture carries: what the file is, and how its answers came to be. */
const HEADER = `// The check fixture \`orca-ide plugin check\` renders the panel in. \`build.mjs\` copies this file
// to \`dist/panel.check.ts\`, the name the host looks for beside the panel entry the manifest
// names, and \`tests/panel.test.ts\` holds the copy byte-equal to this source.
//
// Each scenario is one rendering: the host mounts the panel against these mock worker answers,
// and a thrown render, a dropped prop or a refused host call fails the check. Every scenario
// answers every name in \`PANEL_REQUESTS\` - an unlisted name rejects, and the panel would draw a
// failure line instead of the screen the scenario is about.
//
// No answer here is written by hand. Each is what the worker's own handler answered for the
// fixture file behind that scenario, in \`dev/fixtures.ts\`, through the same stand-in host the
// worker suites drive: one worker over one temp tree per scenario, asked in the order the panel's
// load asks, with that tree's path rewritten to the printed directory. \`dev/panel-answers.ts\`
// writes this file, and \`tests/panel-check-answers.test.ts\` fails when these bytes and a fresh
// run of the worker disagree, so a screen that outlived the answer behind it is a failed suite
// rather than a picture of the plugin that stopped being true.`;

/** The whole fixture file, as it is written to `dev/panel.check.ts`. */
export async function renderPanelCheckFixture(): Promise<string> {
  const screens = await panelCheckScreens();
  const { consts, uses } = answerConsts(screens);
  const scenarios = SCENARIOS.map((spec) => renderScenario(spec, screens[spec.name] as PanelCheckScreen, uses)).join("\n");
  return `${HEADER}
import { defineCheck, type CheckScenario } from "orca/testing";
import type { PluginRequestOutput, PluginRequests } from "orca";
import type {
  AgentChoices,
  BindCommandAnswer,
  BotChoices,
  BotInstallAnswer,
  NewTeamPreview,
  SetMemberResult,
  TeamAnswer,
  TeamDocumentAnswer,
  TeamList,
  WorkerStatus,
} from "../src/shared/protocol.ts";

/** The key a check fixture names a press-only screen under, and the screens it names. */
const CHECK_SCREEN_KEY = ${JSON.stringify(CHECK_SCREEN_KEY)};
const CHECK_NEW_TEAM_SCREEN = ${JSON.stringify(CHECK_NEW_TEAM_SCREEN)};
const CHECK_MEMBERS_SCREEN = ${JSON.stringify(CHECK_MEMBERS_SCREEN)};

// The answers, each held once under the file it was read from. Two screens drawn from one file
// hold one answer, and writing it out twice leaves two bytes that could stop agreeing.
${consts}

/** The answer of every request the panel asks its worker, in the type that request carries. */
type Answers = { [K in keyof PluginRequests]: PluginRequestOutput<K> };

/** One screen the check prints: every answer the panel asks for, and the storage its mount starts in. */
type Screen = CheckScenario & { requests: Answers };

const SCENARIOS: Record<string, Screen> = {

${scenarios}
};
export const panelCheckScenarios = defineCheck(SCENARIOS);
export default panelCheckScenarios;
`;
}

/** Rewrite `dev/panel.check.ts` from the worker's current answers. */
export async function writePanelCheckFixture(): Promise<string> {
  const source = await renderPanelCheckFixture();
  writeFileSync("dev/panel.check.ts", source, "utf8");
  return source;
}

// Run directly (`node dev/panel-answers.ts`) to read the fixture, or with `--write` to rewrite it.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--write")) {
    await writePanelCheckFixture();
    process.stdout.write("dev/panel.check.ts rewritten from the worker's own answers\n");
  } else {
    process.stdout.write(await renderPanelCheckFixture());
  }
}
