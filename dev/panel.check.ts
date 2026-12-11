// The check fixture `orca-ide plugin check` renders the panel in. `build.mjs` copies this file
// to `dist/panel.check.ts`, the name the host looks for beside the panel entry the manifest
// names, and `tests/panel.test.ts` holds the copy byte-equal to this source.
//
// Each scenario is one rendering: the host mounts the panel against these mock worker answers,
// and a thrown render, a dropped prop or a refused host call fails the check. Every scenario
// answers every name in `PANEL_REQUESTS` - an unlisted name rejects, and the panel would draw a
// failure line instead of the screen the scenario is about.
//
// No answer here is written by hand. Each is what the worker's own handler answered for the
// fixture file behind that scenario, in `dev/fixtures.ts`, through the same stand-in host the
// worker suites drive: one worker over one temp tree per scenario, asked in the order the panel's
// load asks, with that tree's path rewritten to the printed directory. `dev/panel-answers.ts`
// writes this file, and `tests/panel-check-answers.test.ts` fails when these bytes and a fresh
// run of the worker disagree, so a screen that outlived the answer behind it is a failed suite
// rather than a picture of the plugin that stopped being true.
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
const CHECK_SCREEN_KEY = "checkScreen";
const CHECK_NEW_TEAM_SCREEN = "new-team";
const CHECK_MEMBERS_SCREEN = "members";

// The answers, each held once under the file it was read from. Two screens drawn from one file
// hold one answer, and writing it out twice leaves two bytes that could stop agreeing.
const STATUS_ABSENT: WorkerStatus = {
  "checked": true,
  "team": {"state":"none","searchedFrom":"/project/work"},
  "problems": [],
  "hostFactsUnavailable": [],
  "bar": {
    "text": "Profiles: no team file",
    "tone": "neutral",
    "tooltip": "Agent Profiles: the check ran, the search listed every directory it could, and it found no team file. Team file: no team file was found",
  },
};
const LISTING_ABSENT: TeamList = {"files":[],"searchedFrom":"/project/work"};
const TEAM_ANSWER_ABSENT: TeamAnswer = {"state":"none","searchedFrom":"/project/work"};
const DOCUMENT_ABSENT: TeamDocumentAnswer = {
  "state": "unavailable",
  "reason": "the search found no team file at or above /project/work",
  "team": {"state":"none","searchedFrom":"/project/work"},
};
const SAVE_ABSENT: SetMemberResult = {
  "status": "refused",
  "reason": "the request carries no team document to save",
  "team": {"state":"none","searchedFrom":"/project/work"},
};
const PREVIEW: NewTeamPreview = {
  "presets": [
    {
      "id": "starter-five",
      "name": "Starter team",
      "description": "A first team for a host this plugin has never seen. Every agent, model and effort is blank on purpose: choose an agent for each member before the lead can dispatch, and a model for each agent that lists one.",
    },
    {
      "id": "reference-nine",
      "name": "Reference team",
      "description": "A nine-role team whose members name the runtime each one is meant for. Models and efforts are left blank for the owner to choose: a member whose agent is pi needs a model of its own before the team will install, and the panel's Members tab is where each one is chosen.",
    },
  ],
};
const CREATE_ABSENT: SetMemberResult = {
  "status": "refused",
  "reason": "the request names no file to create the team at",
  "team": {"state":"none","searchedFrom":"/project/work"},
};
const BIND_ABSENT: BindCommandAnswer = {"state":"noTeamFile","reason":"there is no saved team file to bind: no team file was found"};
const BOT_INSTALL_ABSENT: BotInstallAnswer = {"state":"refused","reason":"there is no saved team file to install: no team file was found"};
const CHOICES: AgentChoices = {
  "state": "ready",
  "agents": [
    {
      "agent": "pi",
      "models": ["testllm/one","tinyllm/tiny-7b"],
      "efforts": ["off","minimal","low","medium","high","xhigh","max"],
      "modelEfforts": {"testllm/one":["off","minimal","low","medium","high","xhigh","max"],"tinyllm/tiny-7b":[]},
    },
    {
      "agent": "antigravity",
      "models": ["hosted-one","bare-hosted"],
      "efforts": ["low","medium","high","xhigh","max"],
      "modelEfforts": {"hosted-one":["high"]},
    },
    {"agent":"claude","models":"unlistable","efforts":["low","medium","high","xhigh","max"]},
  ],
};
const BOT_CHOICES: BotChoices = {
  "state": "ready",
  "bots": [
    {"id":"lead-bot","name":"Lead bot"},
    {"id":"9f2c4d81-7ab6-4c03-9d15-2e6b0a4f7c13","name":"Second bot"},
  ],
};
const STATUS_HEALTHY: WorkerStatus = {
  "checked": true,
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "The team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
  "problems": [],
  "hostFactsUnavailable": [],
  "bar": {
    "text": "Profiles: OK",
    "tone": "success",
    "tooltip": "Agent Profiles: no problems. Team file: /project/work/team.team.json",
  },
};
const LISTING: TeamList = {
  "current": "/project/work/team.team.json",
  "dir": "/project/work",
  "files": ["/project/work/team.team.json"],
  "origin": "working directory",
  "aimed": {"path":"/project/work/team.team.json","listed":true},
};
const TEAM_ANSWER_HEALTHY: TeamAnswer = {
  "state": "team",
  "path": "/project/work/team.team.json",
  "origin": "working directory",
  "team": "Test team",
  "description": "The team the panel check prints.",
  "lead": "Lead",
  "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
  "members": [
    {
      "name": "Engineer",
      "enabled": true,
      "whenToUse": "Writes the change and pushes the branch.",
      "notFor": "",
      "writes": true,
    },
    {
      "name": "Reviewer",
      "enabled": false,
      "whenToUse": "Reads the whole diff and reports what it finds.",
      "notFor": "",
      "writes": false,
    },
  ],
  "issues": [],
};
const DOCUMENT_HEALTHY: TeamDocumentAnswer = {
  "state": "document",
  "path": "/project/work/team.team.json",
  "text": "{\n  \"schemaVersion\": 1,\n  \"team\": {\n    \"name\": \"Test team\",\n    \"description\": \"The team the panel check prints.\"\n  },\n  \"lead\": {\n    \"name\": \"Lead\",\n    \"bot\": \"lead-bot\",\n    \"agent\": \"pi\"\n  },\n  \"members\": [\n    {\n      \"name\": \"Engineer\",\n      \"whenToUse\": \"Writes the change and pushes the branch.\",\n      \"agent\": \"pi\",\n      \"writes\": true\n    },\n    {\n      \"name\": \"Reviewer\",\n      \"whenToUse\": \"Reads the whole diff and reports what it finds.\",\n      \"agent\": \"pi\",\n      \"writes\": false,\n      \"enabled\": false\n    }\n  ]\n}\n",
  "hash": "sha256:6885f259b736a9df2a30b9f4ba32f545b91dc9e20fbb3ba4b292b8687b690ed2",
};
const SAVE_HEALTHY: SetMemberResult = {
  "status": "unchanged",
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "The team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
};
const CREATE_HEALTHY: SetMemberResult = {
  "status": "refused",
  "reason": "the request names no file to create the team at",
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "The team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
};
const BIND: BindCommandAnswer = {
  "state": "ready",
  "path": "/project/work/team.team.json",
  "bot": "lead-bot",
  "serverPath": "/project/work/.orca/scripts/agent-profiles/mcp-server.mjs",
  "addCommand": "orca-ide bot tools add 'node \"/project/work/.orca/scripts/agent-profiles/mcp-server.mjs\" --team \"/project/work/team.team.json\"' --name agent-profiles --bot 'lead-bot'",
  "removeCommand": "orca-ide bot tools rm agent-profiles --bot 'lead-bot'",
};
const BOT_INSTALL: BotInstallAnswer = {
  "state": "refused",
  "reason": "2 members with agent pi have no model: \"Engineer\", \"Reviewer\". A pi worker started without a model runs pi's own default, and this plugin ships none, so the owner chooses every one. Choose a model for each of these members on the panel's Members tab, save the team, then install again.",
};
const STATUS_NO_TEXT: WorkerStatus = {
  "checked": true,
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "�he team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
  "problems": [],
  "hostFactsUnavailable": [],
  "bar": {
    "text": "Profiles: OK",
    "tone": "success",
    "tooltip": "Agent Profiles: no problems. Team file: /project/work/team.team.json",
  },
};
const TEAM_ANSWER_NO_TEXT: TeamAnswer = {
  "state": "team",
  "path": "/project/work/team.team.json",
  "origin": "working directory",
  "team": "Test team",
  "description": "�he team the panel check prints.",
  "lead": "Lead",
  "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
  "members": [
    {
      "name": "Engineer",
      "enabled": true,
      "whenToUse": "Writes the change and pushes the branch.",
      "notFor": "",
      "writes": true,
    },
    {
      "name": "Reviewer",
      "enabled": false,
      "whenToUse": "Reads the whole diff and reports what it finds.",
      "notFor": "",
      "writes": false,
    },
  ],
  "issues": [],
};
const DOCUMENT_NO_TEXT: TeamDocumentAnswer = {
  "state": "unavailable",
  "reason": "/project/work/team.team.json holds bytes that are not valid UTF-8, so no text of it is the file a save would write back",
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "�he team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
};
const SAVE_NO_TEXT: SetMemberResult = {
  "status": "refused",
  "reason": "the request carries no team document to save",
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "�he team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
};
const CREATE_NO_TEXT: SetMemberResult = {
  "status": "refused",
  "reason": "the request names no file to create the team at",
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "�he team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
};
const STATUS_REFUSED: WorkerStatus = {
  "checked": true,
  "team": {
    "state": "refused",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "failure": "lead.futureField: unrecognized key \"futureField\"",
    "issues": [
      {"path":"lead.futureField","message":"unrecognized key \"futureField\"","layer":"structure"},
      {
        "path": "members.1.anotherField",
        "message": "unrecognized key \"anotherField\"",
        "layer": "structure",
      },
    ],
  },
  "problems": [
    "lead.futureField: unrecognized key \"futureField\"",
    "members.1.anotherField: unrecognized key \"anotherField\"",
  ],
  "hostFactsUnavailable": [],
  "bar": {
    "text": "Profiles: 2",
    "tone": "warning",
    "tooltip": "Agent Profiles: 2 problems. Open the Agent Profiles panel in the right sidebar. Team file: /project/work/team.team.json, which this version could not read as a team",
  },
};
const TEAM_ANSWER_REFUSED: TeamAnswer = {
  "state": "refused",
  "path": "/project/work/team.team.json",
  "origin": "working directory",
  "failure": "lead.futureField: unrecognized key \"futureField\"",
  "issues": [
    {"path":"lead.futureField","message":"unrecognized key \"futureField\"","layer":"structure"},
    {
      "path": "members.1.anotherField",
      "message": "unrecognized key \"anotherField\"",
      "layer": "structure",
    },
  ],
};
const DOCUMENT_REFUSED: TeamDocumentAnswer = {
  "state": "unavailable",
  "reason": "lead.futureField: unrecognized key \"futureField\"",
  "team": {
    "state": "refused",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "failure": "lead.futureField: unrecognized key \"futureField\"",
    "issues": [
      {"path":"lead.futureField","message":"unrecognized key \"futureField\"","layer":"structure"},
      {
        "path": "members.1.anotherField",
        "message": "unrecognized key \"anotherField\"",
        "layer": "structure",
      },
    ],
  },
};
const SAVE_REFUSED: SetMemberResult = {
  "status": "refused",
  "reason": "the request carries no team document to save",
  "team": {
    "state": "refused",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "failure": "lead.futureField: unrecognized key \"futureField\"",
    "issues": [
      {"path":"lead.futureField","message":"unrecognized key \"futureField\"","layer":"structure"},
      {
        "path": "members.1.anotherField",
        "message": "unrecognized key \"anotherField\"",
        "layer": "structure",
      },
    ],
  },
};
const CREATE_REFUSED: SetMemberResult = {
  "status": "refused",
  "reason": "the request names no file to create the team at",
  "team": {
    "state": "refused",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "failure": "lead.futureField: unrecognized key \"futureField\"",
    "issues": [
      {"path":"lead.futureField","message":"unrecognized key \"futureField\"","layer":"structure"},
      {
        "path": "members.1.anotherField",
        "message": "unrecognized key \"anotherField\"",
        "layer": "structure",
      },
    ],
  },
};
const BIND_REFUSED: BindCommandAnswer = {
  "state": "noTeamFile",
  "reason": "there is no saved team file to bind: lead.futureField: unrecognized key \"futureField\"",
};
const BOT_INSTALL_REFUSED: BotInstallAnswer = {
  "state": "refused",
  "reason": "there is no saved team file to install: lead.futureField: unrecognized key \"futureField\"",
};
const DOCUMENT_HEALTHY_SAVED: TeamDocumentAnswer = {
  "state": "document",
  "path": "/project/work/team.team.json",
  "text": "{\n  \"schemaVersion\": 1,\n  \"team\": {\n    \"name\": \"Test team\",\n    \"description\": \"The team the panel check prints.\"\n  },\n  \"lead\": {\n    \"name\": \"Lead\",\n    \"bot\": \"lead-bot\",\n    \"agent\": \"pi\"\n  },\n  \"members\": [\n    {\n      \"name\": \"Engineer\",\n      \"whenToUse\": \"Writes the change and pushes the branch.\",\n      \"agent\": \"pi\",\n      \"writes\": true\n    },\n    {\n      \"name\": \"Reviewer\",\n      \"whenToUse\": \"Reads the whole diff and reports what it finds, then approves the branch.\",\n      \"agent\": \"pi\",\n      \"writes\": false,\n      \"enabled\": false\n    }\n  ]\n}\n",
  "hash": "sha256:72aa76f0a8b3b81a37596afaa5bdfed16665ea04b0dba00eba1aaf73c7a85f94",
};
const SAVE_HEALTHY_SAVED: SetMemberResult = {
  "status": "saved",
  "team": {
    "state": "team",
    "path": "/project/work/team.team.json",
    "origin": "working directory",
    "team": "Test team",
    "description": "The team the panel check prints.",
    "lead": "Lead",
    "leadProfile": {"name":"Lead","bot":"lead-bot","agent":"pi"},
    "members": [
      {
        "name": "Engineer",
        "enabled": true,
        "whenToUse": "Writes the change and pushes the branch.",
        "notFor": "",
        "writes": true,
      },
      {
        "name": "Reviewer",
        "enabled": false,
        "whenToUse": "Reads the whole diff and reports what it finds, then approves the branch.",
        "notFor": "",
        "writes": false,
      },
    ],
    "issues": [],
  },
};

/** The answer of every request the panel asks its worker, in the type that request carries. */
type Answers = { [K in keyof PluginRequests]: PluginRequestOutput<K> };

/** One screen the check prints: every answer the panel asks for, and the storage its mount starts in. */
type Screen = CheckScenario & { requests: Answers };

const SCENARIOS: Record<string, Screen> = {

  /** The walk found nothing: the empty state, and no claim of a team anywhere on the screen. */
  "no team file": {
    requests: {
      "agent-profiles.status": STATUS_ABSENT,
      "agent-profiles.teamList": LISTING_ABSENT,
      "agent-profiles.teamStatus": TEAM_ANSWER_ABSENT,
      "agent-profiles.teamDocument": DOCUMENT_ABSENT,
      "agent-profiles.saveDocument": SAVE_ABSENT,
      "agent-profiles.recheck": STATUS_ABSENT,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": CREATE_ABSENT,
      "agent-profiles.bindCommand": BIND_ABSENT,
      "agent-profiles.botInstall": BOT_INSTALL_ABSENT,
      "agent-profiles.agentChoices": CHOICES,
      "agent-profiles.botChoices": BOT_CHOICES,
    },
  },
  /** A file that reads, with two members: the fields, the roster of two, and the two lines that bind the lead. */
  "plain team": {
    requests: {
      "agent-profiles.status": STATUS_HEALTHY,
      "agent-profiles.teamList": LISTING,
      "agent-profiles.teamStatus": TEAM_ANSWER_HEALTHY,
      "agent-profiles.teamDocument": DOCUMENT_HEALTHY,
      "agent-profiles.saveDocument": SAVE_HEALTHY,
      "agent-profiles.recheck": STATUS_HEALTHY,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": CREATE_HEALTHY,
      "agent-profiles.bindCommand": BIND,
      "agent-profiles.botInstall": BOT_INSTALL,
      "agent-profiles.agentChoices": CHOICES,
      "agent-profiles.botChoices": BOT_CHOICES,
    },
  },
  /** The roster with the second member picked out of it: the list, and that one member's editor below it. */
  "members tab, second member": {
    requests: {
      "agent-profiles.status": STATUS_HEALTHY,
      "agent-profiles.teamList": LISTING,
      "agent-profiles.teamStatus": TEAM_ANSWER_HEALTHY,
      "agent-profiles.teamDocument": DOCUMENT_HEALTHY,
      "agent-profiles.saveDocument": SAVE_HEALTHY,
      "agent-profiles.recheck": STATUS_HEALTHY,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": CREATE_HEALTHY,
      "agent-profiles.bindCommand": BIND,
      "agent-profiles.botInstall": BOT_INSTALL,
      "agent-profiles.agentChoices": CHOICES,
      "agent-profiles.botChoices": BOT_CHOICES,
    },
    storage: { [CHECK_SCREEN_KEY]: CHECK_MEMBERS_SCREEN },
  },
  /** The same team in bytes no text editor can hold: no field is drawn, and the worker's reason is. */
  "team without a document": {
    requests: {
      "agent-profiles.status": STATUS_NO_TEXT,
      "agent-profiles.teamList": LISTING,
      "agent-profiles.teamStatus": TEAM_ANSWER_NO_TEXT,
      "agent-profiles.teamDocument": DOCUMENT_NO_TEXT,
      "agent-profiles.saveDocument": SAVE_NO_TEXT,
      "agent-profiles.recheck": STATUS_NO_TEXT,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": CREATE_NO_TEXT,
      "agent-profiles.bindCommand": BIND,
      "agent-profiles.botInstall": BOT_INSTALL,
      "agent-profiles.agentChoices": CHOICES,
      "agent-profiles.botChoices": BOT_CHOICES,
    },
  },
  /** A file the shape rules refused, with the two entries they raised listed on it. */
  "two problems": {
    requests: {
      "agent-profiles.status": STATUS_REFUSED,
      "agent-profiles.teamList": LISTING,
      "agent-profiles.teamStatus": TEAM_ANSWER_REFUSED,
      "agent-profiles.teamDocument": DOCUMENT_REFUSED,
      "agent-profiles.saveDocument": SAVE_REFUSED,
      "agent-profiles.recheck": STATUS_REFUSED,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": CREATE_REFUSED,
      "agent-profiles.bindCommand": BIND_REFUSED,
      "agent-profiles.botInstall": BOT_INSTALL_REFUSED,
      "agent-profiles.agentChoices": CHOICES,
      "agent-profiles.botChoices": BOT_CHOICES,
    },
  },
  /** The new-team box open over the file on screen, with the presets the worker has on offer. */
  "new team open": {
    requests: {
      "agent-profiles.status": STATUS_HEALTHY,
      "agent-profiles.teamList": LISTING,
      "agent-profiles.teamStatus": TEAM_ANSWER_HEALTHY,
      "agent-profiles.teamDocument": DOCUMENT_HEALTHY,
      "agent-profiles.saveDocument": SAVE_HEALTHY,
      "agent-profiles.recheck": STATUS_HEALTHY,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": CREATE_HEALTHY,
      "agent-profiles.bindCommand": BIND,
      "agent-profiles.botInstall": BOT_INSTALL,
      "agent-profiles.agentChoices": CHOICES,
      "agent-profiles.botChoices": BOT_CHOICES,
    },
    storage: { [CHECK_SCREEN_KEY]: CHECK_NEW_TEAM_SCREEN },
  },
  /** The screen a press of Save leaves: the file holds the edit, and the fields and the bind line were read back from it. */
  "after a save": {
    requests: {
      "agent-profiles.status": STATUS_HEALTHY,
      "agent-profiles.teamList": LISTING,
      "agent-profiles.teamStatus": TEAM_ANSWER_HEALTHY,
      "agent-profiles.teamDocument": DOCUMENT_HEALTHY_SAVED,
      "agent-profiles.saveDocument": SAVE_HEALTHY_SAVED,
      "agent-profiles.recheck": STATUS_HEALTHY,
      "agent-profiles.newTeamPreview": PREVIEW,
      "agent-profiles.createTeam": CREATE_HEALTHY,
      "agent-profiles.bindCommand": BIND,
      "agent-profiles.botInstall": BOT_INSTALL,
      "agent-profiles.agentChoices": CHOICES,
      "agent-profiles.botChoices": BOT_CHOICES,
    },
  },
};
export const panelCheckScenarios = defineCheck(SCENARIOS);
export default panelCheckScenarios;
