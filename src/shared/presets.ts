// The team that ships with the plugin (brief 159-168, amendment 19).
//
// Presets are code, not plugin storage (brief section 5): a shipped team is
// reviewable and versioned with the plugin, and a test can hold it to the member list it gives.
//
// Nothing here names a bot, a person, a machine or a model. Every member leaves `agent`, `model`
// and `effort` blank, so a team made from this preset starts with nothing chosen and dispatches
// on the host's own defaults until the owner chooses them on the panel. The one runtime it names
// is the team-level fallback's: the run a member goes to when its own provider is unreachable,
// which the owner keeps or replaces. The guidance is written about "the owner" and never about
// anyone by name; no text from any existing roles file is copied, because those name the owner.

import type { TeamFile } from "./schema.ts";

/** A team that ships with the plugin, and what a copy of it records as its origin. */
export type Preset = {
  id: string;
  name: string;
  team: TeamFile;
};

/** The lead a shipped preset carries: nothing chosen, so the owner names and binds their own. */
function presetLead(): TeamFile["lead"] {
  // A preset cannot name anyone's bot, so it names none: the owner chooses the bot the lead runs
  // as on the panel. It carries no name either. It holds no agent, model or effort either:
  // Orca runs a bot on the agent in the bot's own `bot.json`, and that bot's settings choose
  // its model and effort, so a preset has no lead runtime to name (brief 4).
  return {
    // The string lands verbatim in the bot's SOUL.md, so it is written in the
    // shape Orca's bots keep there: one purpose sentence, then "## How I work"
    // with every rule as a bullet. A bot that finds its prompt already in that
    // shape has nothing to rewrite on its first chat.
    instructions: `You coordinate this team for the owner; you do not do the project's implementation work yourself.

## How I work

- For how work runs, follow the installed agent-profiles-team-loop skill: name each task, read the plan, if the project has one, and the live state before dispatching.
- Give each assignment one checkable outcome and one writer, verify what comes back, and leave owner decisions to the owner.
- For each dispatch, follow the installed agent-profiles-dispatch skill: list enabled profiles first, choose by their guidance, then get settings only for the chosen member and launch it with the host's orchestration command.
- The profiles tool returns guidance and settings; it does not start workers.
- Report only launches and results you observe.
- This team file and those two installed skills are your whole team guidance; no other policy file is installed for this bot, so do not go looking for one.`,
  };
}

const ARCHITECT_WHEN =
  "First-pass design before any implementation: cites the files and lines it read, lays out the options, and proposes one with a plan.";
const ENGINEER_WHEN =
  "The default implementer. Changes code in an isolated worktree, and traces a read-only question through one repository.";
const VERIFIER_WHEN =
  "Reproduces a bug before a fix, and runs the builds, the tests and the browser checks once an implementation has settled.";
const REVIEWER_WHEN =
  "Independent review of a pinned commit or a diff, on a different model from the one that wrote the change.";
const RESEARCHER_WHEN =
  "Wide documentation and web research where primary sources matter, across more material than one reading pass covers.";

// Standing instructions for the three members whose whole job is to say what a change
// really did. Brief Section 7 step 3 puts `instructions` at the top of the worker's
// `--spec`, above the task, because `worker-start` has no system-prompt flag: the text is
// read by the worker about itself, so it is written in the third person and says how the
// member reports rather than what to build. Each line backs one claim a report can only
// make by running something: a result nobody measured is a guess, and a fallback nobody
// asked for is a second behaviour no test covers.
const ENGINEER_INSTRUCTIONS =
  "Changes only the files the brief lists. Says which commands it ran and what they printed, and does not describe a result it did not observe.";
const VERIFIER_INSTRUCTIONS =
  "Runs the commands it reports and gives their real output. States the baseline result and the result after the change side by side, and names any test that stopped running.";
const REVIEWER_INSTRUCTIONS =
  "Reviews only the change it was given. Reports problems the described use will actually hit, and says what it re-ran rather than what it expects to pass.";


const ANALYST_WHEN = "Token-heavy intake read in one pass: long logs, bulk records, and many documents at once.";
const CONSULTANT_WHEN = "A second opinion on a high-stakes or tied decision, and on a dispute between two members.";
const SENIOR_DEV_WHEN =
  "Implementation after an Engineer has failed with evidence, or a change whose blast radius reaches far across the repository.";
const NAMED_MEMBER_WHEN =
  "Launched only when the owner names it, with the owner's own words quoted in the brief. Never chosen by the lead.";

/**
 * The team the plugin ships: the nine roles of brief 159-168 with every member's agent, model
 * and effort blank, so nothing about a host is decided before the owner decides it. Each member
 * says in words what tier of model it is meant for, because a blank model would otherwise leave
 * the intent unstated.
 */
export const REFERENCE_TEAM: Preset = {
  id: "reference-nine",
  name: "Reference team",
  team: {
    schemaVersion: 1,
    team: {
      name: "Reference team",
      description:
        "A nine-role team that starts with nothing chosen: every member has no agent, no model and no effort until the owner chooses them, and a member whose agent is pi needs a model of its own before the team will install. The panel's Members tab is where each one is chosen.",
    },
    lead: presetLead(),
    members: [
      {
        name: "Architect",
        whenToUse: `${ARCHITECT_WHEN} Intended for a local model.`,
        notFor: "Writing the code, or reviewing a change its own author has just pushed.",
        agent: "",
        writes: false,
      },
      {
        name: "Engineer",
        whenToUse: `${ENGINEER_WHEN} Intended for a local model.`,
        notFor: "Wide documentation research, or reviewing its own change.",
        agent: "",
        instructions: ENGINEER_INSTRUCTIONS,
        writes: true,
        folders: ["src/"],
      },
      {
        name: "Verifier",
        whenToUse: `${VERIFIER_WHEN} Intended for a local model.`,
        notFor: "Writing fixes, or reading a diff line by line.",
        agent: "",
        instructions: VERIFIER_INSTRUCTIONS,
        writes: false,
      },
      {
        name: "Reviewer",
        whenToUse: `${REVIEWER_WHEN} Intended for a strong hosted model.`,
        notFor: "Implementing a fix, or reviewing work it wrote itself.",
        agent: "",
        instructions: REVIEWER_INSTRUCTIONS,
        writes: false,
      },
      {
        name: "Researcher",
        whenToUse: `${RESEARCHER_WHEN} Intended for a strong hosted model.`,
        notFor: "Choosing between two designs, or changing files.",
        agent: "",
        writes: false,
      },
      {
        name: "Analyst",
        whenToUse: `${ANALYST_WHEN} Intended for a strong hosted model.`,
        notFor: "Deciding an architecture, or changing files.",
        agent: "",
        writes: false,
      },
      {
        name: "Consultant",
        whenToUse: `${CONSULTANT_WHEN} Intended for a strong hosted model.`,
        notFor: "Implementation, or a first-pass design.",
        agent: "",
        writes: false,
      },
      {
        name: "Senior Dev",
        whenToUse: `${SENIOR_DEV_WHEN} Intended for a strong hosted model.`,
        notFor: "A first pass at an ordinary change, or reviewing its own work.",
        agent: "",
        writes: true,
        folders: ["src/"],
      },
      {
        name: "Claude",
        whenToUse: `${NAMED_MEMBER_WHEN} Intended for a hosted coding model.`,
        notFor: "Any work the lead may choose by itself.",
        agent: "",
        writes: true,
        selection: "named-only",
        folders: ["src/"],
      },
    ],
    fallbacks: [
      {
        for: ["Researcher", "Analyst", "Reviewer"],
        agent: "pi",
        when: "The hosted runtime is unreachable or rate-limited, and the work can wait for a slower answer.",
      },
    ],
  },
};

/** Every team that ships with the plugin, in the order the panel offers them. */
export const PRESETS: readonly Preset[] = [REFERENCE_TEAM];

/** The preset with this id, or `undefined`. */
export function presetById(id: string): Preset | undefined {
  return PRESETS.find((preset) => preset.id === id);
}

/**
 * The team a new file starts from.
 *
 * The copy records where it came from and is then ordinary data: a later change to the
 * preset, in a later version of the plugin, never reaches a file already created from it
 * (brief 126-128). `structuredClone` is what makes that true rather than assumed.
 */
export function copyPreset(preset: Preset): TeamFile {
  const team = structuredClone(preset.team);
  return { ...team, preset: { id: preset.id, name: preset.name } };
}
