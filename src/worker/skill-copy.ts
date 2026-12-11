// The shipped skills the plugin installs, and where each one's readers find it.
//
// A lead agent that can read a team file cannot tell its owner how to fix it, and an owner
// told to "edit the team" in a panel they have not opened has nothing to do. The shipped
// shipped `skills/agent-profiles-team/SKILL.md` is the guidance that closes that gap, and the
// shipped `skills/agent-profiles-dispatch/SKILL.md` is the one a lead follows to choose a member
// and launch it. This module installs each named skill into the shared skills root, at
// `~/.agents/skills/<folder>/SKILL.md`, plus the dispatch skill again under claude's own skills
// root, and the worker asks for one call per name in `HOME_SKILL_NAMES`.
//
// The shared root holds both skills this module installs. pi reads it directly, after its own
// `~/.pi/agent/skills`, and Orca's own skill installer writes to that same root, so a pi session
// or an Orca agent session is the reader this guidance is written for. The dispatch skill has a
// second home because a lead running on claude reads neither: claude loads a skill only from
// `~/.claude/skills`, so `installSkillSet` writes that one there as well, as a second real file
// carrying the shared copy's bytes. The editing skill keeps the one folder, and no install of
// this plugin's creates anything under antigravity's `~/.gemini/config/skills`. The pair is
// written from the same bytes, so neither harness can read guidance the other does not.
//
// Neither skill installed here goes into a bot's folder. Their readers are sessions outside any
// bot - the owner's agent session, and a lead whose agent reads the shared root - and a bot-local
// skill would be invisible to the very session that opens the team file to fix it. The third
// shipped skill, `agent-profiles-team-loop`, is the opposite case: its only reader is the lead bot,
// and Orca loads a bot's skills from the bot's own folder, so `src/worker/bot-install.ts` writes it
// to `<orcaRoot>/bots/<folder>/skills/agent-profiles-team-loop/SKILL.md` and this module never
// installs it anywhere. The two folder names carry the plugin's name for the reason the shared
// skills root gives: it is shared with every other skill on the host, so `team` would collide.
//
// The file carries an ownership header, in the comment form Markdown allows, and it decides
// the same three refusals the stable copy's header decides (`mcp-copy.ts`): a `SKILL.md` with
// no header is someone else's file, one belonging to another plugin id is not ours to replace,
// and one written by a newer version of this plugin is left alone so the later install cannot
// be downgraded by the earlier one. The header sits after the YAML frontmatter block because a
// skill's frontmatter must stay the file's first lines for the host to read it.
//
// Every write goes through `fs-writer.ts`, the single writer under `src/**`, so a byte-equal
// re-install really writes nothing.
// pi reads `~/.pi/agent/skills` before the shared root and keeps the first registration of a
// name, so a same-named skill there wins with nothing but a startup warning. `installSkillSet`
// refuses the name it is installing when anything stands at that path rather than installing
// guidance no session loads, and it asks that question per name: a folder of ours in pi's root
// shadows the skill it is named for and leaves the other one readable.
//
// The worker calls this module from its install step, beside the stable server copy:
// `installSkillSet` once for each name in `HOME_SKILL_NAMES`, and `installTeamCli` for the
// command that guidance names, written executable at the path the skill's own text gives.
import { readFileSync, realpathSync } from "node:fs";
import { dirname } from "node:path";

import { SKILL_FILE, SKILL_NAME, TEAM_CLI_FILE, type PathRoots } from "../shared/paths.ts";
import {
  defaultRoots,
  resolvePiSkillDir,
  resolveSecondSkillPath,
  resolveSkillPath,
  resolveTeamCliPath,
} from "../shared/paths-node.ts";
import { nodeWriteFs, WriteFailure, type WriteFs } from "./fs-writer.ts";
import { HEADER_END, HEADER_SCAN_BYTES, HEADER_START, installOwnedFile, ownedBytesWithHeader, readOwnership, type InstallOutcome, type Ownership } from "./mcp-copy.ts";

/** The line that opens and closes a skill's YAML frontmatter block. */
const FRONTMATTER_DELIMITER = "---";

/** One header line, in the comment form Markdown renders as nothing. */
function commentLine(text: string): string {
  return `<!-- ${text} -->`;
}

/**
 * The ownership header in Markdown's comment form.
 *
 * A `//` header would be readable text in a skill, and a skill's body is fed to an agent as
 * instructions, so the header has to be a form the host ignores.
 */
export function skillOwnershipHeader(ownership: Ownership): string {
  return [
    commentLine(HEADER_START),
    commentLine(`plugin: ${ownership.plugin}`),
    commentLine(`plugin-name: ${ownership.pluginName}`),
    commentLine(`plugin-version: ${ownership.version}`),
    commentLine("Do not edit: the Agent Profiles plugin installs and replaces this file."),
    commentLine(HEADER_END),
    "",
  ].join("\n");
}

/** The header's `key: value` lines, as far as the end marker, in either comment form. */
function headerLines(text: string): string[] | undefined {
  const start = text.indexOf(HEADER_START);
  const end = text.indexOf(HEADER_END);
  if (start < 0 || end < 0 || end < start) return undefined;
  return text.slice(start + HEADER_START.length, end).split("\n");
}

/**
 * The header this skill file was written with, or `undefined` when it carries none.
 *
 * A header that is present but unreadable counts as no header: the safe answer to "whose file
 * is this?" when the answer cannot be read is that it is not ours.
 */
export function readMarkdownOwnership(bytes: Uint8Array | string): Ownership | undefined {
  const text = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
  const lines = headerLines(text.slice(0, HEADER_SCAN_BYTES));
  if (lines === undefined) return undefined;
  const fields = new Map<string, string>();
  for (const line of lines) {
    const match = /(?:\/\/|<!--)\s*([a-z-]+):\s*(.*?)\s*(?:-->)?\s*$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) fields.set(match[1], match[2]);
  }
  const plugin = fields.get("plugin");
  const version = fields.get("plugin-version");
  if (plugin === undefined || plugin === "" || version === undefined || version === "") return undefined;
  return { plugin, pluginName: fields.get("plugin-name") ?? plugin, version };
}

/** The file with any ownership header it carries removed, so installing twice is one header. */
function stripOwnershipHeader(text: string): string {
  const start = text.indexOf(`<!-- ${HEADER_START} -->`);
  if (start < 0) return text;
  const end = text.indexOf(`<!-- ${HEADER_END} -->`, start);
  if (end < 0) return text;
  const afterEnd = end + `<!-- ${HEADER_END} -->`.length;
  const before = text.slice(0, start);
  const after = text.slice(afterEnd).replace(/^\s*\n/, "");
  return `${before}${after}`;
}

/** Where a header belongs: after the frontmatter block, or at the top when there is none. */
function headerOffset(text: string): number {
  if (!text.startsWith(`${FRONTMATTER_DELIMITER}\n`)) return 0;
  const closing = text.indexOf(`\n${FRONTMATTER_DELIMITER}\n`, FRONTMATTER_DELIMITER.length);
  if (closing < 0) return 0;
  return closing + `\n${FRONTMATTER_DELIMITER}\n`.length;
}

/** The exact bytes an install of `skill` produces: the shipped text plus this header. */
export function skillBytesWithHeader(skill: Uint8Array | string, ownership: Ownership): Uint8Array {
  const text = typeof skill === "string" ? skill : new TextDecoder().decode(skill);
  const body = stripOwnershipHeader(text);
  const at = headerOffset(body);
  const head = body.slice(0, at);
  const rest = body.slice(at).replace(/^\n+/, "");
  const joined = rest === "" ? `${head}${skillOwnershipHeader(ownership)}` : `${head}\n${skillOwnershipHeader(ownership)}\n${rest}`;
  return new TextEncoder().encode(joined);
}

/**
 * Install the shipped skill at one path, or explain why that path will not take it.
 *
 * The bytes written are the shipped file plus the ownership header, so the same input always
 * produces the same output and a re-install that changes nothing really writes nothing.
 */
export function installSkill(options: {
  /** The shipped skill's text, as `dist/skills/<folder>/SKILL.md` holds it. */
  skill: Uint8Array | string;
  /** Who is writing. */
  ownership: Ownership;
  /** Where it goes. Defaults to the real roots, guarded by the test tripwire. */
  path?: string;
  /** The filesystem to write through. */
  fs?: WriteFs;
}): InstallOutcome {
  const fs = options.fs ?? nodeWriteFs;
  const path = options.path ?? resolveSkillPath();
  const wanted = skillBytesWithHeader(options.skill, options.ownership);

  return installOwnedFile({ path, wanted, ownership: options.ownership, fs, readHeader: readMarkdownOwnership });
}

/** The mode an installed command needs: runnable by its owner, readable by a harness. */
const EXECUTABLE_MODE = 0o755;

/**
 * Install the built team CLI at the path the skill names, or explain why it will not.
 *
 * The guidance tells an agent to run `~/.orca/scripts/agent-profiles/team-cli.mjs`, so the
 * command is only real once it is there: built, executable, and carrying the same ownership
 * header the server copy wears. The refusals are the same three for the same reason - that
 * directory is shared with the server copy, and a file this plugin cannot prove it owns is left
 * exactly as it was found.
 */
export function installTeamCli(options: {
  /** The built bundle, as `dist/team-cli.mjs` holds it. */
  teamCli: Uint8Array | string;
  /** Who is writing. */
  ownership: Ownership;
  /** Where it goes. Defaults to the real roots, guarded by the test tripwire. */
  path?: string;
  /** The roots to resolve that path under, when a caller has its own. */
  roots?: PathRoots;
  /** The filesystem to write through. */
  fs?: WriteFs;
}): InstallOutcome {
  const fs = options.fs ?? nodeWriteFs;
  const path = options.path ?? resolveTeamCliPath(options.roots);
  const bytes = typeof options.teamCli === "string" ? new TextEncoder().encode(options.teamCli) : options.teamCli;
  const wanted = ownedBytesWithHeader(bytes, options.ownership);

  return installOwnedFile({ path, wanted, ownership: options.ownership, fs, readHeader: readOwnership, desiredMode: EXECUTABLE_MODE });
}

/** Everything one skill install did, at each home that skill has. */
export type SkillInstall = {
  /** The copy at the shared skills root, which every harness that reads `~/.agents` loads. */
  skill: InstallOutcome;
  /**
   * A lead-read skill's copy under claude's own skills root, which is where a lead whose agent is
   * claude reads it. `undefined` for the skill whose readers all read the shared root. A copy the
   * owner's own link already leads at the shared file answers `unchanged`, and has nothing to
   * report.
   */
  secondHome?: InstallOutcome;
  /** Every refusal, worded for the worker's status line. Empty when nothing was refused. */
  problems: string[];
};

/** Where a path stands once every link above it and inside it is followed, or nothing when it is not there. */
function realPathOrNull(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Write the dispatch skill's second copy where a lead running on claude reads it, or say what
 * stands in the way.
 *
 * claude loads a skill from `<home>/.claude/skills` and from nowhere under `~/.agents`, so the
 * guidance a lead follows to choose and launch a member is unreadable to that lead until it stands
 * there too. The bytes are the shared copy's bytes, so neither harness can read guidance the other
 * does not. The editing skill is not written here: its reader is the owner's agent session, which
 * does read the shared root. The team loop skill is not written here either: its reader is the lead
 * bot, and the bot install puts it in the bot's own folder.
 *
 * The refusals are the shared root's three, asked of their own file, because this folder is the
 * owner's and holds every other skill they install for claude. The folder above the file is the
 * owner's as well and the filesystem answers for it, so a file standing where `.claude`,
 * `.claude/skills` or this skill's own folder belongs, a skills root that refuses a new entry, and
 * a link with nothing at the end of it are each answered as a refusal of this copy alone, carrying
 * the filesystem's own words.
 *
 * A link is never written through. `<home>/.claude/skills/<skill>` and its `SKILL.md` are entries
 * the owner makes - the owner's own machine carries a folder link of that shape for the other
 * shipped skill - so where either is a link, it and whatever it reaches are left exactly as they
 * stand. A link that leads at the shared copy is the outcome this install came for, so it is left
 * and said nothing about; a link anywhere else is named in the report. The folders above the
 * skill's own are the owner's home folders and their links are followed, and when following one
 * makes the second path the shared copy there is one file, no second write, and nothing to report.
 */
function installClaudeSkillCopy(options: {
  /** The shipped skill's text, the same bytes the shared copy was written from. */
  skill: Uint8Array | string;
  /** Who is writing. */
  ownership: Ownership;
  /** The shared copy this run has just answered for. */
  sharedPath: string;
  /** The second home's file path, resolved under the caller's roots and past the live-path tripwire. */
  path: string;
  /** The filesystem to write through. */
  fs: WriteFs;
}): InstallOutcome {
  const { fs, ownership, sharedPath, skill } = options;
  const folder = dirname(options.path);
  const sharedFile = realPathOrNull(sharedPath);
  const sharedFolder = realPathOrNull(dirname(sharedPath));
  if (
    (sharedFile !== undefined && realPathOrNull(options.path) === sharedFile) ||
    (sharedFolder !== undefined && realPathOrNull(folder) === sharedFolder)
  ) {
    return {
      path: options.path,
      status: "unchanged",
      wrote: false,
      reason: `the owner's own links make this path the shared copy at ${sharedPath}, which this run answered for at that path alone`,
    };
  }
  const standing = [
    { at: folder, entry: fs.entry(folder) },
    { at: options.path, entry: fs.entry(options.path) },
  ].find((candidate) => candidate.entry.kind === "symlink");
  if (standing !== undefined) {
    return {
      path: options.path,
      status: "refused",
      reason: `${standing.at} is a link this plugin did not make, and it leads nowhere near the shared copy at ${sharedPath}, so nothing was written through it`,
    };
  }
  try {
    return installSkill({ skill, ownership, path: options.path, fs });
  } catch (error) {
    // The writer asks the filesystem for the folder above this file only once it holds bytes to put
    // inside, and that ask can be declined: a file standing above the folder or at its own name, a
    // skills root that refuses a new entry, a link with nothing at the end of it. The decline
    // arrives as a throw from that one step, before any byte of this copy is on the disk, which is
    // what makes a refusal the honest answer here. `WriteFailure` is the writer's own verdict on
    // bytes that may already be on the disk, so it keeps its own report rather than borrowing this.
    if (error instanceof WriteFailure) throw error;
    const words = error instanceof Error ? error.message : String(error);
    return {
      path: options.path,
      status: "refused",
      reason: `${folder} could not be made to hold the skill's second copy, so this copy wrote nothing: ${words}`,
    };
  }
}

/**
 * Install one shipped skill at every home its readers read, or say what stands in the way.
 *
 * Two surfaces have to be clear before the guidance is readable by the agent the owner actually
 * instructs: pi's own skills root, which pi reads before the shared one and where a same-named
 * skill wins with nothing but a startup warning, and the shared root, which holds the bytes.
 * Nothing is written for that name when the first of those is occupied, because guidance no
 * session can load is not a partial success - it is a silent failure with a file in it.
 *
 * The guard is asked per name and the refusal covers only that name, because pi keeps the first
 * registration of a name: a folder of ours in pi's own root shadows the skill it is named for and
 * leaves the other installed skill loading from the shared root. The worker calls this once per
 * entry of `HOME_SKILL_NAMES`, which is what puts the editing skill and the dispatch skill in
 * `~/.agents/skills` under one set of rules. The team loop skill is not one of those entries: the
 * bot install writes it into the lead bot's own folder, and no home folder ever holds it.
 *
 * The dispatch skill is answered for twice, because a lead running on claude reads nothing in the
 * shared root. The two files are separate questions: a copy that is refused, blocked, or comes
 * back unattested is named at its own path and stops neither the copy beside it nor the rest of the
 * install.
 */
export function installSkillSet(options: {
  /** The skill's own folder under the shared root. Defaults to the editing skill's. */
  name?: string;
  skill: Uint8Array | string;
  ownership: Ownership;
  /** The roots to install under. Defaults to the real ones, guarded by the test tripwire. */
  roots?: PathRoots;
  fs?: WriteFs;
}): SkillInstall {
  const fs = options.fs ?? nodeWriteFs;
  const roots = options.roots ?? defaultRoots();
  const name = options.name ?? SKILL_NAME;
  const path = resolveSkillPath(roots, name);

  const shadow = resolvePiSkillDir(roots, name);
  const standing = fs.entry(shadow);
  if (standing.kind !== "absent") {
    const reason = `${shadow} already holds a ${standing.kind} named ${name}, and pi reads its own skills folder before the shared one, so the installed skill would never be loaded. Nothing was written; move or rename that folder and run again.`;
    return { skill: { path, status: "refused", reason }, problems: [reason] };
  }

  const skill = installSkill({ skill: options.skill, ownership: options.ownership, path, fs });
  // Guidance this plugin cannot attest to is not a partial success. `installed` and `unchanged`
  // are the two statuses that carry a read-back's word on the bytes and on the permission bits
  // alike, so a copy that was refused, a copy whose bytes would not come back, and a byte-equal
  // copy whose bits this run never learned each answer with one problem naming the file the owner
  // has to look at.
  const problems: string[] =
    skill.status === "installed" || skill.status === "unchanged"
      ? []
      : [`${path}: ${skill.reason ?? "the shared skill could not be installed"}`];

  const secondPath = resolveSecondSkillPath(roots, name);
  if (secondPath === undefined) return { skill, problems };

  const secondHome = installClaudeSkillCopy({
    skill: options.skill,
    ownership: options.ownership,
    sharedPath: path,
    path: secondPath,
    fs,
  });
  if (secondHome.status !== "installed" && secondHome.status !== "unchanged") {
    problems.push(`${secondHome.path}: ${secondHome.reason ?? "the skill's second copy could not be installed"}`);
  }
  return { skill, secondHome, problems };
}

/**
 * Where one shipped skill is read from, beside the worker bundle this module is bundled into.
 *
 * `buildTeamArtifacts` copies every name in `SHIPPED_SKILL_NAMES` to this layout, so the reader
 * and the build agree on `dist/skills/<folder>/SKILL.md`.
 */
export function bundledSkillBytes(moduleUrl: string, name: string = SKILL_NAME): Uint8Array {
  return readFileSync(new URL(`./skills/${name}/${SKILL_FILE}`, moduleUrl));
}

/** Where the built team CLI is read from, beside the worker bundle. */
export function bundledTeamCliBytes(moduleUrl: string): Uint8Array {
  return readFileSync(new URL(`./${TEAM_CLI_FILE}`, moduleUrl));
}
