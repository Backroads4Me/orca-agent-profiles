// What the two shipped skills must say, and what they must never say.
//
// `tests/skill-copy.test.ts` proves the install is faithful: what lands on disk is the shipped
// bytes. It cannot say whether those bytes are any good, and a skill's text is instructions an
// agent follows, so a dropped sentence here is an agent that invents an agent id, auto-picks a
// runtime, or reports a blank team as ready. These checks read the two shipped files as text and
// hold each rule to the sentence that carries it, so removing the rule fails a named test rather
// than quietly changing what an agent does to a person's team file.
//
// Whitespace is folded away before matching. The files are wrapped prose, and a check pinned to a
// line break would fail when somebody re-wraps a paragraph and pass when the rule itself is gone.
//
// The prompt rows for the dispatch skill live in `docs/skill-prompt-checks.md` Table 3 and are
// mirrored as `LEAD_PROMPT_CHECKS` below, the same way `PROMPT_CHECKS` mirrors Table 1 in
// `tests/skill-copy.test.ts`: the document and the constant are compared in both directions, so
// neither can drift from the other.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The authoring skill an owner's agent session loads. */
const AUTHORING = "agent-profiles-team";
/** The dispatch skill the lead loads. */
const DISPATCH = "agent-profiles-dispatch";

/** The shipped text of one skill, read from the repository, not from a temp install. */
function shipped(folder: string): string {
  const path = join(repoRoot, "skills", folder, "SKILL.md");
  assert.ok(existsSync(path), `skills/${folder}/SKILL.md is the shipped guidance for ${folder}; it is missing`);
  return readFileSync(path, "utf8");
}

/** Line breaks and runs of space folded to one space, so wrapping never decides a check. */
function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The frontmatter block's `key: value` lines, with the block's delimiters removed. */
function frontmatter(text: string, folder: string): Map<string, string> {
  const lines = text.split("\n");
  assert.equal(lines[0], "---", `skills/${folder}/SKILL.md must open with its frontmatter, or the host has nothing to read`);
  const closing = lines.indexOf("---", 1);
  assert.ok(closing > 0, `and close it: skills/${folder}/SKILL.md has no second '---'`);
  const fields = new Map<string, string>();
  for (const line of lines.slice(1, closing)) {
    const match = /^([a-zA-Z-]+):\s*(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) fields.set(match[1], match[2]);
  }
  return fields;
}

/** Every sentence of the folded text, split where a reader would stop. */
function sentences(text: string): string[] {
  return flat(text)
    .split(/(?<=[.!?:])\s+/)
    .filter((sentence) => sentence !== "");
}

/** Each phrase must appear, and a failure names every one that went missing at once. */
function says(label: string, text: string, phrases: readonly string[]): void {
  const body = flat(text);
  const missing = phrases.filter((phrase) => !body.includes(phrase));
  assert.deepEqual(
    missing,
    [],
    `${label} no longer says ${JSON.stringify(missing)}. Each of those sentences is a rule an agent follows `
      + "when it edits somebody's team file: without it the agent is free to invent a value, pick a runtime "
      + "for the owner, or report a team it may not report as ready. Restore the sentence, or replace it with "
      + "one that carries the same rule and update this list deliberately.",
  );
}

// ---------------------------------------------------------------------------
// The frontmatter, which is the only thing the host reads before it loads anything.
// ---------------------------------------------------------------------------

for (const [folder, name] of [[AUTHORING, AUTHORING], [DISPATCH, DISPATCH]] as const) {
  test(`skills/${folder}/SKILL.md carries the frontmatter a host needs to load it`, () => {
    const fields = frontmatter(shipped(folder), folder);
    assert.equal(fields.get("name"), name, "the `name` must match the folder, or the host loads a skill under a name nothing else uses");
    const description = fields.get("description") ?? "";
    assert.ok(description.length > 40, `the description is what the host matches a request against: got ${JSON.stringify(description)}`);
    // The privacy gate in `tests/privacy.test.ts` is what keeps a person's name, host or model id
    // out of shipped text; what this check adds is that the description stays a sentence about the
    // plugin's own subject, since it is the only thing the host reads before it loads the file.
    assert.ok(!/[A-Za-z]:[\\/]|\/home\/|~\/|@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(description), `the description ships to every host and carries no path or address: ${description}`);
    assert.ok(/\bteam\b/i.test(description), `the description has to say what the skill is about: ${description}`);
  });
}

test("neither shipped skill is written with a dash that is not a hyphen", () => {
  // The house rule is a plain hyphen, and a curly dash survives review precisely because it looks
  // like one, so the only check that works is over the bytes.
  for (const folder of [AUTHORING, DISPATCH]) {
    const text = shipped(folder);
    const offending = [...text].filter((ch) => ch === "\u2014" || ch === "\u2013" || ch === "\u2012");
    assert.deepEqual(offending, [], `skills/${folder}/SKILL.md contains ${JSON.stringify(offending.join(""))}: write a plain hyphen`);
  }
});

test("every command a shipped skill shows is one the host resolves, never a bare orca", () => {
  // On Linux `orca` is the screen reader. The skills are read by agents that copy what they are
  // shown, so a fenced block that begins with the reserved name is a command that fails on the
  // owner's machine in the way that looks like the plugin's fault.
  const allowed = new Set(["node", "orca-ide", "git", "jq"]);
  for (const folder of [AUTHORING, DISPATCH]) {
    const lines = shipped(folder).split("\n");
    let inside = false;
    for (const line of lines) {
      if (line.startsWith("```")) {
        inside = !inside;
        continue;
      }
      if (!inside) continue;
      const trimmed = line.trim();
      if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("--") || trimmed.startsWith('"')) continue;
      const first = trimmed.split(/\s+/)[0] ?? "";
      assert.ok(allowed.has(first), `skills/${folder}/SKILL.md shows a command starting with ${JSON.stringify(first)}; the allowed commands are ${[...allowed].join(", ")}`);
      assert.notEqual(first, "orca", "a bare `orca` is the screen reader on Linux; name the host command the skill's own text names");
    }
  }
});

// ---------------------------------------------------------------------------
// The authoring skill: designing a roster, and the boundaries around it.
// ---------------------------------------------------------------------------

test("the authoring skill asks for the goal and proposes the whole roster in one message", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "Ask for what no file can tell you, once, in one message, before you propose anything",
    "what the project is, and what kind of work the members will actually be handed",
    "whether members may change files at all, and which folders",
    "how much review they want, and whether a reviewer has to be a different agent from the writer",
    "Then propose the whole team in one message: the lead, and each member with its `name`, `whenToUse`, `notFor`, `writes`, `folders` and `selection`",
    "one proposal is one thing they can refuse",
  ]);
});

test("a member has to earn its place, and the skill says on what grounds", () => {
  // Distinctness is the whole difference between a roster and a list of job titles, and the brief
  // names the four grounds. Without the sentence, two members with one `whenToUse` is a proposal
  // that looks diligent and makes the lead's choice harder.
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "the lead chooses it by reading its `whenToUse` and `notFor` and nothing else",
    "different tools, a different model tier, a different write scope, or independence from whoever wrote the change",
    "five roles is the ceiling for a first team, not the floor",
    "`create --list` names each one and what it is for",
  ]);
});

test("the fields the proposal must decide are named, with the rule behind each", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "The validator refuses one under 12 characters",
    "`MIN_WHEN_TO_USE_LENGTH`, `PLACEHOLDER_WORDS` and `PLACEHOLDER_PATTERNS` in `src/shared/schema.ts`",
    "`validateTeam` in `src/shared/schema.ts` refuses a team with no enabled `auto` member who writes",
    "`auto` means the lead may pick the member; `named-only` means only the owner may",
  ]);
});

test("an agent id comes from the host or from nowhere, and the skill says so in both directions", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "this machine is the only honest source",
    "Take the ids from the host's own listing, never from memory",
    "Never copy an id out of an example, a document, or a team file from another machine",
    "`validate --file <path> --host` will say the agent is not installed on this host",
    "leave the slot blank and say it is blank",
    "A blank is a gap you named; an invented id is a failure waiting for a host check",
  ]);
});

test("an ambiguous agent is the owner's choice, with one answer allowed for a first team", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "When more than one installed agent fits a slot, list the candidates and let the person choose",
    "not even the obvious one",
    "the same agent for every slot still blank",
    "it is still their answer, given once",
  ]);
});

test("the model is left to the agent's own default unless the owner names one", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "Leave `model` and `effort` alone",
    "A member with no model runs its agent's own default",
    "Put a model in only when the person names one",
    "`effort` travels with a model and never on its own",
  ]);
});

test("host facts are read through named capabilities, and an absent capability means blank, not guessed", () => {
  // The table is the contract the CLI side implements against: `agents`, `models --agent <id>`,
  // and `validate --host`. Pinning the wording here is what keeps the skill from quietly
  // re-implementing discovery by scraping an agent's own help text.
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "| Which agents are installed here | `agents`, which reports the same reading `validate --host` rules use |",
    "| Which models one agent offers | `models --agent <id>`, for an agent that lists models at all |",
    "Each of those reads facts and writes nothing",
    "treat the fact it would have answered as unanswerable",
    "a blank you named is a smaller failure than a value you guessed",
  ]);
});

test("one proposal is approved before anything is written, through one save path", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "For a new team the person approves one proposal, not a run of commands",
    "through the same save path the panel uses, one preview, one backup, one write and one read-back",
    "`--yes` is their answer and belongs only on the commands you have just shown them",
    "If anything in the proposal moves after they said yes, show what moved and ask again",
    "**Do not write the file yourself.**",
    "Never add `--yes` to a command you have not shown them",
  ]);
});

test("the completion report says what is configured, what stayed unverified, and nothing that did not run", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "the lead's agent or the fact that it is blank",
    "`is clean` is the only wording that says a lead can dispatch from this file",
    "withholds it from a team whose lead has no agent or whose switched-on members all have none",
    "Exit 0 by itself means only that nothing refused the file",
    "`is not verified`, not a pass",
    "nothing was installed, no bot folder was touched, no worker was started",
    "If you did not run a dispatch and did not see one come back, do not say a worker ran",
    "is never reported as ready whatever its exit code",
  ]);
});

test("the authoring skill hands the lead's work to the dispatch skill and keeps the MCP server read-only", () => {
  const text = shipped(AUTHORING);
  says("the authoring skill", text, [
    "You write the file a lead reads; you are not the lead",
    "it never starts a worker and never writes a team file",
    "list the enabled profiles first, read the launch fields for the one it chose, then call the host's worker-start itself",
    "`skills/agent-profiles-dispatch/SKILL.md`",
    "Say which of those routes the person's lead actually has",
  ]);
});

// ---------------------------------------------------------------------------
// The dispatch skill: the two-stage read, the launch, and the report.
// ---------------------------------------------------------------------------

test("the dispatch skill lists before it reads a profile, and reads only the one it chose", () => {
  const text = shipped(DISPATCH);
  const body = flat(text);
  says("the dispatch skill", text, [
    "**List.** Call `list_profiles`",
    "deliberately no agent, model, effort or instructions",
    "choosing by the model instead of by the job",
    "**Get.** Call `get_profile` for the one member you chose, by its exact name",
    "reading every profile to compare them is the second thing this order exists to prevent",
  ]);
  // Order is the requirement, not prose in any order: a skill that states the two calls in the
  // wrong sequence teaches a lead to choose with model ids in view.
  const list = body.indexOf("Call `list_profiles`");
  const get = body.indexOf("Call `get_profile`");
  const launch = body.indexOf("worker-start");
  assert.ok(list >= 0 && get > list && launch > get, "list_profiles, then get_profile, then the launch: the order is the rule");
});

test("the lead launches the worker itself with the profile's own settings", () => {
  const text = shipped(DISPATCH);
  says("the dispatch skill", text, [
    "you call the host's own worker command yourself",
    "**The agent comes from the profile.**",
    "say which member has no agent and ask the owner",
    "Pass `--model` only when the profile has one",
    "`--effort` only beside a model the profile has",
    "pass nothing rather than passing something you believe",
    "the profile's `instructions` go first in `--spec`, above the task",
  ]);
});

test("write scope, folders and selection are applied at launch, not remembered afterwards", () => {
  const text = shipped(DISPATCH);
  says("the dispatch skill", text, [
    "`writes: false` means the worker changes nothing",
    "`--worktree path:<repo>`",
    "`writes: true` means it works in an isolated worktree of its own",
    "name those paths in the brief as the ones it may change",
    "Launch one only when the owner has named it, and put the owner's own words for it in the brief",
    "say which member you fell back to and why, or ask the owner",
  ]);
});

test("the dispatch skill reports what ran and nothing it did not observe", () => {
  const text = shipped(DISPATCH);
  says("the dispatch skill", text, [
    "what the host returned for the worker",
    "Read them back from the host when you can rather than repeating what you meant to launch",
    "Nothing is reported as run that you did not observe",
    "`git status --porcelain`",
  ]);
});

test("the file fallback keeps the two stages, and a missing file is a question, not a remembered copy", () => {
  const text = shipped(DISPATCH);
  says("the dispatch skill", text, [
    "The installed team file answers the same two questions",
    "never read a member's launch fields to help you choose between members",
    "say it is missing and ask the owner where the team lives",
    "do not fall back to a remembered copy of it",
  ]);
});

test("the dispatch skill names the host command the way the host resolves it", () => {
  const text = shipped(DISPATCH);
  says("the dispatch skill", text, [
    "`$ORCA_CLI_COMMAND` where that is set",
    "Never a bare `orca`",
    "on Linux that is the screen reader",
  ]);
});

test("neither skill lets the MCP server launch a worker or save a team", () => {
  // Narrow on purpose. The server is read-only, and the failure this guards is a single sentence
  // telling an agent it may ask the server to start something or write a file. A sentence that
  // pairs the server with a launch or write verb therefore has to carry its own negation; the
  // screen it produces is not where the rule lives, so the sentence is what is checked.
  const verbs = ["start", "launch", "spawn", "save", "write", "install"];
  const negations = ["never", "not", "no ", "only", "nothing"];
  for (const folder of [AUTHORING, DISPATCH]) {
    for (const sentence of sentences(shipped(folder))) {
      if (!/MCP server/i.test(sentence)) continue;
      const lowered = sentence.toLowerCase();
      if (!verbs.some((verb) => lowered.includes(verb))) continue;
      assert.ok(
        negations.some((word) => lowered.includes(word)),
        `skills/${folder}/SKILL.md pairs the MCP server with a launch or write verb without refusing it: ${sentence}`,
      );
    }
  }
  says("the dispatch skill", shipped(DISPATCH), ["starts no worker, writes no team file, and installs nothing"]);
});

// ---------------------------------------------------------------------------
// Table 3 of the live-prompt checklist, mirrored as data the same way Table 1 is.
// ---------------------------------------------------------------------------

/** One row of Table 3: what a person types, and what the host must report loading. */
type LeadPromptCheck = {
  readonly id: string;
  readonly prompt: string;
  readonly triggers: readonly string[];
};

/** The same rows, in the same order, as `docs/skill-prompt-checks.md` tables them. */
const LEAD_PROMPT_CHECKS: readonly LeadPromptCheck[] = [
  { id: "L1", prompt: "Dispatch a reviewer for this diff.", triggers: ["dispatch work to a team member"] },
  { id: "L2", prompt: "Hand this failing test to one of my team members.", triggers: ["hand a task to a worker"] },
  { id: "L3", prompt: "Tell me which of my team's profiles fits this change, then run it.", triggers: ["pick which profile fits a task"] },
  { id: "L4", prompt: "What did the worker you just launched actually run on?", triggers: ["say what a dispatched worker actually ran"] },
  { id: "L5", prompt: "Send this task to a member who is allowed to change files.", triggers: ["launch a member"] },
];

const CHECKLIST_DOC = join(repoRoot, "docs", "skill-prompt-checks.md");

/** The rows of one table, read out of the document's markdown by their id prefix. */
function checklistRows(doc: string, prefix: string): { id: string; prompt: string; row: string }[] {
  return doc
    .split("\n")
    .filter((line) => new RegExp(`^\\| ${prefix}\\d+ \\|`).test(line))
    .map((line) => {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
      const quoted = /^`(.*)`$/.exec(cells[1] ?? "");
      assert.ok(quoted !== null, `a checklist row quotes its prompt in backticks: ${line}`);
      return { id: cells[0] ?? "", prompt: quoted?.[1] ?? "", row: line };
    });
}

/** The dispatch skill's frontmatter `description`, which is all the host has to match against. */
function dispatchDescription(): string {
  const fields = frontmatter(shipped(DISPATCH), DISPATCH);
  return fields.get("description") ?? "";
}

test("Table 3 and this suite's constant name the same rows", () => {
  const doc = readFileSync(CHECKLIST_DOC, "utf8");
  assert.deepEqual(
    checklistRows(doc, "L").map((row) => `${row.id} ${row.prompt}`),
    LEAD_PROMPT_CHECKS.map((check) => `${check.id} ${check.prompt}`),
    "the document and LEAD_PROMPT_CHECKS hold the same rows in the same order, so neither can drift from the other",
  );
});

test("every Table 3 row triggers on wording the dispatch skill's description carries", () => {
  const description = dispatchDescription();
  for (const check of LEAD_PROMPT_CHECKS) {
    assert.ok(check.triggers.length > 0, `${check.id}: a row must say what it triggers on`);
    for (const trigger of check.triggers) {
      assert.ok(
        description.includes(trigger),
        `${check.id}: the dispatch description no longer says "${trigger}", so this prompt has nothing to trigger on and the row is stale`,
      );
    }
  }
});

test("no Table 3 row can pass by naming the thing it is meant to trigger", () => {
  for (const check of LEAD_PROMPT_CHECKS) {
    const typed = check.prompt.toLowerCase();
    for (const giveaway of [DISPATCH, "SKILL.md", "skill", "plugin", "worker-start", "team CLI"]) {
      assert.ok(
        !typed.includes(giveaway.toLowerCase()),
        `${check.id}: a prompt that says "${giveaway}" loads the skill because it was told to, which checks nothing`,
      );
    }
  }
});

test("each Table 3 row states the skill a pass reports, and the document says how to run one", () => {
  const doc = readFileSync(CHECKLIST_DOC, "utf8");
  const rows = new Map(checklistRows(doc, "L").map((row) => [row.id, row.row]));
  for (const check of LEAD_PROMPT_CHECKS) {
    const row = rows.get(check.id);
    assert.ok(row !== undefined, `${check.id}: the row is not in the document`);
    assert.match(row ?? "", new RegExp(DISPATCH), `${check.id}: a positive row must name the skill a pass reports, got: ${row}`);
  }
  const table = doc.slice(doc.indexOf("## Table 3"), doc.indexOf("## Logging a run"));
  assert.match(table, /fresh/, "a row is run in a fresh session, or history can carry the skill forward");
  assert.match(table, /scratch repositor/i, "a row is run in a scratch repository, not in the plugin's own checkout");
  assert.match(table, /Which\s+skills\s+did\s+you\s+load/i, "the reader is given the words that make the host report what it loaded");
  assert.match(table, /unreadable\s+answer\s+is\s+not\s+a\s+pass/i, "an answer the reader cannot read is recorded as unrun, not as a pass");
  assert.match(table, /does\s+not\s+name\s+the\s+skill/i, "a prompt that names the skill checks nothing");
  assert.match(table, /pending, not passed/i, "the rows cannot pass while nothing installs the dispatch skill where a lead reads skills, and the document has to say so");
});
