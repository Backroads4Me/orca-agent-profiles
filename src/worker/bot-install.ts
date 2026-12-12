import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";

import { DISPATCH_SKILL_NAME, TEAM_LOOP_SKILL_NAME, teamFileName, type PathRoots } from "../shared/paths.ts";
import { assertTestSafePath } from "../shared/paths-node.ts";
import {
  noExitText,
  readEnvelope,
  resolveOrcaCli,
  runCliAsync,
  stderrText,
  type CliResult,
  type Env,
} from "../shared/cli.ts";
import { DISPATCH_SKILL_DEFAULT } from "../shared/defaults.ts";
import type { ReadableTeamFile } from "./teams.ts";
import {
  equalBytes,
  observedBytes,
  preWriteState,
  writeObservedFile,
  type PreWriteState,
  type WriteFs,
} from "./fs-writer.ts";
import { botToolCommand } from "./mcp-copy.ts";
import { installBlockers, type BotChoices, type BotInstallAnswer, type BotInstallFile } from "../shared/protocol.ts";
import { slotValue } from "../shared/slots.ts";
import type { Member } from "../shared/schema.ts";
import { type ReadFs } from "../shared/team-target.ts";

export type BotInstallDeps = {
  env: Env;
  roots: PathRoots;
  writeFs: WriteFs;
  readFs: ReadFs;
  skillBytes(name: string): Uint8Array;
  run?: (command: string, args: readonly string[]) => Promise<CliResult>;
};

type Plan = {
  bot: string;
  botName: string;
  /** How many members the team being installed holds. */
  memberCount: number;
  files: Array<{ path: string; before: string; exists: boolean; bytes: Uint8Array; observed: PreWriteState }>;
  /** The team file the owner edits, and whether this install puts new bytes there. */
  teamFile: { path: string; changed: boolean };
  serverPath: string;
  teamCopy: string;
  registerTool: boolean;
  /** What a confirm hands back, so the install can prove nothing moved in between. */
  confirmHash: string;
};

const TOOL_NAME = "agent-profiles";
const COMMAND_TIMEOUT_MS = 15_000;

function failureText(result: CliResult): string {
  if (result.exit === null) return noExitText(result);
  return stderrText(result) || `exited ${String(result.exit)}`;
}

async function toolDetail(deps: BotListDeps, bot: string): Promise<string | undefined> {
  const args = ["bot", "tools", "--bot", bot, "--json"];
  const listed = readEnvelope(args, await run(deps, args));
  if (!listed.ok) throw new Error(listed.reason);
  const result = listed.result;
  if (typeof result !== "object" || result === null || !Array.isArray((result as { own?: unknown }).own)) {
    throw new Error("Orca did not return the bot's own tools");
  }
  const own = (result as { own: unknown[] }).own;
  if (own.some((entry) => typeof entry !== "object" || entry === null || typeof (entry as { name?: unknown }).name !== "string")) {
    throw new Error("Orca returned an unreadable bot tool list");
  }
  const matches = own.filter((entry) => typeof entry === "object" && entry !== null && (entry as { name?: unknown }).name === TOOL_NAME);
  if (matches.length === 0) return undefined;
  if (matches.length !== 1 || typeof (matches[0] as { detail?: unknown }).detail !== "string") {
    throw new Error("Orca did not return a readable agent-profiles tool binding");
  }
  return (matches[0] as { detail: string }).detail;
}

/** What asking Orca for its bots needs: the environment, and the stand-in runner a test brings. */
export type BotListDeps = Pick<BotInstallDeps, "env" | "run">;

async function run(deps: BotListDeps, args: readonly string[]): Promise<CliResult> {
  const command = resolveOrcaCli(deps.env);
  return deps.run === undefined
    ? runCliAsync(command, args, { env: deps.env, timeoutMs: COMMAND_TIMEOUT_MS })
    : deps.run(command, args);
}

/**
 * The owner's bots, as `orca-ide bot list --json` reports them: `.result.bots[]`, each record
 * carrying at least an `id`, and a `name` the owner typed. The listing holds no folder field, so
 * a bot's folder comes from the disk alone (see `findBotFolder`); this answers only who the bots
 * are. A listing that could not be read, or that arrived without one, is a `failed` carrying the
 * reason rather than an empty list, because the two say different things to a screen.
 */
export async function listBots(deps: BotListDeps): Promise<BotChoices> {
  const listArgs = ["bot", "list", "--json"];
  let result: CliResult;
  try {
    result = await run(deps, listArgs);
  } catch (error) {
    return { state: "failed", reason: error instanceof Error ? error.message : String(error) };
  }
  const listed = readEnvelope(listArgs, result);
  if (!listed.ok) return { state: "failed", reason: listed.reason };
  const bots = botRecords(listed.result);
  if (bots === undefined) return { state: "failed", reason: "orca-ide bot list --json answered without a bot list" };
  return { state: "ready", bots };
}

/**
 * The bots `orca-ide bot list --json` reports: `.result.bots[]`, where each record
 * carries at least an `id`, and the record is matched by that id. The `name` is the owner's
 * own word for the bot and is kept as it arrives, blank when the record carries none; the id
 * is never used as a name, because it is what a command names a bot by, not a word the owner
 * reads. The listing holds no folder field, so a bot's folder comes from the disk alone, by
 * reading `bot.json` in each `bots/` folder.
 */
function botRecords(value: unknown): Array<{ id: string; name: string }> | undefined {
  const records = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && Array.isArray((value as { bots?: unknown }).bots)
      ? (value as { bots: unknown[] }).bots
      : undefined;
  if (records === undefined) return undefined;
  const bots: Array<{ id: string; name: string }> = [];
  for (const record of records) {
    if (typeof record !== "object" || record === null) return undefined;
    const item = record as { id?: unknown; name?: unknown };
    if (typeof item.id !== "string" || item.id === "") return undefined;
    bots.push({ id: item.id, name: typeof item.name === "string" ? item.name.trim() : "" });
  }
  return bots;
}

function currentFile(path: string, fs: WriteFs): { before: string; exists: boolean; observed: PreWriteState } {
  const observed = preWriteState(path, fs);
  if (observed.kind === "blocked") throw new Error(`${path} could not be observed: ${observed.cause}`);
  const entry = fs.entry(path);
  if (observed.kind === "absent") {
    if (entry.kind !== "absent") throw new Error(`${path} changed while the install was being read`);
    return { before: "", exists: false, observed };
  }
  if (entry.kind !== "file") throw new Error(`${path} is ${entry.kind}, not a regular file`);
  const bytes = observedBytes(observed);
  if (bytes === undefined) throw new Error(`${path} could not be read`);
  try {
    return { before: new TextDecoder("utf-8", { fatal: true }).decode(bytes), exists: true, observed };
  } catch {
    throw new Error(`${path} is not valid UTF-8 text`);
  }
}

function requireDirectory(path: string, fs: WriteFs): void {
  assertTestSafePath(path);
  const entry = fs.entry(path);
  if (entry.kind !== "directory") throw new Error(`${path} is ${entry.kind}, not an existing directory`);
}

function checkWritableParents(botDir: string, fs: WriteFs): void {
  for (const path of [join(botDir, "skills"), join(botDir, "skills", "dispatch"), join(botDir, "teams")]) {
    assertTestSafePath(path);
    const kind = fs.entry(path).kind;
    if (kind !== "absent" && kind !== "directory") throw new Error(`${path} is ${kind}, not a directory`);
  }
}

/**
 * The folder the bot lives in: the one folder under `botsDir` whose `bot.json` carries
 * the id. The bot listing reports no folder, so the folders are the only source, and a
 * malformed or unreadable `bot.json` says nothing about its neighbours: those folders
 * are passed over rather than failing the search. A bot Orca no longer lists leaves its
 * folder behind with a `bot.json` of its own id, so that folder is never a candidate:
 * only the id of the live bot the owner chose opens a folder, and the id is never matched
 * against a folder name or a name inside the file.
 */
function findBotFolder(
  botsDir: string,
  botId: string,
  readFs: ReadFs,
): { kind: "found"; dir: string } | { kind: "none" } | { kind: "ambiguous"; folders: string[] } {
  const entries = readFs.list(botsDir);
  if (entries === undefined) return { kind: "none" };
  const folders: string[] = [];
  for (const entry of entries) {
    let text: string | undefined;
    try {
      text = readFs.read(join(botsDir, entry, "bot.json"));
    } catch {
      continue;
    }
    if (text === undefined) continue;
    let claim: unknown;
    try {
      claim = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof claim === "object" && claim !== null && (claim as { id?: unknown }).id === botId) {
      folders.push(join(botsDir, entry));
    }
  }
  if (folders.length === 0) return { kind: "none" };
  if (folders.length > 1) return { kind: "ambiguous", folders };
  return { kind: "found", dir: folders[0] };
}

/** The one agent whose members need a model of their own before an install. */
const PI_AGENT = "pi";

/**
 * The members an install must refuse: every one that names agent `pi` and holds no
 * model, absent or blank, whether or not it is enabled. A pi worker started without a
 * model runs pi's own default, and the plugin ships no model id to stand in for one, so the
 * model has to be the owner's choice, made on the panel's Members tab. A member's own
 * `fallback` and a team-level `fallbacks` entry are not covered:
 * those runs only answer a provider error, and the lead passes `--model` to `worker-start`
 * only when the entry names one, so a blank model there is the agent's own default by design.
 */
function membersNeedingPiModel(members: readonly Member[]): string[] {
  return members
    .filter((member) => slotValue("agent", member.agent) === PI_AGENT && slotValue("model", member.model) === undefined)
    .map((member) => member.name);
}

/** The refusal for those members, naming each of them however many there are. */
function piModelRefusal(names: readonly string[]): BotInstallAnswer {
  const count = `${String(names.length)} ${names.length === 1 ? "member" : "members"}`;
  const has = names.length === 1 ? "has" : "have";
  const listed = names.map((name) => `"${name}"`).join(", ");
  return {
    state: "refused",
    reason:
      `${count} with agent pi ${has} no model: ${listed}. A pi worker started without a model runs pi's ` +
      "own default, and this plugin ships none, so the owner chooses every one. Choose a model for each " +
      "of these members on the panel's Members tab, then press Install to bot again.",
  };
}

/**
 * The profiles an install cannot launch: every slot the file left with no agent chosen, which is
 * what the `incomplete` layer reports. Save takes these, and an unverified host rule is not one of
 * them, because nobody having been able to ask is not a defect in the file. A press is different:
 * the lead launches every profile the installed team holds, so the install refuses the team while
 * any of them stands and names each, the way `piModelRefusal` names the members that owe a model.
 * The rules raise `incomplete` at `agent` and nowhere else, so one sentence covers every line.
 */
function unchosenProfiles(team: ReadableTeamFile): string[] {
  const members = team.team.members;
  return installBlockers(team.validation.issues).map((issue) => {
    const parts = issue.path.split(".");
    if (parts[0] === "members") {
      const named = (members[Number(parts[1])]?.name ?? "").trim();
      return parts.length === 4
        ? `${named === "" ? `member ${String(Number(parts[1]) + 1)}` : named} fallback`
        : named;
    }
    if (parts[0] === "fallbacks") return `fallback ${String(Number(parts[2]) + 1)}`;
    return issue.path;
  });
}

/** The refusal for those profiles, naming each of them however many there are. */
function unchosenAgentRefusal(names: readonly string[]): BotInstallAnswer {
  const count = `${String(names.length)} ${names.length === 1 ? "profile" : "profiles"}`;
  const has = names.length === 1 ? "has" : "have";
  const listed = names.map((name) => `"${name}"`).join(", ");
  return {
    state: "refused",
    reason:
      `${count} in this team ${has} no agent: ${listed}. A profile with no agent cannot be launched, ` +
      "so choose an agent for each of them on the panel's Members tab, then press Install to bot again.",
  };
}

function hashPlan(bot: string, files: Plan["files"], registerTool: boolean, serverPath: string): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify({
    bot,
    registerTool,
    serverPath,
    files: files.map(({ path, before, exists, bytes }) => [path, before, exists, Buffer.from(bytes).toString("base64")]),
  }));
  return hash.digest("hex");
}

/**
 * The words an install answer uses for the lead's bot: the name its owner gave it, which is what
 * `orca-ide bot list` reports beside the id. The id lives in the team file and in the request, so
 * nothing a person reads carries it; a listing that named no bot leaves this the fact to say.
 */
function botWords(name: string): string {
  const named = name.trim();
  return named === "" ? "a bot with no name in Orca" : named;
}

async function makePlan(
  deps: BotInstallDeps,
  team: ReadableTeamFile,
  teamFile: { path: string; changed: boolean },
  serverPath: string,
): Promise<Plan | BotInstallAnswer> {
  const botId = team.team.lead.bot;
  // The shipped preset names no bot, so an install asked for before the owner has chosen one has
  // no folder to write into. It is refused in one plain line, and no path is planned, so nothing
  // is written and nothing is left half-installed.
  if (botId === undefined || botId.trim() === "") {
    return {
      state: "refused",
      reason: "the team names no lead bot. Choose the bot the lead runs as on the panel's Team tab, then press Install to bot again.",
    };
  }
  const needingPiModel = membersNeedingPiModel(team.team.members);
  if (needingPiModel.length > 0) return piModelRefusal(needingPiModel);
  if (needingPiModel.length > 0) return piModelRefusal(needingPiModel);
  // A profile with no agent cannot be launched, so no bot is touched while one stands: the refusal
  // names each, and the panel lists the same lines the worker refuses here.
  const unchosen = unchosenProfiles(team);
  if (unchosen.length > 0) return unchosenAgentRefusal(unchosen);
  const listed = await listBots(deps);
  if (listed.state === "failed") {
    return { state: "refused", reason: `could not check with Orca whether the lead's bot exists: ${listed.reason}` };
  }
  const bots = listed.bots;
  const record = bots.find((entry) => entry.id === botId);
  if (record === undefined) {
    return {
      state: "missingBot",
      bot: botId,
      reason: "The lead's bot is not one of Orca's bots. Choose the lead's bot on the panel's Team tab from the bots Orca lists, then press Install to bot again.",
    };
  }
  const botName = record.name;
  // What every answer below says for this bot. The id is what the file holds and what the bot
  // commands take, so the words a person reads name the bot as its owner named it.
  const botNamed = botWords(botName);

  const botsDir = join(deps.roots.orcaRoot, "bots");
  requireDirectory(deps.roots.orcaRoot, deps.writeFs);
  requireDirectory(botsDir, deps.writeFs);
  const folder = findBotFolder(botsDir, botId, deps.readFs);
  if (folder.kind === "none") {
    return {
      state: "refused",
      reason: `bot ${botNamed} is listed in Orca, but no folder under ${botsDir} holds its bot.json, so there is no bot folder to install into`,
    };
  }
  if (folder.kind === "ambiguous") {
    return {
      state: "refused",
      reason: `more than one folder under ${botsDir} claims to hold bot ${botNamed}: ${folder.folders.join(", ")}. Install writes into one folder and will not guess between them`,
    };
  }
  const botDir = folder.dir;
  requireDirectory(botDir, deps.writeFs);
  checkWritableParents(botDir, deps.writeFs);

  const teamName = teamFileName(team.team.team.name);
  if (teamName === "") return { state: "refused", reason: "the team name cannot name an installed team file" };
  let detail: string | undefined;
  try {
    detail = await toolDetail(deps, botId);
  } catch (error) {
    return { state: "refused", reason: `could not inspect tools on bot ${botNamed}: ${error instanceof Error ? error.message : String(error)}` };
  }
  let teamCopy = join(botDir, "teams", teamName);
  if (detail !== undefined) {
    const prefix = `node ${serverPath} --team `;
    const bound = detail.startsWith(prefix) ? detail.slice(prefix.length) : "";
    const name = basename(bound);
    if (dirname(bound) !== join(botDir, "teams") || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.team\.json$/.test(name) ||
        bound !== join(botDir, "teams", name)) {
      return { state: "refused", reason: `bot ${botNamed} already has an agent-profiles tool with an unknown team binding. It was not replaced.` };
    }
    botToolCommand(serverPath, bound);
    teamCopy = bound;
  }
  const filesToWrite: Array<{ path: string; bytes: Uint8Array }> = [];
  if (team.team.lead.instructions !== undefined) {
    filesToWrite.push({ path: join(botDir, "SOUL.md"), bytes: new TextEncoder().encode(team.team.lead.instructions) });
  }
  if (team.team.lead.dispatchSkill ?? DISPATCH_SKILL_DEFAULT) {
    // The two skills a lead reads travel together, and this folder is where the lead bot gets both
    // of them: the dispatch skill answers who the work goes to and how it is launched, and the team
    // loop skill answers how the work is named, split, verified and reported. Orca loads a bot's
    // skills from the bot's own folder, so the team loop skill lives here and nowhere under the
    // home. One flag covers both, because a lead with only half the guidance would follow a loop
    // that names a launch it cannot read, or a launch with no loop around it. A file that leaves the
    // flag out takes `DISPATCH_SKILL_DEFAULT`, which is what the shipped preset does, so a team made
    // from that preset gets both skills and its lead prompt names two installed skills.
    filesToWrite.push({
      path: join(botDir, "skills", "dispatch", "SKILL.md"),
      bytes: deps.skillBytes(DISPATCH_SKILL_NAME),
    });
    filesToWrite.push({
      path: join(botDir, "skills", TEAM_LOOP_SKILL_NAME, "SKILL.md"),
      bytes: deps.skillBytes(TEAM_LOOP_SKILL_NAME),
    });
  }
  filesToWrite.push({ path: teamCopy, bytes: new TextEncoder().encode(team.text) });

  const files: Plan["files"] = [];
  for (const file of filesToWrite) {
    assertTestSafePath(file.path);
    const current = currentFile(file.path, deps.writeFs);
    files.push({ ...file, ...current });
  }

  const registerTool = detail === undefined;
  const confirmHash = hashPlan(botId, files, registerTool, serverPath);
  return {
    bot: botId,
    botName,
    memberCount: team.team.members.length,
    files,
    teamFile,
    serverPath,
    teamCopy,
    registerTool,
    confirmHash,
  };
}

/**
 * The short confirm one press of Install draws: which bot the files are for, how many members ride
 * along, and which files their bytes would change.
 *
 * A file that already holds these bytes is left out of the list, so what a person reads is the whole
 * of what the press would do, and an empty list means the bot already holds the team. A file that
 * stands there with other bytes is marked as overwritten, because replacing a file the owner can
 * open is the one thing on this list they cannot see for themselves; a file that does not exist yet
 * needs no such word. The team file the owner edits is listed by the same rule, since an install of
 * edits puts those bytes on disk before it touches the bot.
 */
export async function confirmBotInstall(
  deps: BotInstallDeps,
  team: ReadableTeamFile,
  teamFile: { path: string; changed: boolean },
  serverPath: string,
): Promise<BotInstallAnswer> {
  try {
    const plan = await makePlan(deps, team, teamFile, serverPath);
    if ("state" in plan) return plan;
    const files: BotInstallFile[] = [];
    if (plan.teamFile.changed) files.push({ path: plan.teamFile.path, overwrite: true });
    for (const file of plan.files) {
      if (file.exists && equalBytes(new TextEncoder().encode(file.before), file.bytes)) continue;
      files.push({ path: file.path, overwrite: file.exists });
    }
    return {
      state: "confirm",
      bot: plan.bot,
      botName: plan.botName,
      memberCount: plan.memberCount,
      confirmHash: plan.confirmHash,
      files,
      registerTool: plan.registerTool,
      ...(!plan.registerTool && files.some((file) => file.path === plan.teamCopy && file.overwrite) ? { replaceTeam: true } : {}),
    };
  } catch (error) {
    return { state: "refused", reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Put the planned bytes on the lead's bot and register the tool, once the confirm has been answered.
 *
 * The plan is made again from the disk here, and its digest has to answer to the one the confirm
 * handed back: bytes that moved between the two presses stop the install rather than being run
 * anyway. Each file is then written from the state it was observed in and read back, so an answer of
 * `installed` means every one of those bytes was found on disk afterwards, and a file the bot already
 * held is left alone.
 */
export async function installToBot(
  deps: BotInstallDeps,
  team: ReadableTeamFile,
  teamFile: { path: string; changed: boolean },
  serverPath: string,
  confirmHash: string,
): Promise<BotInstallAnswer> {
  const written: Array<{ path: string; wrote: boolean }> = [];
  try {
    const plan = await makePlan(deps, team, teamFile, serverPath);
    if ("state" in plan) return plan;
    if (plan.confirmHash !== confirmHash) {
      return {
        state: "stale",
        reason: "The bot or one of its files changed after you confirmed. Press Install to bot again to see the files as they stand now.",
      };
    }

    for (const file of plan.files) {
      let outcome: ReturnType<typeof writeObservedFile>;
      let found: Uint8Array | undefined;
      try {
        outcome = writeObservedFile({ path: file.path, bytes: file.bytes, fs: deps.writeFs, observed: file.observed });
        found = deps.writeFs.read(file.path);
      } catch (error) {
        return {
          state: "partial",
          reason: `${file.path} could not be written: ${error instanceof Error ? error.message : String(error)}`,
          files: written,
        };
      }
      if (found === undefined || !equalBytes(found, file.bytes)) {
        return { state: "partial", reason: `${file.path} could not be confirmed after writing`, files: written };
      }
      written.push({ path: file.path, wrote: outcome.wrote });
    }

    if (plan.registerTool) {
      const command = botToolCommand(serverPath, plan.teamCopy);
      const result = await run(deps, ["bot", "tools", "add", command, "--name", TOOL_NAME, "--bot", plan.bot]);
      if (result.exit !== 0) return { state: "partial", reason: `the files were written, but the MCP tool could not be registered: ${failureText(result)}`, files: written };
    }
    if (await toolDetail(deps, plan.bot) !== `node ${serverPath} --team ${plan.teamCopy}`) {
      return { state: "partial", reason: "the files were written, but the MCP tool binding was not confirmed on the bot", files: written };
    }
    return { state: "installed", bot: plan.bot, files: written, registeredTool: plan.registerTool };
  } catch (error) {
    if (written.length > 0) {
      return { state: "partial", reason: error instanceof Error ? error.message : String(error), files: written };
    }
    return { state: "refused", reason: error instanceof Error ? error.message : String(error) };
  }
}
