// One zod schema and one validator for `*.team.json` (brief 330-345, amendment 1).
//
// The panel, the custom editor, the worker, the team command, the MCP server and the
// tests all import this module, so no surface can hold its own idea of a valid team
// (amendment 10). Every object is `.strict()`, the way Orca refuses unknown manifest
// keys, so a typo in a team file is an error with a path rather than a silent drop.
//
// Validation reports three kinds of thing (amendment 1, amendment 55). Structure rules
// always run. Host rules run only when host facts are injected; without them a check is
// reported as unverified, never as a pass, which is what lets the shipped preset with its
// named fallback agent validate against a host it never asks (D9). And a value the team leaves unchosen, an
// empty `agent` above all, is `incomplete`: the destructive paths refuse it, Save never does,
// and it never occupies `unverified`, which is for questions this machine could not answer.
// A member slot that names no agent, no model and no effort is the exception: it runs on the
// host's own defaults and is raised nowhere.
//
// The rules live in `structureRules`, a function over the value the caller passed in,
// and are attached to the exported schema with `superRefine`. `validateTeam` parses
// with the shape schema and then calls `structureRules` itself, because zod 4 skips a
// `superRefine` when any field of that object failed to parse: an unrecognized key
// alongside a rule violation would otherwise report only the key. Running the rules
// independently means the reported set never depends on that choice (amendment 9),
// and `tests/schema.test.ts` pins what zod 4 does.
//
// This module imports zod and the pure rule modules, so a browser bundle can take it: the
// components panel and the custom editor are bundled for `platform: browser`. The defaults a file
// may leave out are the exception - they live in `defaults.ts`, and a browser surface imports them
// from there rather than from here, so taking one default does not pull the validator along.

import { z } from "../../node_modules/zod/index.js";

import { isRelativeFolderPath, slugSegment } from "./paths.ts";
import { nameKey, slotListed, slotValue } from "./slots.ts";
import {
  DISPATCH_SKILL_DEFAULT,
  MEMBER_ENABLED_DEFAULT,
  PROJECT_MODE_DEFAULT,
  PROJECT_MODES,
  SELECTION_DEFAULT,
  SELECTIONS,
  type ProjectMode,
  type Selection,
} from "./defaults.ts";

/** The only `schemaVersion` this build writes, and the newest one it reads. */
export const CURRENT_SCHEMA_VERSION = 1;

/** The Orca id of the lead's bot, as `orca-ide bot list` reports it: the id picks the bot, and the bot's folder comes from that bot's `bot.json`. */
export const LEAD_BOT_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A `whenToUse` of one of these words says nothing the lead can choose by (D11). */
export const PLACEHOLDER_WORDS: readonly string[] = ["tbd", "todo", "n/a", "none", "fixme", "xxx", "?"];

/** A `whenToUse` still wearing its template, such as `<what to use this for>` (D11). */
export const PLACEHOLDER_PATTERNS: readonly RegExp[] = [/^<.*>$/, /^\{.*\}$/];

/** Below this many characters a `whenToUse` cannot carry a choice (D11). */
export const MIN_WHEN_TO_USE_LENGTH = 12;


const relativePath = z.string();

const selectionSchema = z.enum(SELECTIONS);

// The defaults a team file may leave out live in `defaults.ts`, which this module re-exports: the
// panel may not import them from here, because importing anything from this module brings zod.
export {
  DISPATCH_SKILL_DEFAULT,
  MEMBER_ENABLED_DEFAULT,
  PROJECT_MODE_DEFAULT,
  PROJECT_MODES,
  SELECTION_DEFAULT,
  SELECTIONS,
  type ProjectMode,
  type Selection,
};
/**
 * A name or a word that has to say something.
 *
 * `z.string().min(1)` alone accepts `"   "`, and that is enough to break a team: names
 * are compared trimmed and case-insensitively, so two members named `"   "` and `" "`
 * both collapse to `""`, are not duplicates of each other, and cannot be named by a
 * `fallbacks.i.for` entry. The blank is refused where it is written, not quietly
 * accepted and then compared away.
 */
function requiredText(label: string) {
  return z.string().refine((value) => value.trim() !== "", { error: `${label} is blank; it has to say something` });
}

export const memberFallbackSchema = z
  .object({
    agent: z.string(),
    model: z.string().optional(),
    effort: z.string().optional(),
    when: requiredText("a fallback's when"),
  })
  .strict();

export const memberSchema = z
  .object({
    name: requiredText("a member's name"),
    whenToUse: z.string(),
    notFor: z.string().optional(),
    /** `""` is a valid value here: a team may leave the choice to the host (amendment 5). */
    agent: z.string(),
    model: z.string().optional(),
    effort: z.string().optional(),
    instructions: z.string().optional(),
    writes: z.boolean(),
    folders: z.array(relativePath).optional(),
    /** Absent means `auto`; the lead may choose the member. */
    selection: selectionSchema.optional(),
    fallback: memberFallbackSchema.optional(),
    /** `true` keeps the member on its own run: it holds no fallback and no team-level fallback
     *  names it, so a provider error is reported rather than worked around. Absent means `false`. */
    pinned: z.boolean().optional(),
    /** Absent means enabled. `false` hides the member from the lead without deleting it. */
    enabled: z.boolean().optional(),
    icon: z.string().optional(),
    color: z.string().optional(),
  })
  .strict();

export const leadSchema = z
  .object({
    // Both keys are optional: the shipped preset names neither a bot nor a lead name, so a
    // team a new user makes from it has nothing chosen until the owner chooses them. A file
    // that carries either one keeps it, and a value that says nothing is refused where it is
    // written rather than compared away downstream.
    name: requiredText("the lead's name").optional(),
    bot: z.string().regex(LEAD_BOT_PATTERN, "must be the bot's Orca id as orca-ide bot list reports it: lowercase letters, digits and hyphens, starting with a letter or digit, at most 64 characters").optional(),
    /**
     * Read nowhere: Orca runs a bot on the agent in the bot's own `bot.json`, so the lead has
     * no agent of its own. The key stays declared so a file that carries one opens and saves unchanged.
     */
    agent: z.string().optional(),
    instructions: z.string().optional(),
    /** Absent means `DISPATCH_SKILL_DEFAULT`, which a surface reads, never the read. */
    dispatchSkill: z.boolean().optional(),
    /** Absent means `PROJECT_MODE_DEFAULT`, which a surface reads, never the read. */
    defaults: z.object({ projectMode: z.enum(PROJECT_MODES) }).strict().optional(),
    // The lead runs as an Orca bot, and Orca's own bot settings choose its model and effort. The
    // keys are named so that a file carrying either one is told where the setting lives.
    model: z.never({ error: "the lead bot's model is set in Orca's bot settings, not in the team file" }).optional(),
    effort: z.never({ error: "the lead bot's effort is set in Orca's bot settings, not in the team file" }).optional(),
    icon: z.string().optional(),
    color: z.string().optional(),
    // A lead is never chosen by itself, so it has no `whenToUse` (brief 39-40). The key is
    // named here and can never hold a value, which reports at `lead.whenToUse` with this
    // message instead of arriving as an unrecognized key.
    whenToUse: z.never({ error: "a lead is never chosen by itself, so it has no whenToUse" }).optional(),
  })
  .strict();

export const teamFallbackSchema = z
  .object({
    for: z.array(requiredText("a fallback's member name")).min(1),
    agent: z.string(),
    model: z.string().optional(),
    effort: z.string().optional(),
    when: requiredText("a fallback's when"),
  })
  .strict();

/** The shape, without the rules: what `validateTeam` parses first. */
const teamShapeSchema = z
  .object({
    schemaVersion: z.number().int().positive(),
    team: z.object({ name: requiredText("the team's name"), description: z.string().optional() }).strict(),
    preset: z.object({ id: requiredText("a preset id"), name: requiredText("a preset name") }).strict().optional(),
    lead: leadSchema,
    members: z.array(memberSchema).min(1),
    fallbacks: z.array(teamFallbackSchema).optional(),
  })
  .strict();

/**
 * The one schema. It is the shape plus every structure rule, so a caller that already
 * holds a parsed team can validate it with one call; `validateTeam` is what the plugin's
 * own surfaces use, because it adds the host layer.
 */
export const teamFileSchema = teamShapeSchema.superRefine((value, ctx) => {
  for (const issue of structureRules(value)) {
    ctx.addIssue({ code: "custom", path: toSchemaPath(issue.path), message: issue.message });
  }
});

export type MemberFallback = z.output<typeof memberFallbackSchema>;
export type Member = z.output<typeof memberSchema>;
export type Lead = z.output<typeof leadSchema>;
export type TeamFallback = z.output<typeof teamFallbackSchema>;
export type TeamFile = z.output<typeof teamShapeSchema>;

/** The three states an agent's model listing can be in, which a plain list cannot express (amendment 3). */
export type ModelListing =
  | { state: "listed"; models: string[] }
  | { state: "unlistable" }
  | { state: "failed"; reason: string };

/** What this host can answer a host rule with, gathered by the CLI layer in S4. */
export type HostFacts = {
  /** Agent ids `orca-ide agent installed --json` reports. */
  installedAgents: string[];
  /** How `agent` reports its models, or why it cannot. */
  modelListing(agent: string): ModelListing;
  /** The effort levels `agent` accepts with `model`, or `"unknown"` when nothing says. */
  effortsFor(agent: string, model: string): string[] | "unknown";
};

/** A gather that ran and could not ask the question at all: the command's own reason.
 * It keeps a broken command from reading as an answer, and from reading as a silence. */
export type HostFactsFailure = { reason: string };

/**
 * What a host-rule check may be handed. Three answers, three meanings: `HostFacts` is
 * what this host said, `HostFactsFailure` is a gather that could not ask, and
 * `undefined` is that no facts were supplied. None of the three turns into another:
 * a failed command is never reported as absent, and an absent answer is never verified.
 */
export type HostFactsAnswer = HostFacts | HostFactsFailure | undefined;

/**
 * Which question a report answers. `structure` says the file is wrong; `host` says a value
 * is wrong for this machine; `incomplete` says the file is well-formed but leaves a choice
 * unmade, which the destructive paths refuse and Save does not (amendments 5 and 6, ruling 55).
 */
export type ValidationLayer = "structure" | "host" | "incomplete";

export type ValidationIssue = { path: string; message: string; layer: ValidationLayer };

export type UnverifiedEntry = {
  path: string;
  /** The host rule that could not be answered: `agent`, `model` or `effort`. */
  rule: string;
  reason: string;
  /** The line a surface shows. Host checks read `could not check on this host: <reason>`. */
  message: string;
};

/**
 * The parsed team comes back in `data` so no caller re-parses with `teamFileSchema.safeParse`
 * and gets a different path shape: zod reports an unrecognized key on the containing object
 * with `keys[]`, this validator reports dotted strings, and re-parsing also loses the
 * structure rules on an object with one failing field (amendment 54). `data` is present when
 * the shape parsed, and it is zod's own output, never the caller's object.
 */
export type ValidationResult = { issues: ValidationIssue[]; unverified: UnverifiedEntry[]; data?: TeamFile };

/** What a caller is about to do with the team, which decides what it must refuse (amendments 2 and 6). */
export type ValidationGate = "save" | "install";

export type ValidateOptions = {
  /**
   * Check the host rules of a member with `enabled: false` too. Off by default: brief 150-151
   * settles an unresolved profile by remapping it or disabling it, so a hidden member is
   * not a reason to refuse an install.
   */
  checkDisabledMembers?: boolean;
};

/** `members.0.folders.1` as zod wants it: segments, with the numeric ones numbers. */
function toSchemaPath(path: string): (string | number)[] {
  return path.split(".").map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Why a `whenToUse` cannot be chosen by, or `undefined` when it can (brief 337, D11). */
export function whenToUseProblem(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === "") return "whenToUse is empty; it is the only thing the lead chooses a member by";
  const lowered = trimmed.toLowerCase();
  if (PLACEHOLDER_WORDS.includes(lowered)) return `whenToUse is the placeholder "${trimmed}" rather than guidance on when to choose this member`;
  if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed))) return `whenToUse is still the template "${trimmed}"; say what work this member is for`;
  if ([...trimmed].length < MIN_WHEN_TO_USE_LENGTH) {
    return `whenToUse is under ${MIN_WHEN_TO_USE_LENGTH} characters; name the work this member is for`;
  }
  return undefined;
}

export type StructureIssue = { path: string; message: string };

/**
 * Every structure rule, over whatever was passed in.
 *
 * The guards matter: this runs on the caller's own value, not on a parsed one, so a rule
 * takes its fields off the raw object and stays quiet when they are missing or the wrong
 * type. Whatever zod could not read as a shape, zod reports.
 */
export function structureRules(input: unknown): StructureIssue[] {
  const issues: StructureIssue[] = [];
  if (!isRecord(input)) return issues;

  const version = input.schemaVersion;
  // An unknown version says "written by a newer plugin" (amendment 8). The older branch is
  // unreachable today: `CURRENT_SCHEMA_VERSION` is 1 and the guard above needs a positive
  // integer, so no version below 1 can reach it. It stays written for the release that
  // introduces v2, where a version below the read floor becomes real.
  if (typeof version === "number" && Number.isInteger(version) && version > 0 && version !== CURRENT_SCHEMA_VERSION) {
    issues.push(
      version > CURRENT_SCHEMA_VERSION
        ? { path: "schemaVersion", message: `schemaVersion ${version} is written by a newer plugin; this build reads version ${CURRENT_SCHEMA_VERSION}` }
        : { path: "schemaVersion", message: `schemaVersion ${version} is older than any version this build reads` },
    );
  }

  const team = input.team;
  if (isRecord(team)) {
    const name = text(team.name);
    // The installed file is named after the team (amendment 7), so the slug has to survive
    // the trip. A blank name is the shape's to
    // refuse, and `requiredText` already says so at this path: reporting it twice here
    // would give a form two errors for one field.
    if (name !== undefined && name.trim() !== "" && slugSegment(name) === "") {
      issues.push({ path: "team.name", message: "team.name has no letters or digits to build a file name from" });
    }
  }

  const lead = isRecord(input.lead) ? input.lead : undefined;
  const leadName = nameKey(lead?.name);

  const members = Array.isArray(input.members) ? input.members : [];
  const memberKeys = new Set<string>();
  const pinnedKeys = new Set<string>();
  for (const member of members) {
    const key = isRecord(member) ? nameKey(member.name) : undefined;
    if (key) memberKeys.add(key);
    if (key && isRecord(member) && member.pinned === true) pinnedKeys.add(key);
  }

  let hasEnabledAutoWriter = false;
  members.forEach((member, index) => {
    if (!isRecord(member)) return;
    const at = (field: string) => `members.${index}.${field}`;

    const name = nameKey(member.name);
    if (name) {
      if (name === leadName) {
        issues.push({ path: at("name"), message: `the name "${text(member.name)}" is the lead's name; a member and its lead must be told apart` });
      } else {
        const first = members.findIndex((other) => isRecord(other) && nameKey(other.name) === name);
        if (first !== index) {
          issues.push({ path: at("name"), message: `the name "${text(member.name)}" is used by another member; names are unique ignoring case` });
        }
      }
    }

    const whenToUse = text(member.whenToUse);
    if (whenToUse !== undefined) {
      const problem = whenToUseProblem(whenToUse);
      if (problem) issues.push({ path: at("whenToUse"), message: problem });
    }

    const folders = member.folders;
    if (Array.isArray(folders)) {
      // An empty list says nothing, so only a list that names paths contradicts `writes: false`.
      if (folders.length > 0 && member.writes === false) {
        issues.push({ path: at("folders"), message: "folders name the paths a member may change, so they belong on a member with writes: true" });
      }
      folders.forEach((entry, position) => {
        if (typeof entry === "string" && !isRelativeFolderPath(entry)) {
          issues.push({ path: at(`folders.${position}`), message: `"${entry}" must be a path inside the repository: relative, with no ".." and no root` });
        }
      });
    }

    if (slotValue("effort", member.effort) !== undefined && slotValue("model", member.model) === undefined) {
      issues.push({ path: at("effort"), message: "an effort is only meaningful together with a model" });
    }
    if (isRecord(member.fallback) && slotValue("effort", member.fallback.effort) !== undefined && slotValue("model", member.fallback.model) === undefined) {
      issues.push({ path: at("fallback.effort"), message: "an effort is only meaningful together with a model" });
    }
    if (member.pinned === true && member.fallback !== undefined) {
      issues.push({ path: at("fallback"), message: "a pinned member runs only on its own agent and model, so it holds no fallback" });
    }

    if (
      member.writes === true &&
      member.enabled !== false &&
      (member.selection === undefined || member.selection === SELECTION_DEFAULT)
    ) {
      hasEnabledAutoWriter = true;
    }
  });

  if (members.length > 0 && !hasEnabledAutoWriter) {
    issues.push({ path: "members", message: "a team needs at least one enabled member with selection auto and writes: true for the lead to send work to" });
  }

  const fallbacks = Array.isArray(input.fallbacks) ? input.fallbacks : [];
  fallbacks.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const at = (field: string) => `fallbacks.${index}.${field}`;
    if (Array.isArray(entry.for)) {
      entry.for.forEach((name, position) => {
        const key = nameKey(name);
        // A blank entry is the shape's to refuse, at this same path, so saying it twice
        // here would show a form two lines for one box.
        if (key !== undefined && !memberKeys.has(key)) {
          issues.push({ path: at(`for.${position}`), message: `"${name}" names no member of this team, so this fallback would never be used` });
        } else if (key !== undefined && pinnedKeys.has(key)) {
          issues.push({ path: at(`for.${position}`), message: `"${name}" is pinned, so no fallback may name it` });
        }
      });
    }
    if (slotValue("effort", entry.effort) !== undefined && slotValue("model", entry.model) === undefined) {
      issues.push({ path: at("effort"), message: "an effort is only meaningful together with a model" });
    }
  });

  return issues;
}

/** One place on the team that carries an agent, a model and an effort for the host to check (amendment 4). */
type HostSlot = { path: string; kind: "member" | "fallback"; agent: unknown; model: unknown; effort: unknown; skip: boolean };

function hostSlots(team: TeamFile, options: ValidateOptions): HostSlot[] {
  // The lead is not one of these places: Orca runs a bot on the agent in the bot's own
  // `bot.json`, so the team file checks no agent, model or effort for it.
  const slots: HostSlot[] = [];
  team.members.forEach((member, index) => {
    const skip = member.enabled === false && options.checkDisabledMembers !== true;
    slots.push({ path: `members.${index}`, kind: "member", agent: member.agent, model: member.model, effort: member.effort, skip });
    if (member.fallback) {
      slots.push({ path: `members.${index}.fallback`, kind: "fallback", agent: member.fallback.agent, model: member.fallback.model, effort: member.fallback.effort, skip });
    }
  });
  (team.fallbacks ?? []).forEach((entry, index) => {
    slots.push({ path: `fallbacks.${index}`, kind: "fallback", agent: entry.agent, model: entry.model, effort: entry.effort, skip: false });
  });
  return slots;
}

const NO_HOST_FACTS = "no host facts were supplied";
const NO_AGENT = "no agent is set, so this profile cannot run until one is chosen";

/** The message amendment 2 puts in front of a host check nobody could answer. */
function couldNotCheck(reason: string): string {
  return `could not check on this host: ${reason}`;
}

/**
 * The host layer for one agent, model and effort triple. Absent facts, a failed gather
 * and an unanswered question each produce `unverified` under their own reason; only an
 * answered question that the value fails is an issue, and a `claude` model is never
 * refused for being unlisted (brief 340, amendment 3).
 */
function checkSlot(slot: HostSlot, host: HostFactsAnswer, issues: ValidationIssue[], unverified: UnverifiedEntry[]): void {
  if (slot.skip) return;
  // Every value is compared the way every other consumer compares it (amendment 75).
  const agent = slotValue("agent", slot.agent);
  if (agent === undefined) {
    // A member the file leaves wholly unchosen - no agent, no model, no effort - runs on
    // the host's own defaults, which is a choice the file makes rather than one it owes
    // anybody: the lead passes the agent Orca marks default and leaves out `--model` and
    // `--effort`. A slot that names a model or an effort without an agent is still an
    // unchosen agent, and a fallback is refused by Install until one is
    // chosen, whether or not host facts exist; Save refuses none of it. The model and
    // effort of a refused slot get no entry of their own, so one unchosen agent is one
    // line (amendments 5 and 55).
    if (
      slot.kind === "member"
      && slotValue("model", slot.model) === undefined
      && slotValue("effort", slot.effort) === undefined
    ) return;
    issues.push({ path: `${slot.path}.agent`, message: NO_AGENT, layer: "incomplete" });
    return;
  }

  const model = slotValue("model", slot.model);
  const effort = slotValue("effort", slot.effort);

  // Nothing was answered, so every question this slot would ask stays a question.
  if (host === undefined) {
    unverified.push({ path: `${slot.path}.agent`, rule: "agent", reason: NO_HOST_FACTS, message: couldNotCheck(NO_HOST_FACTS) });
    if (model !== undefined) unverified.push({ path: `${slot.path}.model`, rule: "model", reason: NO_HOST_FACTS, message: couldNotCheck(NO_HOST_FACTS) });
    if (model !== undefined && effort !== undefined) {
      unverified.push({ path: `${slot.path}.effort`, rule: "effort", reason: NO_HOST_FACTS, message: couldNotCheck(NO_HOST_FACTS) });
    }
    return;
  }

  // The gather ran and could not ask: every question this slot would ask stays a
  // question, and the reason the command gave is what the line reports. This is
  // deliberately not the branch above - a broken command is not the absence of one.
  if (!("installedAgents" in host)) {
    const reason = host.reason;
    unverified.push({ path: `${slot.path}.agent`, rule: "agent", reason, message: couldNotCheck(reason) });
    if (model !== undefined) unverified.push({ path: `${slot.path}.model`, rule: "model", reason, message: couldNotCheck(reason) });
    if (model !== undefined && effort !== undefined) {
      unverified.push({ path: `${slot.path}.effort`, rule: "effort", reason, message: couldNotCheck(reason) });
    }
    return;
  }

  if (!slotListed("agent", host.installedAgents, agent)) {
    const reason = `agent "${agent}" is not installed on this host`;
    issues.push({ path: `${slot.path}.agent`, message: reason, layer: "host" });
    // One entry for the slot. A model or an effort has nothing to be checked against now,
    // and giving each its own line would render three errors for one uninstalled agent
    // (amendment 55).
    return;
  }

  if (model === undefined) return;

  const listing = host.modelListing(agent);
  if (listing.state === "listed") {
    if (!slotListed("model", listing.models, model)) {
      issues.push({ path: `${slot.path}.model`, message: `model "${model}" is not listed for agent "${agent}"`, layer: "host" });
    }
  } else if (listing.state === "failed") {
    unverified.push({ path: `${slot.path}.model`, rule: "model", reason: listing.reason, message: couldNotCheck(listing.reason) });
  }
  // `unlistable` answers the question with "this agent lists nothing": neither an issue nor unverified.

  if (effort === undefined) return;
  const efforts = host.effortsFor(agent, model);
  if (efforts === "unknown") {
    unverified.push({
      path: `${slot.path}.effort`,
      rule: "effort",
      reason: `nothing says which efforts agent "${agent}" accepts with model "${model}"`,
      message: couldNotCheck(`nothing says which efforts agent "${agent}" accepts with model "${model}"`),
    });
  } else if (!slotListed("effort", efforts, effort)) {
    // An empty list is an answer, not a silence: the agent says this model takes no effort
    // at all, which reads differently from "nothing says" above (D39).
    const accepted = efforts.length === 0 ? "no effort levels" : efforts.join(", ");
    issues.push({
      path: `${slot.path}.effort`,
      message: `effort "${effort}" is not one agent "${agent}" accepts with model "${model}" (it accepts ${accepted})`,
      layer: "host",
    });
  }
}

/**
 * Check a team.
 *
 * `host` decides the second layer. With facts, a rule the host answers and the team
 * fails is an issue; a gather that failed, and a check no one supplied facts for, both
 * leave the rule `unverified` under their own reason. So the shipped preset comes back
 * structure-clean, blanks and named agents and all, and a read-only consumer such
 * as `tools/check-teams.ts` can report both halves without failing on either (amendment 2).
 */
export function validateTeam(team: unknown, host?: HostFactsAnswer, options: ValidateOptions = {}): ValidationResult {
  const issues: ValidationIssue[] = [];
  const unverified: UnverifiedEntry[] = [];

  const shape = teamShapeSchema.safeParse(team);
  for (const issue of shape.error?.issues ?? []) {
    if (issue.code === "unrecognized_keys") {
      // One entry per key, addressed at the key, so a typo names itself.
      const base = issue.path.join(".");
      for (const key of issue.keys ?? []) {
        issues.push({ path: base === "" ? key : `${base}.${key}`, message: `unrecognized key "${key}"`, layer: "structure" });
      }
      continue;
    }
    issues.push({ path: issue.path.join("."), message: issue.message, layer: "structure" });
  }

  // The rules run on the caller's value rather than on parsed output, so an unrecognized
  // key or a bad field beside a rule violation cannot hide the violation (amendment 9).
  for (const rule of structureRules(team)) {
    issues.push({ path: rule.path, message: rule.message, layer: "structure" });
  }

  if (shape.success) {
    for (const slot of hostSlots(shape.data, options)) checkSlot(slot, host, issues, unverified);
  }

  return { issues, unverified, ...(shape.success ? { data: shape.data } : {}) };
}

/**
 * What one gate refuses, as the lines a surface shows.
 *
 * **Save** refuses structure issues only: team files travel between hosts through git, and
 * a save that refused an agent missing here would make a shared team uneditable there
 * (amendment 6, a deviation from brief 330). **Install** is the destructive
 * path and refuses every host issue, every unverified entry and every `incomplete` one -
 * an empty `agent` among them - as well (amendments 2, 5 and 55). An empty `agent` is
 * therefore not in `unverified`: it claims nothing about this machine. A member whose slot
 * names no agent, no model and no effort is not `incomplete`: Orca's default agent runs it,
 * and the agent's own model and effort go with it.
 * A surface never derives this from the arrays itself; it asks for its gate.
 */
export function gateIssues(result: ValidationResult, gate: ValidationGate): ValidationIssue[] {
  if (gate === "save") return result.issues.filter((issue) => issue.layer === "structure");
  return [...result.issues, ...result.unverified.map((entry) => ({ path: entry.path, message: entry.message, layer: "host" as const }))];
}

/** Whether one gate refuses, which is what a button's disabled state and a refusal banner read. */
export function gateBlocked(result: ValidationResult, gate: ValidationGate): boolean {
  return gateIssues(result, gate).length > 0;
}
