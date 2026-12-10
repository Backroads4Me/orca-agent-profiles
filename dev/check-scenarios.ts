// The generator behind `dist/panel.check.ts`, the fixture `orca-ide plugin check` renders the
// panel in.
//
// The fixture used to be hand-written beside the panel, with its own status objects typed by
// hand. That is how a check fixture came to certify a screen the worker would never produce: the
// scenarios were remembered, not derived, and a scenario nobody remembered for a state was a
// screen nobody ever rendered. So the scenarios now come from `tests/state-table.ts`, and their
// `WorkerStatus` and `TeamAnswer` payloads are the real worker's own output for that row's
// fixture - `runCheck`, `teamAnswer`, `teamList`, `scrubTeam` and `teamReadiness` called over a
// tree laid down at a fixed root, which is what makes the emitted text reproducible.
//
// `build.mjs` calls `checkFileText()` and writes the result to the path the manifest's panel entry
// implies. `tests/panel.test.ts` calls it again and diffs it against what is on disk, so a fixture
// that drifts from the worker fails the suite instead of certifying a lie. Nothing here imports
// `src/panel/panel.check.ts`: the published plugin carries no `src/`, so the emitted file answers
// the request names as literals and imports nothing but the host's own check harness.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { Readiness, SetMemberResult, TeamAnswer, TeamList, WorkerStatus } from "../src/shared/protocol.ts";
import { PANEL_REQUESTS, SET_MEMBER_REQUEST, TEAM_ANSWER_STATES } from "../src/shared/protocol.ts";
import { TEAM_TARGET_ORIGINS } from "../src/shared/team-target.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
import { nodeReadFs } from "../src/worker/teams.ts";
import { runCheck, saveDocument, scrubTeam, statusFrom, teamAnswer, teamDocument, teamList, teamReadiness, type WorkerDeps } from "../src/worker/main.ts";
import { askWorker } from "../tests/worker-host.ts";
import {
  answeredState,
  FILE_NAMING_STATES,
  listingFor,
  PANEL_PRE_STATES,
  PAIR_REQUIREMENTS,
  ROUTELESS_STATES,
  STATE_ROWS,
  VIEWER_ROWS,
  VIEWER_SCREEN_ROWS,
  VIEWER_SURFACES,
  type StateRow,
  type ViewerRendering,
  type ViewerRow,
  type ViewerSurface,
} from "../tests/state-table.ts";
import { leadSchema, memberSchema, teamFileSchema } from "../src/shared/schema.ts";
import {
  DISPATCH_SKILL_DEFAULT,
  MEMBER_ENABLED_DEFAULT,
  PROJECT_MODE_DEFAULT,
  SELECTION_DEFAULT,
} from "../src/shared/defaults.ts";

/** The root every generation uses, so the paths inside the emitted payloads are the same twice. */
export const STATE_TABLE_ROOT = join(tmpdir(), "agent-profiles-state-table");

/**
 * The stand-in for a request that does not answer, which a JSON payload cannot express. The
 * emitted file gets a throwing function, because the harness lets a request answer be a function
 * and a panel that swallows a failure would show a team that simply vanished.
 */
const THROW_ANSWER = "@@REQUEST-DOES-NOT-ANSWER@@";

/** The scenarios as emitted text, with the one non-JSON answer written the way TypeScript needs. */
function scenarioBody(scenarios: Record<string, Scenario>): string {
  return JSON.stringify(scenarios, null, 2).replaceAll(
    `"${THROW_ANSWER}"`,
    `() => {\n            throw new Error("the worker has not started yet");\n          }`,
  );
}

/** Every answer one scenario must give, keyed by the wire names the worker registers. */
export type ScenarioAnswers = Record<string, unknown>;

export type Scenario = { requests: ScenarioAnswers };

/** Where a row's tree lives, and where the worker stands when it answers. */
function rowPaths(row: StateRow): { dir: string; cwd: string } {
  const dir = join(STATE_TABLE_ROOT, row.id);
  const cwd = row.cwd === "empty" ? join(dir, "empty") : row.cwd === "unlistable" ? join(dir, row.unlistable ?? "unlistable") : dir;
  return { dir, cwd };
}

/** Lay down one row's fixture, and leave one directory unlistable if the row asks for it. */
function layOut(row: StateRow): { dir: string; cwd: string } {
  const { dir, cwd } = rowPaths(row);
  chmodTree(dir);
  rmSync(dir, { recursive: true, force: true });
  for (const [relative, contents] of Object.entries(row.files ?? {})) {
    const path = join(dir, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  mkdirSync(join(dir, "empty"), { recursive: true });
  if (row.unlistable !== undefined) {
    mkdirSync(join(dir, row.unlistable), { recursive: true });
    // Enterable but not listable, which is what "could not read this directory" means: a mode of
    // 0o000 would stop the walk entering it at all, and the state would be a different one.
    chmodSync(join(dir, row.unlistable), 0o100);
  } else {
    mkdirSync(cwd, { recursive: true });
  }
  return { dir, cwd };
}

/** Undo the 0o000 the `unlistable` rows set, so a leftover tree is still deletable. */
function chmodTree(dir: string): void {
  for (const path of [dir, join(dir, "unlistable")]) {
    try {
      chmodSync(path, 0o755);
    } catch {
      // Absent or unreadable: nothing to undo, and the caller is about to remove it anyway.
    }
  }
}

/** The environment a row's worker sees. The guard stays on, so generating scenarios writes nothing outside the tree. */
function rowEnv(row: StateRow, dir: string): Record<string, string> {
  const env: Record<string, string> = { ORCA_PLUGIN_CHECK: "1" };
  for (const [name, value] of Object.entries(row.env ?? {})) {
    env[name] = name === "AGENT_PROFILES_TEAM" ? join(dir, value) : value;
  }
  return env;
}

function rowDeps(row: StateRow, dir: string, cwd: string, guarded: boolean): WorkerDeps {
  const env = rowEnv(row, dir);
  if (!guarded) delete env["ORCA_PLUGIN_CHECK"];
  return {
    env,
    cwd,
    // No `team.json` beside this script's own directory, so step 4 of the order stays out of
    // the way of a scenario whose whole point is what the search found.
    selfDir: STATE_TABLE_ROOT,
    roots: { home: STATE_TABLE_ROOT, orcaRoot: join(STATE_TABLE_ROOT, ".orca") },
    readFs: nodeReadFs,
    writeFs: nodeWriteFs,
    serverBytes: () => new Uint8Array(),
    probe: async () => ({ ok: true, protocolVersion: "2025-06-18", serverName: "agent-profiles" }),
    hostFacts: () => ({ home: STATE_TABLE_ROOT, hostName: "testbox", userName: "tester", unavailable: [] }),
    skillBytes: () => new TextEncoder().encode("---\nname: agent-profiles-team\ndescription: How to edit a team.\n---\n\nthe skill text\n"),
    teamCliBytes: () => new TextEncoder().encode("#!/usr/bin/env node\nconsole.log(\"the team cli\");\n"),
  };
}

/** The status a row's bar shows: the worker's own, or the state a thrown check leaves behind. */
async function statusFor(row: StateRow, deps: WorkerDeps): Promise<WorkerStatus> {
  if (row.throwFromCheck === true) {
    // The state a crashed check leaves is produced by the same renderer the worker's own refresh
    // uses, so the fixture cannot invent a line the item would never show.
    return statusFrom({ state: "checkFailed", failure: "the check could not finish: the host facts threw" }, [], []);
  }
  return (await runCheck(deps)).status;
}

/** The write a toggle row performs, and the answer the panel is allowed to draw from it. */
function writeFor(row: StateRow, deps: WorkerDeps): { answer: SetMemberResult; after: WorkerStatus | undefined } {
  if (row.write === undefined) {
    return { answer: { status: "refused", reason: "the panel asked to change a member this file does not hold", team: teamAnswer(deps) }, after: undefined };
  }
  // A toggle writes, so this one call runs without the guard and inside the tree the generator
  // owns; the answer it returns is the file re-read from disk, which is the whole claim the
  // panel is allowed to make about a write.
  const unguarded = rowDeps(row, rowPaths(row).dir, rowPaths(row).cwd, false);
  const answer = askWorker<SetMemberResult>(unguarded, SET_MEMBER_REQUEST, { name: row.write.name, enabled: row.write.enabled });
  return { answer, after: undefined };
}

/**
 * The answer the editor's Save button would get on this row's tree.
 *
 * The scenarios are generated under the plugin-check guard, so the worker's own answer is a refusal
 * to write: a check that saved the document would be changing the machine it was only asked to look
 * at, and the fixture has to show that rather than a save it cannot have performed. The input is the
 * document the worker's own document request hands the screen, so the save is asked about the bytes
 * the editor would be holding, and a row with no document asks for nothing.
 */
function saveFor(deps: WorkerDeps, detail: TeamAnswer | undefined): SetMemberResult {
  const document = detail === undefined ? undefined : teamDocument(deps, detail);
  const input = document?.state === "document" ? { baseHash: document.hash, doc: JSON.parse(document.text) as unknown } : undefined;
  return saveDocument(deps, input);
}

/** One row's answers, exactly as the worker gives them. */
async function answersFor(row: StateRow): Promise<ScenarioAnswers> {
  const { dir, cwd } = layOut(row);
  const deps = rowDeps(row, dir, cwd, true);
  if (row.drive === "mock") {
    // A field the row leaves out is a request that does not answer, which is its own honesty: a
    // scenario that filled in a clean scan would be claiming nothing private was found in a state
    // where nobody scanned.
    // A toggle row's facts are the worker's even here: the roster is what the file said before the
    // write, the line is what the worker's own renderer says about it, and the answer to the press
    // is the file re-read afterwards. All three are recorded over the tree laid down above.
    const pre = row.write === undefined ? undefined : teamAnswer(deps);
    const detail = row.mock?.detail ?? pre;
    const status = row.mock?.status ?? (pre === undefined ? undefined : statusFrom(pre, [], []));
    const listing = row.mock?.listing ?? (detail === undefined ? undefined : listingFor(detail));
    const silent = row.state === "unanswered";
    const answer = <T>(value: T | undefined): T | string => (silent || value === undefined ? THROW_ANSWER : value);
    return {
      "agent-profiles.status": answer(status),
      "agent-profiles.teamList": answer(listing),
      "agent-profiles.teamStatus": answer(detail),
      "agent-profiles.teamDocument": answer(detail === undefined ? undefined : teamDocument(deps, detail)),
      "agent-profiles.saveDocument": answer(saveFor(deps, detail)),
      "agent-profiles.setMember":
        row.write === undefined
          ? { status: "refused", reason: "this row asks for no change", team: detail ?? { state: "unchecked" } }
          : writeFor(row, deps).answer,
      "agent-profiles.recheck": answer(status),
      "agent-profiles.scrub": answer(row.mock?.scan),
      "agent-profiles.readiness": answer(row.mock?.readiness),
    };
  }
  const detail: TeamAnswer = teamAnswer(deps);
  const listing: TeamList = teamList(deps);
  const status = await statusFor(row, deps);
  const written = writeFor(row, deps);
  const after = written.after ?? (await runCheck(rowDeps(row, dir, cwd, true))).status;
  return {
    "agent-profiles.status": status,
    "agent-profiles.teamList": listing,
    "agent-profiles.teamStatus": detail,
    // The editor's own view of that file: the worker's bytes and their digest, never a rendering.
    "agent-profiles.teamDocument": teamDocument(deps, detail),
    // The same document asked back as a save, which the guard turns into the worker's refusal to
    // write: the answer a check has to show for a Save button.
    "agent-profiles.saveDocument": saveFor(deps, detail),
    "agent-profiles.setMember": written.answer,
    "agent-profiles.recheck": after,
    "agent-profiles.scrub": scrubTeam(deps),
    // The worker's own verdict, asked the way a fresh panel asks it: with no grants carried over,
    // because panel acceptances are memory only. A literal here would let the fixture certify
    // "ready to export, nothing found, zero fields" for a file whose scan found something.
    "agent-profiles.readiness": teamReadiness(deps, []),
  };
}

/**
 * The whole `dist/panel.check.ts`.
 *
 * The request names are written out as literals rather than imported: the copy lives in `dist/`,
 * a published plugin carries no `src/`, and an import that resolves at build time and not at
 * check time is a fixture that silently answers nothing.
 */
export async function scenariosFor(rows: readonly StateRow[] = STATE_ROWS): Promise<Record<string, Scenario>> {
  const scenarios: Record<string, Scenario> = {};
  for (const row of rows.filter((entry) => entry.checkScenario !== false)) {
    scenarios[row.id] = { requests: await answersFor(row) };
  }
  return scenarios;
}

/** The scenario names in table order, which the suite holds equal to the rows that render. */
export function scenarioNames(rows: readonly StateRow[] = STATE_ROWS): string[] {
  return rows.filter((entry) => entry.checkScenario !== false).map((row) => row.id);
}

export async function checkFileText(rows: readonly StateRow[] = STATE_ROWS): Promise<string> {
  const scenarios = await scenariosFor(rows);
  const names = Object.keys(scenarios);
  // Three checks, and none of them reads the filtered rows to decide what the table should hold.
  //
  // Presence: every state the contract names - the answer union's nine and the panel's own two -
  // must have a row. The union on its own cannot say this: a pre-state row can be deleted with no
  // union member left unrendered, and `PANEL_PRE_STATES` is where those two are written down. It
  // asks for a row rather than for a scenario, because `P1-asking` cannot render: a check scenario
  // must answer every request before it draws.
  // Rendering: every union state needs a row that renders, which is what refuses a row that opts out
  // of rendering; a deleted row is caught one check earlier.
  // Emission: a row declaring it renders and producing no scenario, and a duplicated id collapsing
  // in the emitted object's keys. Those two hold the generator itself, because a table edit that
  // removes a row removes its own declaration with it.
  const unrepresented = [...TEAM_ANSWER_STATES, ...PANEL_PRE_STATES].filter((state) => !rows.some((row) => row.state === state));
  if (unrepresented.length > 0) {
    throw new Error(`the state table has no row for the ${unrepresented.join(", ")} state, which the contract names`);
  }
  const shouldRender = rows.filter((row) => row.checkScenario !== false);
  const unrendered = TEAM_ANSWER_STATES.filter((state) => !shouldRender.some((row) => row.state === state));
  if (unrendered.length > 0) {
    throw new Error(`no check scenario renders the ${unrendered.join(", ")} state, which the answer union declares`);
  }
  const silent = shouldRender.filter((row) => !names.includes(row.id));
  if (silent.length > 0) {
    throw new Error(`the check fixture would not render every row the table declares: missing ${silent.map((row) => row.id).join(", ")}`);
  }
  if (names.length !== shouldRender.length) {
    throw new Error(
      `the check fixture emits ${String(names.length)} scenarios for the ${String(shouldRender.length)} rows that declare they render; a repeated row id collapses here`,
    );
  }
  return `// GENERATED by build.mjs from tests/state-table.ts through dev/check-scenarios.ts.
// Do not edit: the suite regenerates this file and fails when what is on disk differs, and every
// payload below is the real worker's own answer for that row's fixture, not a hand-typed one.
// One scenario per row of the state table, so a state cannot be added without a screen.
import { defineCheck } from "orca/testing";

const SCENARIOS = ${scenarioBody(scenarios)};

/** The scenario names, which the suite holds equal to the state table's row ids. */
export const panelCheckScenarioNames = ${JSON.stringify(names)} as const;

/** The request names every scenario answers, so a request the worker registers cannot go unrendered. */
export const panelCheckRequestNames = ${JSON.stringify([...PANEL_REQUESTS])} as const;

export const panelCheckScenarios = defineCheck(SCENARIOS);

export default panelCheckScenarios;
`;
}

/**
 * The gate over the viewer rows, run by `build.mjs` so it holds before anything ships.
 *
 * The panel's table is held by the answer union, which is a closed list in code. The
 * editor's is held by the schema, and the schema is where a field is invented: a field
 * added to `memberSchema` or `leadSchema` with no row here would otherwise reach a person
 * as a field the viewer quietly never prints. So the comparison goes both ways - a field
 * with no row fails, and a row for a field the schema no longer has fails - and every
 * field must answer for the renderings that define it: what the file declares, what the
 * file never mentions, and what nothing can be said at all because the file was refused.
 *
 * Each failure names the field. "A field has no row" is not an error anyone can debug.
 */
const VIEWER_REQUIRED_RENDERINGS: readonly ViewerRendering[] = ["present", "absent", "refused"];

/** The fields whose meaning the schema decides when the file is silent about them. */
const VIEWER_DEFAULTED_FIELDS: Record<ViewerSurface, readonly string[]> = {
  profile: ["selection", "enabled"],
  lead: ["dispatchSkill", "defaults.projectMode"],
  team: [],
};

/** The fields that hold no value that could be empty: a boolean or an enum. */
const VIEWER_NOT_BLANKABLE: Record<ViewerSurface, readonly string[]> = {
  profile: ["writes", "selection", "enabled"],
  lead: ["dispatchSkill", "defaults.projectMode"],
  team: [],
};

/**
 * The value the schema applies when the key is absent, which the row's sentence has to
 * name. A default the frame invented would agree with nothing, so the gate reads the same
 * constants the rest of the plugin reads.
 */
const VIEWER_DEFAULT_WORDS: Record<string, string> = {
  "profile.selection": SELECTION_DEFAULT,
  "profile.enabled": MEMBER_ENABLED_DEFAULT ? "enabled" : "disabled",
  "lead.dispatchSkill": DISPATCH_SKILL_DEFAULT ? "enabled" : "disabled",
  "lead.defaults.projectMode": PROJECT_MODE_DEFAULT,
};

/**
 * The nested objects a surface prints as one composed line instead of one field each. The
 * fallback's four sub-keys share a sentence, so they get no rows of their own; the gate reads the
 * nested schema anyway and requires the parent row's line to name every key it declares. A key
 * added inside `memberFallbackSchema` therefore stops the build until the line says what it
 * prints for it, which is the only reason an entry here is not a hole in the gate.
 */
const VIEWER_COMPOSED_FIELDS: Record<ViewerSurface, readonly string[]> = {
  profile: ["fallback"],
  lead: [],
  team: [],
};

/**
 * Keys a schema declares that the frame deliberately never draws, each with the reason. This is the
 * only way a declared key goes without a row, so the list is the whole answer to "why is that field
 * not on the page": two entries today, and a third means someone decided a declared key deserves no
 * screen. An exclusion that is not named is an accident of the traversal, which is the thing this
 * gate exists to refuse.
 */
const VIEWER_UNDRAWN_FIELDS: readonly { surface: ViewerSurface; field: string; why: string }[] = [
  {
    surface: "lead",
    field: "whenToUse",
    why: "a lead is never chosen by itself, so the lead card has no such line; a dedicated test holds it out of the rows",
  },
];

/**
 * The declared keys of one object schema, duck-typed rather than cast.
 *
 * zod keeps them behind `shape`, wrapped once or twice by `optional`. Nothing is asserted about
 * their types: the gate only enumerates names. A zod that stopped exposing `shape` would yield no
 * keys at all, which the missing-row and stale-row checks below turn into a failure naming every
 * field, not into a silent pass.
 */
function objectShape(value: unknown): Record<string, unknown> | undefined {
  let current: { shape?: unknown; unwrap?: () => unknown } | null =
    value as { shape?: unknown; unwrap?: () => unknown } | null;
  for (let depth = 0; current !== null && current !== undefined && depth < 8; depth += 1) {
    if (typeof current.shape === "object" && current.shape !== null) {
      return current.shape as Record<string, unknown>;
    }
    current =
      typeof current.unwrap === "function"
        ? (current.unwrap() as { shape?: unknown; unwrap?: () => unknown } | null)
        : null;
  }
  return undefined;
}

/**
 * The object schema one dotted path of an entry names, or `undefined` for a leaf. Each step
 * unwraps the optional wrappers zod puts between an object and the key below it, so a path reads
 * the way the rows name it: `defaults.projectMode` reaches the object that declares `projectMode`.
 */
function nestedShape(schema: unknown, path: string): Record<string, unknown> | undefined {
  let shape = objectShape(schema);
  for (const part of path.split(".")) {
    if (shape === undefined) return undefined;
    shape = objectShape(shape[part]);
  }
  return shape;
}

/**
 * Every key one entry declares, at every depth, in the dotted form the rows use.
 *
 * A nested object is descended rather than compared as a field of its own: `defaults` holds no
 * value, `defaults.projectMode` does. A composed field stops the descent, because its own row is
 * what carries its sub-keys, and the composed check below holds that row against the schema.
 */
function declaredPaths(schema: unknown, surface: ViewerSurface, prefix = ""): string[] {
  const shape = objectShape(schema);
  if (shape === undefined) return prefix === "" ? [] : [prefix];
  const paths: string[] = [];
  for (const [key, value] of Object.entries(shape)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (VIEWER_COMPOSED_FIELDS[surface].includes(path)) {
      paths.push(path);
      continue;
    }
    paths.push(...declaredPaths(value, surface, path));
  }
  return paths;
}

export function assertViewerCoverage(rows: readonly ViewerRow[] = VIEWER_ROWS): void {
  const entries: { surface: ViewerSurface; schema: unknown }[] = [
    { surface: "profile", schema: memberSchema },
    { surface: "lead", schema: leadSchema },
    // The team block is an entry of the document like the other two: the frame prints its declared
    // keys above the lead, so the rows are held against its schema too.
    // `objectShape` is the same unwrap the nested comparison below uses, so the team entry is read
    // the way every other entry is and no cast is needed to reach `shape`.
    { surface: "team", schema: objectShape(teamFileSchema)?.team },
  ];
  for (const { surface, schema } of entries) {
    const undrawn = VIEWER_UNDRAWN_FIELDS.filter((each) => each.surface === surface).map((each) => each.field);
    const fields = declaredPaths(schema, surface).filter((field) => !undrawn.includes(field));
    // A field named `#…` is a screen row: a sentence the page owes that belongs to no field of the
    // file. It is checked like any other row, and it takes no part in the comparison with the schema.
    const named = new Set(
      rows.filter((row) => row.surface === surface && !row.field.startsWith("#")).map((row) => row.field),
    );
    const missing = fields.filter((field) => !named.has(field));
    if (missing.length > 0) {
      throw new Error(
        `tests/state-table.ts has no viewer row for the ${surface} field ${missing.join(", ")}, which the schema declares`,
      );
    }
    const stale = [...named].filter((field) => !fields.includes(field));
    if (stale.length > 0) {
      throw new Error(
        `tests/state-table.ts carries viewer rows for the ${surface} field ${stale.join(", ")}, which the schema no longer declares`,
      );
    }
    // A field drawn as one composed line owes its sub-keys to the reader inside that line, so the
    // nested schema is compared with the row's sentence rather than with rows: a key declared
    // beneath it has to be named by the line, or drawn as a field of its own.
    for (const field of VIEWER_COMPOSED_FIELDS[surface]) {
      const nested = nestedShape(schema, field);
      if (nested === undefined) {
        throw new Error(
          `the ${surface} field ${field} is listed as drawn as one line, but the schema declares no object under it to account for`,
        );
      }
      const row = rows.find(
        (each) => each.surface === surface && each.field === field && each.rendering === "present",
      );
      for (const key of Object.keys(nested)) {
        if (row === undefined || !new RegExp(`(^|[; ])${key} `).test(row.expect)) {
          throw new Error(
            `the ${surface} field ${field}.${key} is declared inside a field the frame draws as one line, and that line prints "${row?.expect ?? "nothing"}": name it in the line or draw it as a field with rows of its own`,
          );
        }
      }
    }
    const checks: [readonly string[], readonly ViewerRendering[], string][] = [
      [
        fields,
        VIEWER_REQUIRED_RENDERINGS,
        "every declared field answers for what the file declares, what it never mentions, and what a refused file draws",
      ],
      [
        VIEWER_DEFAULTED_FIELDS[surface],
        ["default"],
        "every field with a schema default is also drawn with the key absent and the default named",
      ],
      [
        fields.filter((field) => !VIEWER_NOT_BLANKABLE[surface].includes(field)),
        ["blank"],
        "every field that can hold nothing is drawn holding nothing",
      ],
    ];
    for (const [required, renderings, why] of checks) {
      for (const rendering of renderings) {
        const unrowed = required.filter(
          (field) => !rows.some((row) => row.surface === surface && row.field === field && row.rendering === rendering),
        );
        if (unrowed.length > 0) {
          throw new Error(
            `tests/state-table.ts has no ${rendering} row for the ${surface} field ${unrowed.join(", ")}: ${why}`,
          );
        }
      }
    }
    for (const field of VIEWER_DEFAULTED_FIELDS[surface]) {
      const row = rows.find(
        (each) => each.surface === surface && each.field === field && each.rendering === "default",
      );
      if (row === undefined) continue;
      const value = VIEWER_DEFAULT_WORDS[`${surface}.${field}`];
      if (!row.expect.startsWith(`${value} (the default:`)) {
        throw new Error(
          `the ${surface} field ${field} prints "${row.expect}", but the default the schema applies is ${value}; the frame may not name a default of its own`,
        );
      }
    }
  }
  // A row that exists to pin a sentence is only load-bearing if losing it stops the build. The
  // screen rows belong to no field, so nothing in the schema comparison above would notice their
  // absence, and three older tests assert the same sentences over an invalid-JSON fixture: a table
  // held up from outside itself is a table that can be thinned without anyone noticing.
  for (const surface of VIEWER_SURFACES) {
    const lost = VIEWER_SCREEN_ROWS.filter(
      (screen) =>
        !rows.some((row) => row.surface === surface && row.field === screen && row.rendering === "refused"),
    );
    if (lost.length > 0) {
      throw new Error(
        `tests/state-table.ts has no ${lost.join(", ")} row for the ${surface} refused page: those sentences are what tell a refused file apart from a blank screen`,
      );
    }
  }
  const ids = rows.map((row) => row.id);
  const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (repeated.length > 0) {
    throw new Error(`two viewer rows share the id ${repeated[0]}; the second would never be driven`);
  }
  const silent = rows.filter((row) => row.expect === "");
  if (silent.length > 0) {
    throw new Error(`the viewer rows ${silent.map((row) => row.id).join(", ")} fix no sentence a screen has to meet`);
  }
}

/**
 * Every answer the union can take, crossed with every route the resolver can report, has the rows
 * it owes - and every pair that cannot occur says why.
 *
 * The two older gates compare states with states and origins with origins, so eight rows could
 * share one pair and any of them vanish with the whole suite green: the coverage looked complete
 * from each side and was missing in the product. This walks the product itself. The inventory in
 * `PAIR_REQUIREMENTS` is compared in both directions, so a deleted row leaves its pair short of a
 * declared row and an undeclared row is refused for arriving unannounced. A pair named by neither
 * the inventory nor `ROUTELESS_STATES` is refused too, which is what stops the traversal being
 * narrowed to dodge a pair.
 */
export function assertPairCoverage(rows: readonly StateRow[] = STATE_ROWS): void {
  const routeless = new Map(ROUTELESS_STATES.map((each) => [each.state, each.why] as const));
  const unstated = TEAM_ANSWER_STATES.filter(
    (state) => !(FILE_NAMING_STATES as readonly string[]).includes(state) && !routeless.has(state),
  );
  if (unstated.length > 0) {
    throw new Error(
      `the answer union declares ${unstated.join(", ")} and the table says neither that it names a file nor why it cannot: add it to FILE_NAMING_STATES or to ROUTELESS_STATES with a reason`,
    );
  }
  for (const state of TEAM_ANSWER_STATES) {
    for (const origin of TEAM_TARGET_ORIGINS) {
      const answering = rows.filter((row) => answeredState(row) === state && row.origin === origin);
      const why = routeless.get(state);
      if (why !== undefined) {
        if (answering.length > 0) {
          throw new Error(
            `the ${state} state names no file (${why}), yet ${answering.map((row) => row.id).join(", ")} answer it as a file reached by "${origin}"`,
          );
        }
        continue;
      }
      const required = PAIR_REQUIREMENTS.find((pair) => pair.state === state && pair.origin === origin);
      if (required === undefined) {
        throw new Error(
          `nothing is required of the ${state} answer reached by "${origin}": name the rows that owe it in PAIR_REQUIREMENTS, or exclude the state in ROUTELESS_STATES with a reason`,
        );
      }
      const actual = answering.map((row) => row.id);
      const missing = required.rows.filter((id) => !actual.includes(id));
      if (missing.length > 0) {
        throw new Error(
          `the ${state} answer reached by "${origin}" has no row ${missing.join(", ")}: those rows are what pin what a surface may claim about that pair`,
        );
      }
      const undeclared = actual.filter((id) => !required.rows.includes(id));
      if (undeclared.length > 0) {
        throw new Error(
          `the rows ${undeclared.join(", ")} answer the ${state} state reached by "${origin}" without being declared in PAIR_REQUIREMENTS, where they would go uncounted if they were deleted`,
        );
      }
    }
  }
}
/** Remove the generated tree. The build calls it so a 0o000 directory does not outlive the run. */
export function cleanStateTableRoot(): void {
  chmodTree(STATE_TABLE_ROOT);

  for (const row of STATE_ROWS) {
    chmodTree(join(STATE_TABLE_ROOT, row.id));
    if (row.unlistable !== undefined) chmodTree(join(STATE_TABLE_ROOT, row.id, row.unlistable));
  }
  rmSync(STATE_TABLE_ROOT, { recursive: true, force: true });
}
