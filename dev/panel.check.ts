// The check fixture `orca-ide plugin check` renders the panel in. `build.mjs` copies this file
// to `dist/panel.check.ts`, the name the host looks for beside the panel entry the manifest
// names, and `tests/panel.test.ts` holds the copy byte-equal to this source.
//
// Each scenario is one rendering: the host mounts the panel against these mock worker answers,
// and a thrown render, a dropped prop or a refused host call fails the check. Every scenario
// answers every name in `PANEL_REQUESTS` - an unlisted name rejects, and the panel would draw a
// failure line instead of the screen the scenario is about. The payloads are the wire types from
// `src/shared/protocol.ts` (type-only imports, erased at load: the copy under `dist/` resolves
// nothing outside itself and imports nothing but the host's own check harness).
//
// The four scenarios are the four screens worth drawing: no team file at all, a file that
// reads, the same team with no document beside it, and a file the shape rules refused. They
// hand-write what the panel should show for each answer; the real worker's claims over real
// files are held by the suites in `tests/`.
import { defineCheck } from "orca/testing";
import type {
  BindCommandAnswer,
  NewTeamPreview,
  Readiness,
  ScrubAnswer,
  SetMemberResult,
  TeamAnswer,
  TeamDocumentAnswer,
  TeamList,
  WorkerStatus,
} from "../src/shared/protocol.ts";

const CHECKED_TEAM = "/project/work/team.team.json";
const REFUSED_TEAM = "/project/work/broken.team.json";

/** The absence the worker's own walk answers with, and the advice screen built from it. */
const NONE: TeamAnswer = { state: "none", searchedFrom: "/project/work" };

/** A team read from disk: a lead and two members, one of them kept from the lead. */
const READABLE: TeamAnswer = {
  state: "team",
  path: CHECKED_TEAM,
  origin: "working directory",
  team: "Test team",
  description: "The team the check fixture draws.",
  lead: "Lead",
  leadProfile: { name: "Lead", bot: "lead-bot", agent: "pi", dispatchSkill: true, projectMode: "pr-only" },
  members: [
    { name: "Engineer", enabled: true, selection: "auto", whenToUse: "Writes the change and pushes the branch.", notFor: "", writes: true },
    { name: "Reviewer", enabled: false, selection: "named-only", whenToUse: "Reads the whole diff and reports what it finds.", notFor: "", writes: false },
  ],
  issues: [],
};

/** A file the shape rules refused: one unknown key, named by the validator's own path. */
const REFUSED: TeamAnswer = {
  state: "refused",
  path: REFUSED_TEAM,
  origin: "working directory",
  failure: "the file carries a key this version does not know: members.0.futureField",
  issues: [{ path: "members.0.futureField", message: "unknown key in a member", layer: "structure" }],
};

/** The lines the refused file earns: the same list the panel counts and lists. */
const REFUSED_PROBLEMS = ["members.0.futureField: unknown key in a member"];

/** The bytes behind the readable screen, as the document request hands them to the editor. */
const READABLE_TEXT = `${JSON.stringify(
  {
    schemaVersion: 1,
    team: { name: "Test team" },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi" },
    members: [
      { name: "Engineer", whenToUse: "Writes the change and pushes the branch.", agent: "pi", writes: true },
      { name: "Reviewer", whenToUse: "Reads the whole diff and reports what it finds.", agent: "antigravity", writes: false },
    ],
  },
  null,
  2,
)}\n`;

function statusFor(team: TeamAnswer, problems: readonly string[], subject: string): WorkerStatus {
  // The bar is the mock's own sentence, not the worker's: the check renders the panel in
  // hand-written answers, and the worker's real line is pinned against the worker itself.
  const counted = problems.length;
  const tone = team.state === "team" && counted === 0 ? "success" : counted > 0 ? "warning" : "neutral";
  const text = tone === "success" ? "Profiles: OK" : tone === "warning" ? `Profiles: ${String(counted)}` : "No team file";
  const tooltip = tone === "neutral"
    ? `Agent Profiles: no team file found from ${subject}.`
    : `Agent Profiles: ${counted === 0 ? "no problems" : `${String(counted)} problem(s)`}. Team file: ${subject}.`;
  return { checked: true, team, problems: [...problems], hostFactsUnavailable: [], bar: { text, tone, tooltip } };
}

/** The refusal a plugin check earns: the guard is on, so the mock worker writes nothing. */
function refusesToWrite(team: TeamAnswer): SetMemberResult {
  return { status: "refused", reason: "a plugin check writes no files", team };
}

function scanned(path: string, fields: number): ScrubAnswer {
  return { path, fields, clean: true, counts: {}, findings: [], lines: [], unavailable: [] };
}

const READY: Readiness = { allowed: true, unresolved: [], fields: 0 };

/** Where the stable copy of the MCP server stands, which is what a bind command starts. */
const STABLE_SERVER = "/srv/owner/.orca/scripts/agent-profiles/mcp-server.mjs";

/** The two lines the worker hands over for one file: the server, the file, and the lead's bot. */
function bindLines(path: string, bot: string): BindCommandAnswer {
  return {
    state: "ready",
    path,
    bot,
    serverPath: STABLE_SERVER,
    addCommand: `orca-ide bot tools add 'node "${STABLE_SERVER}" --team "${path}"' --name agent-profiles --bot ${bot}`,
    removeCommand: `orca-ide bot tools rm agent-profiles --bot ${bot}`,
  };
}

const READABLE_LIST: TeamList = { current: CHECKED_TEAM, dir: "/project/work", files: [CHECKED_TEAM], origin: "working directory" };
const REFUSED_LIST: TeamList = { current: REFUSED_TEAM, dir: "/project/work", files: [REFUSED_TEAM], origin: "working directory" };
/**
 * What the "New team" screen is offered. The screen itself is not built yet, so this is the
 * listing alone - the answer to a request that names no preset - and no document beside it.
 */
const PREVIEW: NewTeamPreview = {
  presets: [
    { id: "starter-five", name: "Starter team", description: "A first team, every agent left blank." },
    { id: "reference-nine", name: "Reference team", description: "The whole roster, with each member filled in." },
  ],
};

const SCENARIOS = {
  /** The walk found nothing: the empty state, and no claim of a team anywhere on the screen. */
  "no-team-file": {
    requests: {
      "agent-profiles.status": statusFor(NONE, [], "/project/work"),
      "agent-profiles.teamList": { files: [], searchedFrom: "/project/work" } satisfies TeamList,
      "agent-profiles.teamStatus": NONE,
      "agent-profiles.teamDocument": { state: "unavailable", reason: "there is no team file to open", team: NONE } satisfies TeamDocumentAnswer,
      "agent-profiles.saveDocument": refusesToWrite(NONE),
      "agent-profiles.setMember": { status: "refused", reason: "there is no team file to change", team: NONE } satisfies SetMemberResult,
      "agent-profiles.recheck": statusFor(NONE, [], "/project/work"),
      "agent-profiles.scrub": scanned(CHECKED_TEAM, 0),
      "agent-profiles.readiness": READY,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": refusesToWrite(NONE),
      "agent-profiles.bindCommand": { state: "noTeamFile", reason: "there is no saved team file to bind: no team file was found" } satisfies BindCommandAnswer,
    },
  },
  /** A file that reads: the fields the form draws from the document, and the two lists beside them. */
  "readable-team": {
    requests: {
      "agent-profiles.status": statusFor(READABLE, [], CHECKED_TEAM),
      "agent-profiles.teamList": READABLE_LIST,
      "agent-profiles.teamStatus": READABLE,
      "agent-profiles.teamDocument": { state: "document", path: CHECKED_TEAM, text: READABLE_TEXT, hash: "a".repeat(64) } satisfies TeamDocumentAnswer,
      "agent-profiles.saveDocument": refusesToWrite(READABLE),
      "agent-profiles.setMember": refusesToWrite(READABLE),
      "agent-profiles.recheck": statusFor(READABLE, [], CHECKED_TEAM),
      "agent-profiles.scrub": scanned(CHECKED_TEAM, 7),
      "agent-profiles.readiness": { allowed: true, unresolved: [], fields: 7 } satisfies Readiness,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": refusesToWrite(READABLE),
      "agent-profiles.bindCommand": bindLines(CHECKED_TEAM, "lead-bot"),
    },
  },
  /** The same team with no document beside it: no field is drawn, and the worker's reason is. */
  "team-without-document": {
    requests: {
      "agent-profiles.status": statusFor(READABLE, [], CHECKED_TEAM),
      "agent-profiles.teamList": READABLE_LIST,
      "agent-profiles.teamStatus": READABLE,
      "agent-profiles.teamDocument": { state: "unavailable", reason: "the file could not be read as text", team: READABLE } satisfies TeamDocumentAnswer,
      "agent-profiles.saveDocument": refusesToWrite(READABLE),
      "agent-profiles.setMember": refusesToWrite(READABLE),
      "agent-profiles.recheck": statusFor(READABLE, [], CHECKED_TEAM),
      "agent-profiles.scrub": scanned(CHECKED_TEAM, 7),
      "agent-profiles.readiness": { allowed: true, unresolved: [], fields: 7 } satisfies Readiness,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": refusesToWrite(READABLE),
      "agent-profiles.bindCommand": bindLines(CHECKED_TEAM, "lead-bot"),
    },
  },
  /** A file the shape rules refused: the refusal in the worker's words, and no healthy line. */
  "refused-file": {
    requests: {
      "agent-profiles.status": statusFor(REFUSED, REFUSED_PROBLEMS, REFUSED_TEAM),
      "agent-profiles.teamList": REFUSED_LIST,
      "agent-profiles.teamStatus": REFUSED,
      "agent-profiles.teamDocument": { state: "unavailable", reason: REFUSED.failure, team: REFUSED } satisfies TeamDocumentAnswer,
      "agent-profiles.saveDocument": refusesToWrite(REFUSED),
      "agent-profiles.setMember": { status: "refused", reason: "the panel asked to change a member this file does not hold", team: REFUSED } satisfies SetMemberResult,
      "agent-profiles.recheck": statusFor(REFUSED, REFUSED_PROBLEMS, REFUSED_TEAM),
      "agent-profiles.scrub": scanned(REFUSED_TEAM, 0),
      "agent-profiles.readiness": READY,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": refusesToWrite(REFUSED),
      "agent-profiles.bindCommand": { state: "noTeamFile", reason: `there is no saved team file to bind: ${REFUSED.failure}` } satisfies BindCommandAnswer,
    },
  },
};

export const panelCheckScenarios = defineCheck(SCENARIOS);
export default panelCheckScenarios;
