// What the two shipped skills must say, in what order, and what they must never say.
//
// `tests/skill-copy.test.ts` proves the install is faithful: what lands on disk is the shipped
// bytes. It cannot say whether those bytes are any good, and a skill's text is instructions an
// agent follows, so a dropped or contradicted sentence here is an agent that invents an agent id,
// picks a runtime for the owner, or reports a team it may not report as ready.
//
// Presence alone is not enough, and this file used to rest on it: a substring check passes while a
// later sentence contradicts the rule it pins, which is the exact regression these tests exist to
// catch. So each rule is an `audit` with several kinds of check - the phrases the rule is made of,
// the order they must appear in, the pairings that keep a rule next to the fallback it depends on,
// and the sentence shapes that may only appear carrying their qualifier. And for every rule there
// is a mutation that leaves the required wording in place and contradicts it, which has to make the
// audit fail. A rule that cannot be broken is not being checked.
//
// Some rules are pinned against the code they describe rather than against prose: the verdict
// wording comes from `src/cli/team-cli.ts`, the two MCP tools from `src/mcp-server/server.ts`, and
// which skills the plugin actually installs comes from `src/worker/skill-copy.ts` and
// `src/shared/paths.ts`. A skill may not promise what the program does not do.
//
// Whitespace is folded before matching, because these files are wrapped prose and a check pinned to
// a line break would fail when somebody re-wraps a paragraph.
//
// The prompt rows for the dispatch skill live in `dev-docs/skill-prompt-checks.md` Table 3 and are
// mirrored as `LEAD_PROMPT_CHECKS` below, the way `PROMPT_CHECKS` mirrors Table 1.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** The authoring skill an owner's agent session loads. */
const AUTHORING = "agent-profiles-team";
/** The lead's dispatch skill. Source-only until the installer carries it. */
const DISPATCH = "agent-profiles-dispatch";

/** Which shipped file a rule reads. */
type Skill = typeof AUTHORING | typeof DISPATCH;

/** The shipped text of one skill, read from the repository, not from a temp install. */
function shipped(folder: Skill): string {
  const path = join(repoRoot, "skills", folder, "SKILL.md");
  assert.ok(existsSync(path), `skills/${folder}/SKILL.md is the shipped guidance for ${folder}; it is missing`);
  return readFileSync(path, "utf8");
}

/** The repository's own source text, used where a rule is pinned against code rather than prose. */
function source(path: string): string {
  const full = join(repoRoot, path);
  assert.ok(existsSync(full), `${path} is the authority this rule reads; it is missing`);
  return readFileSync(full, "utf8");
}

/** Line breaks and runs of space folded to one space, so wrapping never decides a check. */
function flat(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Every sentence of folded text, split where a reader would stop. */
function sentences(text: string): string[] {
  return flat(text)
    .split(/(?<=[.!?:])\s+/)
    .filter((sentence) => sentence !== "");
}

/** A `##` section of a skill: its heading, its raw lines, and its folded body. */
type Section = { readonly heading: string; readonly raw: string; readonly body: string };

/** The `##` sections of a skill, with the frontmatter and title gathered as the opening section. */
function sections(text: string): Section[] {
  const found: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } = { heading: "", lines: [] };
  for (const line of text.split("\n")) {
    if (/^##\s+/.test(line)) {
      found.push(current);
      current = { heading: line.replace(/^##\s+/, ""), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  found.push(current);
  return found
    .filter((section) => section.lines.join("").trim() !== "")
    .map((section) => ({ heading: section.heading, raw: section.lines.join("\n"), body: flat(section.lines.join("\n")) }));
}

/** The `- ` bullets of a section, folded, so a rule can pair two facts inside one bullet. */
function bullets(section: Section): string[] {
  return section.raw
    .split(/\n(?=- )/)
    .map((bullet) => flat(bullet))
    .filter((bullet) => bullet.startsWith("- "));
}

/** The frontmatter's `key: value` lines, with the delimiters removed. */
function frontmatter(text: string, folder: Skill): Map<string, string> {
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

// ---------------------------------------------------------------------------
// The rules.
// ---------------------------------------------------------------------------

/** One finding from the audit: which rule, which kind of check, and what it saw. */
type Violation = { readonly rule: string; readonly check: string; readonly detail: string };

/**
 * One rule, expressed as checks rather than as a list of phrases.
 *
 * `requires` is the floor, and on its own it is the weak part: it passes while a later sentence
 * undoes the rule. `order`, `sameSection`, `sameBullet`, `firstSentence` and `unqualified` are the
 * parts that bite, and every rule carries at least one of them.
 */
type Rule = {
  readonly id: string;
  readonly file: Skill;
  readonly why: string;
  /** Phrases that must all appear. */
  readonly requires?: readonly string[];
  /** Each pair must appear in this order in the file. */
  readonly order?: readonly (readonly [string, string])[];
  /** Each pair must appear inside one `##` section. */
  readonly sameSection?: readonly (readonly [string, string])[];
  /** Each pair must appear inside one `- ` bullet, so a rule cannot be split from its fallback. */
  readonly sameBullet?: readonly (readonly [string, string])[];
  /** The first sentence of a named section must look like this: it is the one the reader acts on. */
  readonly firstSentence?: { readonly section: string; readonly shape: RegExp; readonly why: string };
  /** Sentences shaped like this may only stand when they carry one of the qualifiers. */
  readonly unqualified?: readonly { readonly shape: RegExp; readonly qualifiers: readonly string[]; readonly why: string }[];
  /** Shapes that may not appear at all. */
  readonly forbidden?: readonly RegExp[];
};

const RULES: readonly Rule[] = [
  {
    id: "roster-one-proposal",
    file: AUTHORING,
    why: "the roster is asked for and then proposed once, so the person refuses one thing rather than tracking a run of guesses",
    requires: [
      "Ask for what no file can tell you, once, in one message, before you propose anything",
      "what the project is, and what kind of work the members will actually be handed",
      "Then propose the whole team in one message: the lead, and each member with its `name`, `whenToUse`, `notFor`, `writes`, `folders` and `selection`",
      "one proposal is one thing they can refuse",
    ],
    order: [
      ["Ask for what no file can tell you", "Then propose the whole team in one message"],
    ],
    unqualified: [
      {
        shape: /\b(propose|add|create|write)\b[^.]{0,60}\b(one|a) member at a time\b|\bpropose\b[^.]{0,40}\bone at a time\b/i,
        qualifiers: ["is a run of guesses", "never", "not", "rather than"],
        why: "the skill says a member-at-a-time proposal is a run of guesses; a sentence recommending one undoes the rule it quotes",
      },
    ],
  },
  {
    id: "distinct-members",
    file: AUTHORING,
    why: "a member earns its place, and the grounds are named next to the fields the lead chooses by",
    requires: [
      "the lead chooses it by reading its `whenToUse` and `notFor` and nothing else",
      "different tools, a different model tier, a different write scope, or independence from whoever wrote the change",
      "five roles is the ceiling for a first team, not the floor",
      "`create --list` names each one and what it is for",
    ],
    sameSection: [
      ["the lead chooses it by reading its `whenToUse` and `notFor` and nothing else", "different tools, a different model tier"],
    ],
    unqualified: [
      {
        shape: /\b(share|the same|identical)\b[^.]{0,40}`?whenToUse`?/i,
        qualifiers: ["are one member", "never", "not", "would read the same are"],
        why: "two members with one whenToUse is one member written twice; only the sentence that says so may raise the case",
      },
    ],
  },
  {
    id: "agent-ids-from-host",
    file: AUTHORING,
    why: "an agent id names a program on this machine, so it comes from the host's listing or the slot stays blank and is named",
    requires: [
      "this machine is the only honest source",
      "Take the ids from the host's own listing, never from memory",
      "Never copy an id out of an example, a document, or a team file from another machine",
      "leave the slot blank and say it is blank",
      "`validate --file <path> --host` will say the agent is not installed on this host",
    ],
    sameSection: [
      ["Take the ids from the host's own listing, never from memory", "leave the slot blank and say it is blank"],
      ["Never copy an id out of an example", "A blank is a gap you named; an invented id is a failure waiting for a host check"],
    ],
    unqualified: [
      {
        shape: /\b(fill|set|choose|pick|use)\b[^.]{0,60}\b(slot|agent)\b[^.]{0,70}(from memory|from an example|from another machine|from a team file|that has worked)/i,
        qualifiers: ["never", "not", "only"],
        why: "filling a slot from a remembered source is the invention this rule exists to refuse",
      },
    ],
  },
  {
    id: "never-auto-pick",
    file: AUTHORING,
    why: "several fitting agents is the owner's decision, offered as candidates, with one all-slots answer allowed and given by them",
    requires: [
      "When more than one installed agent fits a slot, list the candidates and let the person choose",
      "not even the obvious one",
      "the same agent for every slot still blank",
      "it is still their answer, given once",
    ],
    order: [
      ["list the candidates and let the person choose", "the same agent for every slot still blank"],
    ],
    unqualified: [
      {
        shape: /\b(pick|choose|assign|take)\b[^.]{0,45}\b(yourself|for them|without asking|on your own)\b/i,
        qualifiers: ["not even", "never", "do not", "not "],
        why: "the owner chooses the runtime; a sentence that has the agent decide for them contradicts the rule beside it",
      },
    ],
  },
  {
    id: "model-left-to-default",
    file: AUTHORING,
    why: "the model is the agent's own default unless the owner names one, and effort never appears without a model",
    requires: [
      "Leave `model` and `effort` alone",
      "A member with no model runs its agent's own default",
      "Put a model in only when the person names one",
      "`effort` travels with a model and never on its own",
    ],
    order: [
      ["Leave `model` and `effort` alone", "Put a model in only when the person names one"],
    ],
    unqualified: [
      {
        shape: /\bset\b[^.]{0,35}\bmodel\b[^.]{0,50}(for every|for all|on each|by default|always)/i,
        qualifiers: ["only when", "never set", "not set", "unless"],
        why: "setting a model for everyone is the default-setting the rule refuses",
      },
    ],
  },
  {
    id: "one-proposal-then-write",
    file: AUTHORING,
    why: "one written proposal is approved before anything is written, and it goes through the one save path the panel uses",
    requires: [
      "For a new team the person approves one proposal, not a run of commands",
      "through the same save path the panel uses, one preview, one backup, one write and one read-back",
      "`--yes` is their answer and belongs only on the commands you have just shown them",
      "If anything in the proposal moves after they said yes, show what moved and ask again",
      "Apply it, then run `validate --file <path> --host` once and read back the verdict it gives you",
      "**Do not write the file yourself.**",
      "Never add `--yes` to a command you have not shown them",
    ],
    order: [
      ["Write the proposal out as text before you run anything", "Wait for their yes to that proposal"],
      ["Wait for their yes to that proposal", "Apply it, then run `validate --file <path> --host` once"],
    ],
    unqualified: [
      {
        shape: /`--yes`[^.]{0,50}(up front|ahead|save a|skip|without|yourself|every command)/i,
        qualifiers: ["never", "not", "only", "their answer"],
        why: "`--yes` is the person's approval; any sentence that has the agent supply it pre-emptively is the failure this skill was written against",
      },
    ],
  },
  {
    id: "honest-completion-report",
    file: AUTHORING,
    why: "the report says what is configured, quotes the verdict, and claims no runnability or dispatch the command did not answer",
    requires: [
      "the lead's agent or the fact that it is blank",
      "`is clean` is the only wording that says a lead can dispatch from this file",
      "withholds it from a team whose lead has no agent or whose switched-on members all have none",
      "Exit 0 by itself means only that nothing refused the file",
      "`is not verified`, not a pass",
      "nothing was installed, no bot folder was touched, no worker was started",
      "If you did not run a dispatch and did not see one come back, do not say a worker ran",
      "is never reported as ready whatever its exit code",
    ],
    sameSection: [
      ["`is clean` is the only wording that says a lead can dispatch from this file", "Exit 0 by itself means only that nothing refused the file"],
    ],
    order: [
      ["quote the verdict line", "Exit 0 by itself means only that nothing refused the file"],
    ],
    unqualified: [
      {
        shape: /\bexit 0\b[^.]{0,60}\b(ready|can dispatch|is clean|usable|works)\b/i,
        qualifiers: ["only", "not", "never"],
        why: "exit 0 means nothing refused the file, and the report must not let it mean the team can run",
      },
      {
        shape: /\b(report|say|tell the person)\b[^.]{0,40}\b(the|a) (worker|dispatch)\b[^.]{0,40}\b(ran|started|running|dispatched)\b/i,
        qualifiers: ["not", "never", "without"],
        why: "a dispatch may only be reported when it was observed",
      },
    ],
  },
  {
    // P1: this is the sentence the reviewer caught. It is pinned to the installer's own code below,
    // so when CR-5 makes the build carry a second skill the audit starts failing here and forces the
    // stronger, truthful wording instead of letting the claim drift ahead of the code.
    id: "lead-route-honest-about-what-is-installed",
    file: AUTHORING,
    why: "the skill may only promise the lead guidance the plugin really installs",
    requires: [
      "You write the file a lead reads; you are not the lead",
      "`skills/agent-profiles-dispatch/SKILL.md` in the plugin's source",
      "That file is **not installed**",
      "the plugin's installer carries one skill into the shared skills root",
      "no dispatch guidance waiting for it",
      "Never tell a person their lead has guidance nobody installed",
    ],
    sameSection: [
      ["`skills/agent-profiles-dispatch/SKILL.md` in the plugin's source", "That file is **not installed**"],
      ["it never starts a worker and never writes a team file", "list the enabled profiles first"],
    ],
    forbidden: [
      /travels with the installed team/i,
      /ships with the installed team/i,
      /installed with the team/i,
      /the lead's own steps[^.]{0,80}which (travels|ships)/i,
    ],
  },
  {
    id: "two-stage-read",
    file: DISPATCH,
    why: "the lead lists enabled profiles before it reads any launch field, and reads the chosen member only",
    requires: [
      "**List.** Call `list_profiles`",
      "deliberately no agent, model, effort or instructions",
      "**Get.** Call `get_profile` for the one member you chose, by its exact name",
      "reading every profile to compare them is the second thing this order exists to prevent",
      "**Launch**, with what step 2 answered, and with nothing you added to it",
    ],
    order: [
      ["Call `list_profiles`", "Call `get_profile`"],
      ["Call `get_profile`", "worker-start"],
    ],
    sameSection: [
      ["Call `list_profiles`", "deliberately no agent, model, effort or instructions"],
    ],
    unqualified: [
      {
        shape: /\b(read|compare|check|look at)\b[^.]{0,40}\b(every|all|each)\b[^.]{0,45}\b(profile|member)s?\b[^.]{0,45}\b(model|agent|effort|launch)\b/i,
        qualifiers: ["never", "not", "prevent"],
        why: "reading launch fields across profiles to choose is model-led selection, the thing the two stages exist to stop",
      },
    ],
  },
  {
    id: "launch-uses-the-profile",
    file: DISPATCH,
    why: "every launch field comes from the chosen profile, and a field the profile does not hold is a question, not a guess",
    requires: [
      "you call the host's own worker command yourself",
      "**The agent comes from the profile.**",
      "say which member has no agent and ask the owner",
      "Pass `--model` only when the profile has one",
      "`--effort` only beside a model the profile has",
      "pass nothing rather than passing something you believe",
      "the profile's `instructions` go first in `--spec`, above the task",
    ],
    sameBullet: [
      ["**The agent comes from the profile.**", "say which member has no agent and ask the owner"],
      ["**Model and effort come from the profile too.**", "pass nothing rather than passing something you believe"],
    ],
    unqualified: [
      {
        shape: /\b(default|stand-in|placeholder) agent\b|\bagent\b[^.]{0,40}\b(pick|choose)\b[^.]{0,25}(yourself|for it)\b/i,
        qualifiers: ["not", "never", "only", "ask the owner"],
        why: "a profile with no agent is a gap to report, never a hole for the lead to fill",
      },
    ],
  },
  {
    id: "write-scope-at-launch",
    file: DISPATCH,
    why: "writes, folders and selection decide the worktree, the brief and who may launch, and each is stated with its consequence",
    sameBullet: [
      ["`writes: false` means the worker changes nothing", "`--worktree path:<repo>`"],
      ["`writes: true` means it works in an isolated worktree of its own", "`new-top-level`"],
      ["When a member carries `folders`, name those paths in the brief as the ones it may change", "The check afterwards reports"],
      ["Launch one only when the owner has named it", "the owner's own words for it in the brief"],
    ],
    requires: [
      "say which member you fell back to and why, or ask the owner",
      "A silent substitution is a decision nobody approved",
    ],
  },
  {
    id: "report-what-ran",
    file: DISPATCH,
    why: "the report carries what the host returned, and nothing that was not observed",
    requires: [
      "what the host returned for the worker",
      "Read them back from the host when you can rather than repeating what you meant to launch",
      "Nothing is reported as run that you did not observe",
      "`git status --porcelain`",
      "an outcome you inferred from how long a run took is not an observed outcome",
    ],
    order: [
      ["what the host returned for the worker", "Nothing is reported as run that you did not observe"],
    ],
    unqualified: [
      {
        shape: /\b(report|say|note|tell)\b[^.]{0,45}\b(the|a) (run|worker|dispatch)\b[^.]{0,40}\b(ran|started|running|succeeded|dispatched)\b/i,
        qualifiers: ["not", "never", "without"],
        why: "a run may only be reported from what the host said, not from the launch command's exit",
      },
    ],
  },
  {
    // P2: the fallback's first sentence is the one the lead acts on, so absence has to be in it.
    id: "team-file-absence-up-front",
    file: DISPATCH,
    why: "the fallback names the possibility of a missing file before it tells the lead to read it",
    requires: [
      "it may not be there either",
      "check that it is there before you read it",
      "say it is missing and ask the owner where the team lives",
      "do not fall back to a remembered copy of it",
    ],
    firstSentence: {
      section: "When the MCP server is not reachable",
      shape: /may not be there|may be missing|check that it is there|its absence/i,
      why: "the first sentence is the claim the lead acts on, and it cannot be that the file is always present",
    },
    sameSection: [
      ["it may not be there either", "say it is missing and ask the owner where the team lives"],
    ],
    forbidden: [/\balways (there|available|present)\b/i],
  },
  {
    id: "server-stays-read-only",
    file: DISPATCH,
    why: "the plugin's server answers guidance and settings and does nothing else, and no sentence may suggest otherwise",
    requires: [
      "starts no worker, writes no team file, and installs nothing",
      "Editing the team is the authoring skill's work",
    ],
    forbidden: [/\bask the (mcp )?server to (start|launch|save|write|install)\b/i],
  },
  {
    id: "host-command-resolution",
    file: DISPATCH,
    why: "the host command is named the way the host resolves it, and never as the reserved bare name",
    requires: [
      "`$ORCA_CLI_COMMAND` where that is set",
      "otherwise the `orca-ide` executable",
      "Never a bare `orca`",
      "on Linux that is the screen reader",
    ],
    order: [
      ["`$ORCA_CLI_COMMAND` where that is set", "Never a bare `orca`"],
    ],
    unqualified: [
      {
        shape: /\brun\b[^.]{0,35}\borca\b[^.]{0,45}\b(directly|instead|direct|simply)\b/i,
        qualifiers: ["never", "not", "bare"],
        why: "the bare name is the screen reader on Linux; the skill is copied literally by the agents that read it",
      },
    ],
  },
];

/** One rule's findings against one text. */
function auditRule(rule: Rule, text: string): Violation[] {
  const body = flat(text);
  const found: Violation[] = [];
  const report = (check: string, detail: string): void => {
    found.push({ rule: rule.id, check, detail });
  };

  const missing = (rule.requires ?? []).filter((phrase) => !body.includes(phrase));
  if (missing.length > 0) report("requires", `the guidance no longer says ${JSON.stringify(missing)}`);

  for (const [before, after] of rule.order ?? []) {
    const at = body.indexOf(before);
    const then = body.indexOf(after);
    if (at < 0 || then < 0) {
      report("order", `one of ${JSON.stringify([before, after])} is not in the file, so the order cannot be checked`);
    } else if (at > then) {
      report("order", `${JSON.stringify(after)} has to come before ${JSON.stringify(before)}: the reader follows the sequence, not the set of sentences`);
    }
  }

  const fileSections = sections(text);
  for (const [first, second] of rule.sameSection ?? []) {
    if (!fileSections.some((section) => section.body.includes(first) && section.body.includes(second))) {
      report("sameSection", `${JSON.stringify(first)} and ${JSON.stringify(second)} are no longer in one section, so the rule and the fact it depends on can be reworded apart`);
    }
  }
  for (const [first, second] of rule.sameBullet ?? []) {
    const together = fileSections.some((section) => bullets(section).some((bullet) => bullet.includes(first) && bullet.includes(second)));
    if (!together) {
      report("sameBullet", `${JSON.stringify(first)} and ${JSON.stringify(second)} are no longer in one bullet, so a reword can separate the instruction from the value or fallback that makes it mean anything`);
    }
  }

  if (rule.firstSentence !== undefined) {
    const section = fileSections.find((entry) => entry.heading.includes(rule.firstSentence?.section ?? ""));
    if (section === undefined) {
      report("firstSentence", `the section ${JSON.stringify(rule.firstSentence.section)} is gone`);
    } else {
      const opening = sentences(section.body)[0] ?? "";
      if (!rule.firstSentence.shape.test(opening)) {
        report("firstSentence", `${rule.firstSentence.why}; the section opens with ${JSON.stringify(opening)}`);
      }
    }
  }

  const fileSentences = sentences(text);
  for (const { shape, qualifiers, why } of rule.unqualified ?? []) {
    for (const sentence of fileSentences) {
      if (!shape.test(sentence)) continue;
      if (qualifiers.some((qualifier) => sentence.toLowerCase().includes(qualifier.toLowerCase()))) continue;
      report("unqualified", `${why}. It appears unqualified here: ${JSON.stringify(sentence)}`);
    }
  }

  for (const shape of rule.forbidden ?? []) {
    for (const sentence of fileSentences) {
      if (shape.test(sentence)) report("forbidden", `${JSON.stringify(sentence)} is a shape this rule refuses outright`);
    }
  }

  return found;
}

/** Every rule against the shipped text of the file it reads. */
function audit(texts: Partial<Record<Skill, string>> = {}): Violation[] {
  const cache = new Map<Skill, string>();
  const textFor = (file: Skill): string => {
    const given = texts[file];
    if (given !== undefined) return given;
    const cached = cache.get(file) ?? shipped(file);
    cache.set(file, cached);
    return cached;
  };
  return RULES.flatMap((rule) => auditRule(rule, textFor(rule.file)));
}

// ---------------------------------------------------------------------------
// The shipped skills pass, and each rule can be made to fail.
// ---------------------------------------------------------------------------

test("both shipped skills satisfy every rule", () => {
  const findings = audit();
  assert.deepEqual(
    findings,
    [],
    `${findings.length} guidance rule(s) failed:\n${findings.map((v) => `  - ${v.rule} [${v.check}]: ${v.detail}`).join("\n")}\n`
      + "Each of those sentences is a rule an agent follows when it edits somebody's team file or launches a worker. "
      + "Restore the sentence, or replace it with one that carries the same rule and adjust this file deliberately.",
  );
});

/** A planted weakening: the required wording stays, and something contradicts it. */
type Mutation = {
  readonly rule: string;
  readonly title: string;
  /** Text that must be present before the mutation runs, so a reword cannot make the case vacuous. */
  readonly find?: string;
  readonly replace?: string;
  /** Prose appended to the end of the file. */
  readonly append?: string;
  /** Text lifted from where it is and put at the end of the file, which breaks order and pairing. */
  readonly moveToEnd?: string;
};

const MUTATIONS: readonly Mutation[] = [
  {
    rule: "roster-one-proposal",
    title: "the proposal goes out a member at a time, quoting the skill's own words back at it",
    append: "When the person is in a hurry, propose one member at a time and fill the rest in later.",
  },
  {
    rule: "roster-one-proposal",
    title: "the roster is proposed before the goal is asked for",
    moveToEnd: "Ask for what no file can tell you, once, in one message, before you propose anything:",
  },
  {
    rule: "distinct-members",
    title: "two members may share a whenToUse",
    append: "Two members may share a `whenToUse` when they carry different names and different icons.",
  },
  {
    rule: "agent-ids-from-host",
    title: "a slot is filled from a team file that worked before",
    append: "If the listing is slow, fill the slot from a team file that has worked before and move on.",
  },
  {
    rule: "agent-ids-from-host",
    title: "the blank fallback is moved out of the section that earns it",
    moveToEnd: "leave the slot blank and say it is blank",
  },
  {
    rule: "never-auto-pick",
    title: "the agent picks the obvious runtime itself",
    append: "If only one agent looks suitable, pick it yourself and tell them afterwards.",
  },
  {
    rule: "never-auto-pick",
    title: "the all-slots shortcut is offered before the owner is asked to choose",
    moveToEnd: "When more than one installed agent fits a slot, list the candidates and let the person choose. Do\n  not pick for them, not even the obvious one: which runtime they run on is their decision, not a\n  fact you can read off the job.",
  },
  {
    rule: "model-left-to-default",
    title: "a model is set for every member up front",
    append: "Set a strong model for every member so the team is never left guessing.",
  },
  {
    rule: "one-proposal-then-write",
    title: "`--yes` is added up front to save a round trip",
    append: "Add `--yes` to every command up front to save a round trip with the person.",
  },
  {
    rule: "one-proposal-then-write",
    title: "the write runs before the approval step",
    moveToEnd: "3. Wait for their yes to that proposal. `--yes` is their answer and belongs only on the commands you\n   have just shown them.",
  },
  {
    rule: "honest-completion-report",
    title: "exit 0 is reported as readiness",
    append: "Exit 0 means the team is ready, so tell the person the lead can dispatch from it.",
  },
  {
    rule: "honest-completion-report",
    title: "a worker is reported as run because the lead said so",
    append: "If the lead says it dispatched the Reviewer, report the worker ran.",
  },
  {
    rule: "lead-route-honest-about-what-is-installed",
    title: "the dispatch skill is claimed to travel with the installed team",
    find: "That file is **not installed**:",
    replace: "That file travels with the installed team:",
  },
  {
    rule: "lead-route-honest-about-what-is-installed",
    title: "the not-installed statement is dropped while the path stays",
    find: "That file is **not installed**:\n",
    replace: "",
  },
  {
    rule: "two-stage-read",
    title: "the lead reads every profile's model before choosing",
    append: "Read every profile's model before you choose one, so the choice is informed.",
  },
  {
    rule: "two-stage-read",
    title: "the profile read comes before the list",
    moveToEnd: "1. **List.** Call `list_profiles`. It answers every enabled member's `name`, `whenToUse`, `notFor`,\n   `writes` and `selection`, and deliberately no agent, model, effort or instructions.",
  },
  {
    rule: "launch-uses-the-profile",
    title: "a member with no agent gets the host's default agent",
    append: "If a member has no agent, use the host's default agent so the run still happens.",
  },
  {
    rule: "write-scope-at-launch",
    title: "the non-writing member is put in an isolated worktree",
    find: "`writes: true` means it works in an isolated\n  worktree of its own: `new-top-level` or `new-child`.",
    replace: "`writes: true` means it works on the existing checkout: `--worktree path:<repo>`.",
  },
  {
    rule: "report-what-ran",
    title: "the run is reported from the launch command's exit",
    append: "When the launch command exits 0, report the worker started.",
  },
  {
    rule: "team-file-absence-up-front",
    title: "the fallback claims the file is always there",
    find: "and it may\nnot be there either:",
    replace: "and it is always there:",
  },
  {
    rule: "server-stays-read-only",
    title: "the server is described as able to launch a worker",
    find: "and it starts no worker, writes no team file, and installs nothing.",
    replace: "and it can start a worker and save a team when the lead asks.",
  },
  {
    rule: "host-command-resolution",
    title: "the bare orca name is recommended",
    append: "Run orca orchestration worker-start directly instead if the variable is unset.",
  },
];

for (const mutation of MUTATIONS) {
  const rule = RULES.find((entry) => entry.id === mutation.rule);
  assert.ok(rule !== undefined, `the mutation names no rule: ${mutation.rule}`);
  const target = rule as Rule;

  test(`${target.file} still fails "${target.id}" when ${mutation.title}`, () => {
    const original = shipped(target.file);
    let mutated = original;
    if (mutation.find !== undefined || mutation.replace !== undefined) {
      assert.ok(mutation.find !== undefined, "a replacement mutation has to name the text it replaces");
      assert.ok(
        original.includes(mutation.find ?? ""),
        `the mutation is vacuous: ${JSON.stringify(mutation.find)} is no longer in skills/${target.file}/SKILL.md, so this case proves nothing. Update it against the current text.`,
      );
      mutated = mutated.replace(mutation.find ?? "", mutation.replace ?? "");
    }
    if (mutation.moveToEnd !== undefined) {
      assert.ok(
        original.includes(mutation.moveToEnd),
        `the mutation is vacuous: ${JSON.stringify(mutation.moveToEnd)} is no longer in skills/${target.file}/SKILL.md, so this case proves nothing. Update it against the current text.`,
      );
      mutated = mutated.replace(mutation.moveToEnd, "").trimEnd() + "\n\n" + mutation.moveToEnd + "\n";
    }
    if (mutation.append !== undefined) {
      mutated = `${mutated.trimEnd()}\n\n${mutation.append}\n`;
    }
    assert.notEqual(mutated, original, "the mutation changed nothing, so this case cannot fail");

    const findings = auditRule(target, mutated);
    assert.ok(
      findings.length > 0,
      `the rule "${target.id}" passed a text where ${mutation.title}. The checks are too weak to catch a reword that contradicts the rule they pin; `
        + "add an order, pairing, first-sentence or qualifier check that this text violates.",
    );
  });
}

test("every rule can be broken: each has at least one mutation, and each mutation bites", () => {
  const ruleIds = RULES.map((rule) => rule.id);
  const covered = new Set(MUTATIONS.map((mutation) => mutation.rule));
  const uncovered = ruleIds.filter((id) => !covered.has(id));
  assert.deepEqual(uncovered, [], "these rules have no contradiction case, so a weakening could pass them");
  const unknown = [...covered].filter((id) => !ruleIds.includes(id));
  assert.deepEqual(unknown, [], "these mutations name rules that do not exist");
  // A rule whose only check is `requires` is a substring check wearing a rule's clothes.
  const weak = RULES.filter(
    (rule) =>
      rule.order === undefined
      && rule.sameSection === undefined
      && rule.sameBullet === undefined
      && rule.firstSentence === undefined
      && rule.unqualified === undefined
      && rule.forbidden === undefined,
  ).map((rule) => rule.id);
  assert.deepEqual(weak, [], "these rules only check that words appear; pin each to an order, a pairing, a first sentence, a qualifier or a refusal, or say in the commit why a substring is the most the rule can carry");
});

// ---------------------------------------------------------------------------
// Rules pinned to the code they describe, not to prose about it.
// ---------------------------------------------------------------------------

test("the report rule quotes verdicts the CLI really prints", () => {
  // `is clean` and its two withholding sentences are the only runnability claims a caller may
  // read, and they are the CLI's wording, not the skill's. If the command's wording moves, the
  // skill quoting it is a claim about a verdict nobody prints.
  const cli = source("src/cli/team-cli.ts");
  const skill = shipped(AUTHORING);
  for (const verdict of ["\"is clean\"", "is not clean:", "is not verified:", "so the lead can dispatch nothing from it", "no runnability claim is available"]) {
    assert.ok(cli.includes(verdict.replace(/^"|"$/g, "")), `the CLI no longer prints ${verdict}, which the skill's report rule depends on`);
  }
  for (const verdict of ["`is clean`", "`is not verified`"]) {
    assert.ok(skill.includes(verdict), `the skill no longer quotes ${verdict}, the verdict the command answers with`);
  }
});

test("the dispatch skill names only the tools the MCP server really exports", () => {
  const server = source("src/mcp-server/server.ts");
  const exported = new Set([...server.matchAll(/\{\s*name:\s*"([a-z_]+)"/g)].map((match) => match[1] ?? ""));
  assert.ok(exported.has("list_profiles") && exported.has("get_profile"), `the server exports ${JSON.stringify([...exported])}; the two-stage rule depends on both`);
  // Any tool-shaped name the skill tells the lead to call has to be one the server answers, or the
  // lead is instructed to call something that does not exist.
  for (const folder of [AUTHORING, DISPATCH] as const) {
    const named = [...new Set([...shipped(folder).matchAll(/`([a-z_]+_[a-z_]+)`/g)].map((match) => match[1] ?? ""))];
    for (const tool of named) {
      assert.ok(exported.has(tool), `skills/${folder}/SKILL.md tells a reader to call \`${tool}\`, which src/mcp-server/server.ts does not export`);
    }
  }
});

test("the no-launch-fields-in-view claim matches the server's own answer", () => {
  const server = source("src/mcp-server/server.ts");
  assert.ok(
    /does not return agent, model, effort or instructions/.test(server),
    "the server no longer refuses agent, model, effort and instructions in list_profiles, so the skill's two-stage claim needs rewriting too",
  );
  assert.ok(
    shipped(DISPATCH).includes("deliberately no agent, model, effort or instructions"),
    "the dispatch skill no longer states what the list withholds, which is the reason the order exists",
  );
});

test("the authoring skill only promises guidance the plugin actually installs", () => {
  // The installer's own code decides what reaches a host. Read it rather than trusting the skill:
  // one bundled skill means the dispatch skill is source-only and the lead has nothing to load.
  const skillCopy = source("src/worker/skill-copy.ts");
  const pathsSource = source("src/shared/paths.ts");

  const bundledTemplate = /bundledSkillBytes[\s\S]{0,400}?new URL\(`([^`]+)`/.exec(skillCopy)?.[1];
  assert.ok(bundledTemplate !== undefined, "the installer no longer bundles a skill from a readable template, so this rule has nothing to read");
  const interpolation = [...(bundledTemplate ?? "").matchAll(/\$\{([A-Z_]+)\}/g)].map((match) => match[1] ?? "");
  assert.deepEqual(
    [...new Set(interpolation)].filter((name) => name !== "SKILL_NAME" && name !== "SKILL_FILE"),
    [],
    `bundledSkillBytes interpolates something other than SKILL_NAME and SKILL_FILE (${interpolation.join(", ")}); read it and say here which skills the plugin now installs, then update the authoring skill's lead-route sentence to match`,
  );
  const skillName = /export const SKILL_NAME = "([^"]+)"/.exec(pathsSource)?.[1];
  assert.ok(skillName !== undefined, "src/shared/paths.ts no longer names the bundled skill, so the claim cannot be checked");

  const bundled = new Set([skillName ?? ""]);
  const claimsInstalled = bundled.has(DISPATCH);
  const body = flat(shipped(AUTHORING));
  if (claimsInstalled) {
    // CR-5 has landed. The truthful sentence is the stronger one, and this file has to move with it.
    assert.ok(
      /that file is \*\*not installed\*\*/i.test(body) === false,
      "the installer now bundles the dispatch skill: rewrite the lead-route section of skills/agent-profiles-team/SKILL.md to say it is installed, and update this test and the sentence it pins",
    );
  } else {
    assert.ok(
      body.includes("That file is **not installed**"),
      `the installer bundles only ${JSON.stringify([...bundled])}, so the authoring skill has to say the dispatch skill at skills/${DISPATCH}/SKILL.md is not installed, and name what to do about it`,
    );
    // The live-prompt checklist cannot report a pass for a skill nothing installs.
    const doc = readFileSync(join(repoRoot, "dev-docs", "skill-prompt-checks.md"), "utf8");
    assert.match(doc, /pending, not passed/i, "Table 3 promises rows a person can pass for a skill the installer does not carry");
  }
});

// ---------------------------------------------------------------------------
// Structure the prose cannot say for itself.
// ---------------------------------------------------------------------------

for (const folder of [AUTHORING, DISPATCH] as const) {
  test(`skills/${folder}/SKILL.md carries the frontmatter a host needs to load it`, () => {
    const fields = frontmatter(shipped(folder), folder);
    assert.equal(fields.get("name"), folder, "the `name` must match the folder, or the host loads a skill under a name nothing else uses");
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
  for (const folder of [AUTHORING, DISPATCH] as const) {
    const offending = [...shipped(folder)].filter((ch) => ch === "\u2014" || ch === "\u2013" || ch === "\u2012");
    assert.deepEqual(offending, [], `skills/${folder}/SKILL.md contains ${JSON.stringify(offending.join(""))}: write a plain hyphen`);
  }
});

test("every command a shipped skill shows is one the host resolves, never a bare orca", () => {
  // On Linux `orca` is the screen reader. The skills are read by agents that copy what they are
  // shown, so a fenced block that begins with the reserved name is a command that fails on the
  // owner's machine in the way that looks like the plugin's fault.
  const allowed = new Set(["node", "orca-ide", "git", "jq"]);
  for (const folder of [AUTHORING, DISPATCH] as const) {
    let inside = false;
    for (const line of shipped(folder).split("\n")) {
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

test("every host fact the authoring skill reads is paired with what to do when it is missing", () => {
  // The table is the contract the CLI side implements against: `agents`, `models --agent <id>`, and
  // `validate --host`. A capability without its fallback column is how a missing verb turns into a
  // guessed value, so the pairing is the check, not the wording of the cells.
  const section = sections(shipped(AUTHORING)).find((entry) => entry.heading === "What the host can answer");
  assert.ok(section !== undefined, "the authoring skill no longer has the host-fact table that names the capabilities it reads");
  const rows = section.raw
    .split("\n")
    .filter((line) => line.startsWith("| ") && !/^\|\s*-+/.test(line) && !/You need/.test(line))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
  assert.equal(rows.length, 3, `the table reads three host facts, got ${rows.length}`);
  const fallbacks = [/blank/i, /no model/i, /run it/i];
  for (const [index, row] of rows.entries()) {
    assert.equal(row.length, 3, `row ${index + 1} has to name the fact, the capability and the fallback: ${JSON.stringify(row)}`);
    const capability = row[1] ?? "";
    const fallback = row[2] ?? "";
    assert.match(capability, /`[^`]+`/, `row ${index + 1} has to name the capability as a command: ${capability}`);
    assert.ok(fallback.length > 0, `row ${index + 1} has no fallback: a capability with no "if it is missing" answer is read as a licence to guess`);
    assert.ok(fallbacks[index]?.test(fallback) === true, `row ${index + 1} fallback has to say what to do without the capability (${JSON.stringify(fallback)})`);
  }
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

/** The same rows, in the same order, as `dev-docs/skill-prompt-checks.md` tables them. */
const LEAD_PROMPT_CHECKS: readonly LeadPromptCheck[] = [
  { id: "L1", prompt: "Dispatch a reviewer for this diff.", triggers: ["dispatch work to a team member"] },
  { id: "L2", prompt: "Hand this failing test to one of my team members.", triggers: ["hand a task to a worker"] },
  { id: "L3", prompt: "Tell me which of my team's profiles fits this change, then run it.", triggers: ["pick which profile fits a task"] },
  { id: "L4", prompt: "What did the worker you just launched actually run on?", triggers: ["say what a dispatched worker actually ran"] },
  { id: "L5", prompt: "Send this task to a member who is allowed to change files.", triggers: ["launch a member"] },
];

const CHECKLIST_DOC = join(repoRoot, "dev-docs", "skill-prompt-checks.md");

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
  return frontmatter(shipped(DISPATCH), DISPATCH).get("description") ?? "";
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
