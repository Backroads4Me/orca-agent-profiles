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
import { PANEL_REQUESTS, TEAM_ANSWER_STATES } from "../src/shared/protocol.ts";
import { nodeWriteFs } from "../src/worker/fs-writer.ts";
import { nodeReadFs } from "../src/worker/teams.ts";
import { runCheck, scrubTeam, setMemberEnabled, statusFrom, teamAnswer, teamList, teamReadiness, type WorkerDeps } from "../src/worker/main.ts";
import { listingFor, PANEL_PRE_STATES, STATE_ROWS, type StateRow } from "../tests/state-table.ts";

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

/** The seven answers one scenario must give, keyed by the wire names the worker registers. */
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
  const answer = setMemberEnabled(unguarded, { name: row.write.name, enabled: row.write.enabled });
  return { answer, after: undefined };
}

/** One row's seven answers, exactly as the worker gives them. */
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

/** Remove the generated tree. The build calls it so a 0o000 directory does not outlive the run. */
export function cleanStateTableRoot(): void {
  chmodTree(STATE_TABLE_ROOT);
  for (const row of STATE_ROWS) {
    chmodTree(join(STATE_TABLE_ROOT, row.id));
    if (row.unlistable !== undefined) chmodTree(join(STATE_TABLE_ROOT, row.id, row.unlistable));
  }
  rmSync(STATE_TABLE_ROOT, { recursive: true, force: true });
}
