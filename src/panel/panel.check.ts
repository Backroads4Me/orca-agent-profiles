// The scenarios `orca-ide plugin check` renders this panel in: one render each, on a stand-in
// host, with the plugin's worker mounted on the same host. They exist because a panel can be
// correct and still unreadable - an empty state that never appears, a problem list that is
// silently missing an entry, a call Orca would refuse - and none of that shows up in a
// type-check or a unit test. `plugin check` draws the panel for real and reports what it threw,
// what Orca would have refused, and what props it would have dropped.
//
// This file is copied verbatim to `dist/panel.check.ts` by `build.mjs`, because Orca looks for
// the fixture beside the panel's entry rather than beside its source. That is why the request
// names below are written out: the copy lives in `dist/`, and a published plugin carries no
// `src/`. `tests/panel.test.ts` holds these names to the ones the worker registers, so writing
// them out cannot let them drift. The types are a type-only import, which leaves no code in
// the copy at all.
//
// The answers are the shapes the protocol declares, with no team from any real machine in them.
import { defineCheck } from "orca/testing";
import type { Readiness, ScrubAnswer, SetMemberResult, TeamList, TeamStatus, WorkerStatus } from "../shared/protocol.ts";

const CHECKED_TEAM = "/project/work/team.team.json";

const CLEAN_STATUS: WorkerStatus = {
  text: "Profiles: OK",
  tone: "success",
  tooltip: `Agent Profiles: no problems. Team file: ${CHECKED_TEAM}`,
  problems: [],
  checked: true,
  hostFactsUnavailable: [],
};

/** The status line beside the empty scenario. A plugin with no team file has no problems to
 * report and no file to name, which is a different sentence from the one a read file earns;
 * `tests/panel.test.ts` holds both against the worker's own `statusFrom`. */
const ABSENT_STATUS: WorkerStatus = {
  text: "Profiles: OK",
  tone: "success",
  tooltip: "Agent Profiles: no problems. Team file: no team file was found",
  problems: [],
  checked: true,
  hostFactsUnavailable: [],
};

const NO_TEAM: TeamList = { files: [] };

const NO_DETAIL: TeamStatus = { members: [], problems: [], held: [], issues: [] };

const CLEAN_SCAN: ScrubAnswer = { fields: 42, clean: true, counts: {}, findings: [], lines: [], unavailable: [] };

const CLEAN_READINESS: Readiness = { allowed: true, unresolved: [], fields: CLEAN_SCAN.fields };

/** A team a person could install as it stands: every slot the host confirmed. */
const READY_DETAIL: TeamStatus = {
  path: CHECKED_TEAM,
  team: "Delivery",
  description: "The team that ships this repository.",
  lead: "Coordinator",
  leadProfile: { name: "Coordinator", bot: "orca/team-delivery", agent: "claude", dispatchSkill: true, projectMode: "pr-only" },
  members: [
    {
      name: "Engineer",
      enabled: true,
      selection: "auto",
      whenToUse: "Writes the change, runs the tests and pushes the branch.",
      notFor: "Reviewing its own work.",
      writes: true,
    },
    {
      name: "Verifier",
      enabled: false,
      selection: "named-only",
      whenToUse: "Reads the diff and reports what it would break.",
      notFor: "",
      writes: false,
    },
  ],
  problems: [],
  held: [],
  issues: [],
};

/** Each kind of answer the validator can give, on a different member: a blocker, a host refusal, an incomplete entry, an unanswered fact. */
const BROKEN_DETAIL: TeamStatus = {
  path: CHECKED_TEAM,
  team: "Delivery",
  lead: "Coordinator",
  leadProfile: { name: "Coordinator", bot: "orca/team-delivery", agent: "", model: "opus", dispatchSkill: false, projectMode: "local-merge" },
  members: [
    { name: "Engineer", enabled: true, selection: "auto", whenToUse: "", notFor: "", writes: true },
    {
      name: "Verifier",
      enabled: true,
      selection: "auto",
      whenToUse: "Reads the diff and reports what it would break.",
      notFor: "",
      writes: false,
    },
    {
      name: "Recorder",
      enabled: false,
      selection: "named-only",
      whenToUse: "Writes the summary the release notes are cut from.",
      notFor: "",
      writes: false,
    },
  ],
  problems: ["members.0.whenToUse: whenToUse is what the lead chooses the member by, and it is empty"],
  held: [{ path: "members.1.agent", message: "could not check on this host: no host facts were supplied" }],
  issues: [
    { path: "members.0.whenToUse", message: "whenToUse is what the lead chooses the member by, and it is empty", layer: "structure" },
    { path: "members.1.agent", message: "the agent ghost is not one this host offers", layer: "host" },
    { path: "members.2.name", message: "Recorder repeats a name the file already uses", layer: "incomplete" },
    { path: "members.1.agent", message: "could not check on this host: no host facts were supplied", layer: "unverified" },
  ],
};

/** A scan that found something in each tier, so both acceptance gestures have work to do. */
const DIRTY_SCAN: ScrubAnswer = {
  path: CHECKED_TEAM,
  fields: 42,
  clean: false,
  counts: { "host name": 1, "ipv4 address": 2 },
  findings: [
    { path: "team.description", rule: "host name", tier: "definite", count: 1, digest: "a".repeat(64) },
    { path: "members.0.whenToUse", rule: "ipv4 address", tier: "possible", count: 2, digest: "b".repeat(64) },
  ],
  lines: ["team.description: 1 host name", "members.0.whenToUse: 2 possible ipv4 addresses"],
  unavailable: ["user name"],
};

const BROKEN_STATUS: WorkerStatus = {
  text: "Profiles: 1",
  tone: "warning",
  tooltip: `Agent Profiles: 1 problem (host facts unavailable: user name). Open the Agent Profiles panel in the right sidebar. Team file: ${CHECKED_TEAM}`,
  problems: BROKEN_DETAIL.problems,
  checked: true,
  hostFactsUnavailable: ["user name"],
};
// The file D53 is about: it carries a key this version cannot name, so `loadTeamFile` returns
// not-ok and the worker hands the panel a path, a failure line and nothing else. The panel's job
// on this answer is to show the refusal and name the key, and to say nothing healthy anywhere.
const REFUSAL = `${CHECKED_TEAM}: members.0.futureField: unrecognized key "futureField"`;

const REFUSED_DETAIL: TeamStatus = {
  path: CHECKED_TEAM,
  failure: REFUSAL,
  members: [],
  problems: [REFUSAL],
  held: [],
  issues: [],
};

const REFUSED_STATUS: WorkerStatus = {
  text: "Profiles: 1",
  tone: "warning",
  tooltip: `Agent Profiles: 1 problem. Open the Agent Profiles panel in the right sidebar. Team file: ${CHECKED_TEAM}, which this version could not read as a team`,
  problems: [REFUSAL],
  checked: true,
  hostFactsUnavailable: [],
};


const UNRESOLVED: Readiness = { allowed: false, unresolved: DIRTY_SCAN.findings, fields: DIRTY_SCAN.fields };

const NO_FILES: TeamList = { current: CHECKED_TEAM, dir: "/project/work", files: [CHECKED_TEAM] };

export const panelCheckScenarios = defineCheck({
  /** The state a fresh install is in: the worker answers, and there is nothing to show yet. */
  empty: {
    requests: {
      "agent-profiles.status": ABSENT_STATUS,
      "agent-profiles.teamList": NO_TEAM,
      "agent-profiles.teamStatus": NO_DETAIL,
      "agent-profiles.setMember": { status: "refused", reason: "no team file could be resolved", team: NO_DETAIL } satisfies SetMemberResult,
      "agent-profiles.recheck": CLEAN_STATUS,
      "agent-profiles.scrub": CLEAN_SCAN,
      "agent-profiles.readiness": CLEAN_READINESS,
    },
  },
  /** A team whose file saves, installs and exports as it stands. */
  ready: {
    requests: {
      "agent-profiles.status": CLEAN_STATUS,
      "agent-profiles.teamList": NO_FILES,
      "agent-profiles.teamStatus": READY_DETAIL,
      "agent-profiles.setMember": { status: "saved", team: READY_DETAIL } satisfies SetMemberResult,
      "agent-profiles.recheck": CLEAN_STATUS,
      "agent-profiles.scrub": CLEAN_SCAN,
      "agent-profiles.readiness": CLEAN_READINESS,
    },
  },
  /** Every kind of answer at once: what blocks a save, what this host could not confirm, and what an export would carry. */
  problems: {
    requests: {
      "agent-profiles.status": BROKEN_STATUS,
      "agent-profiles.teamList": NO_FILES,
      "agent-profiles.teamStatus": BROKEN_DETAIL,
      "agent-profiles.setMember": { status: "refused", reason: "a plugin check writes no files", team: BROKEN_DETAIL } satisfies SetMemberResult,
      "agent-profiles.recheck": CLEAN_STATUS,
      "agent-profiles.scrub": DIRTY_SCAN,
      "agent-profiles.readiness": UNRESOLVED,
    },
  },
  /** A file carrying a key this version cannot name: refused, not tidied (D53). Nothing here may
   * read as a healthy team, which is what the panel's own test over the real worker also pins. */
  refused: {
    requests: {
      "agent-profiles.status": REFUSED_STATUS,
      "agent-profiles.teamList": NO_FILES,
      "agent-profiles.teamStatus": REFUSED_DETAIL,
      "agent-profiles.setMember": { status: "refused", reason: REFUSAL, team: REFUSED_DETAIL } satisfies SetMemberResult,
      "agent-profiles.recheck": REFUSED_STATUS,
      "agent-profiles.scrub": CLEAN_SCAN,
      "agent-profiles.readiness": CLEAN_READINESS,
    },
  },
});

export default panelCheckScenarios;
