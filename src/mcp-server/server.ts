#!/usr/bin/env node
// The contributed MCP server: the lead agent's read-only window onto a team file.
//
// It is a stdio JSON-RPC process, launched by Orca with the *launched agent's* working
// directory, and reachable by any lead agent Orca can start, so it is deliberately dumb. It
// reads one team file and answers two questions about it. It resolves no CLI, opens no
// socket, holds no state between requests, and never writes: the team file is the plugin's
// data, and the panel is the only thing that edits it.
//
// Which team file is decided in one place, `resolveTeamSource`, in a fixed order:
// `--team <path>`, then `AGENT_PROFILES_TEAM`, then `team.json` beside the server file,
// then the nearest `*.team.json` upward from the working directory. The second step matters
// more than it looks: the working directory is the launched agent's, and a worker started in
// a linked worktree has a different one from the lead agent that chose it, so an environment
// variable is what keeps a worker reading the team it was dispatched from.
//
// The tool schemas and the validator are the ones the plugin's own surfaces use, imported
// from `src/shared/` and inlined at build time, so the lead is never shown a field the
// plugin's editor and the validator disagree about.
//
// Everything on stdout is JSON-RPC and nothing else; diagnostics go to stderr, where a stray
// `console.log` would otherwise be read as a malformed frame by the connecting agent.

import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { z } from "../../node_modules/zod/index.js";

import { MCP_SERVER_FILE, MCP_SERVER_MAIN_EXPORT, TEAM_FILE_SUFFIX } from "../shared/paths.ts";
import { gateBlocked, validateTeam, type TeamFile } from "../shared/schema.ts";
import { nameKey, nameListed, slotValue } from "../shared/slots.ts";

const SERVER_NAME = "agent-profiles";
const SERVER_VERSION = "0.1.0";

/** The protocol revision this server speaks. */
const PROTOCOL_VERSION = "2024-11-05";
/** Revisions it will answer to: anything else is refused with an explicit error. */
const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"]);

const JSONRPC_INTERNAL_ERROR = -32603;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_PARSE_ERROR = -32700;

/** The team file to read, and how it was chosen. */
export type TeamSource =
  | { path: string; origin: "argument" | "environment" | "beside server" | "working directory" }
  | { error: string };

/** One member as `list_profiles` shows it: the choosing fields, and nothing else. */
export type ListedMember = {
  name: string;
  whenToUse: string;
  notFor: string;
  writes: boolean;
  selection: string;
};

/** What `list_profiles` returns. */
export type ProfileListing = {
  team: string;
  description?: string;
  lead: { name: string };
  members: ListedMember[];
};

/** A fallback as the lead reads it. */
export type FallbackView = {
  agent?: string;
  model?: string;
  effort?: string;
  when: string;
};

/**
 * What `get_profile` returns for one member: exactly these eight fields.
 *
 * `agent`, `model` and `effort` are absent when the team leaves that choice to the host, and
 * absent means the key is not in the JSON at all, never `""`: an empty model handed to a
 * launch becomes `--model ""`, which is a different choice from no choice.
 */
export type MemberProfile = {
  agent?: string;
  model?: string;
  effort?: string;
  instructions: string;
  fallback?: FallbackView;
  writes: boolean;
  folders: string[];
  selection: string;
};

/** A tool's definition as `tools/list` reports it. */
export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

/** The two tools, and nothing else (brief 210-218). */
export const TOOL_NAMES = ["list_profiles", "get_profile"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const listProfilesSchema = z.object({}).strict();
const getProfileSchema = z.object({ name: z.string() }).strict();

/**
 * The tool descriptions, which are the rules.
 *
 * The description is the only thing a lead agent is guaranteed to read before it calls the
 * tool, so "this is where you read what a member is for" and "copy these settings into your
 * launch call yourself" live here as well as in the skill text.
 */
const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  list_profiles:
    "List the team's lead and its enabled members for choosing whom to dispatch: name, whenToUse, notFor, writes and selection only. Call this first to choose a member. It deliberately does not return agent, model, effort or instructions: those belong to the chosen member alone, so call get_profile for one member rather than reading every profile.",
  get_profile:
    "Read the chosen member's launch settings - agent, model, effort, instructions, fallback - plus writes, folders and selection. Pass the exact name from list_profiles. Copy the returned agent, model and effort into the worker-start call yourself: this server never starts a worker and never writes a team file.",
};

/** The tools, in the order `tools/list` reports them. */
export const TOOLS: Tool[] = [
  { name: "list_profiles", description: TOOL_DESCRIPTIONS.list_profiles, inputSchema: listProfilesSchema.toJSONSchema() },
  { name: "get_profile", description: TOOL_DESCRIPTIONS.get_profile, inputSchema: getProfileSchema.toJSONSchema() },
];

function log(message: string): void {
  process.stderr.write(`[agent-profiles] ${message}\n`);
}

/** The value `main` exports, which is what the manifest's `main` names. */
export function main(): void {
  runServer();
}

Object.defineProperty(main, MCP_SERVER_MAIN_EXPORT, { value: main });

type RpcId = string | number | null;

type RpcMessage = {
  jsonrpc: "2.0";
  id?: RpcId;
  method?: string;
  params?: unknown;
};

/** A reply, or `undefined` for a notification, which gets no response at all. */
export type RpcReply = { jsonrpc: "2.0"; id: RpcId; result?: unknown; error?: { code: number; message: string } };

function ok(id: RpcId, result: unknown): RpcReply {
  return { jsonrpc: "2.0", id, result };
}

function err(id: RpcId, code: number, message: string): RpcReply {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function parseMessage(line: string): RpcMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record["jsonrpc"] !== "2.0") return undefined;
  const id = record["id"];
  const hasId = id === undefined || id === null || typeof id === "string" || typeof id === "number";
  if (!hasId) return undefined;
  return {
    jsonrpc: "2.0",
    ...(id === undefined ? {} : { id: id as RpcId }),
    ...(typeof record["method"] === "string" ? { method: record["method"] } : {}),
    ...(record["params"] === undefined ? {} : { params: record["params"] }),
  };
}

/**
 * Where the team file comes from.
 *
 * The order is fixed and each step is reported by name, because "which team am I reading?"
 * is the first question an owner asks when the answer is not the one they expected.
 */
export function resolveTeamSource(options: {
  argv: readonly string[];
  env: Record<string, string | undefined>;
  /** The server file's own directory, for the `team.json` beside it. */
  serverDir: string;
  cwd: string;
  exists(path: string): boolean;
}): TeamSource {
  const named = teamArgument(options.argv);
  if (named !== undefined) {
    if (named.value === "") return { error: "--team was given no path" };
    return { path: resolve(options.cwd, named.value), origin: "argument" };
  }

  const fromEnv = (options.env["AGENT_PROFILES_TEAM"] ?? "").trim();
  if (fromEnv !== "") return { path: resolve(options.cwd, fromEnv), origin: "environment" };

  const beside = join(options.serverDir, "team.json");
  if (options.exists(beside)) return { path: beside, origin: "beside server" };

  const upward = nearestTeamFile(options.cwd);
  if (upward !== undefined) return { path: upward, origin: "working directory" };

  return {
    error: `no team file: pass --team <path>, set AGENT_PROFILES_TEAM, or put a ${TEAM_FILE_SUFFIX} file at or above ${options.cwd}`,
  };
}

/** The `--team` argument, as `--team <path>` or `--team=<path>`. */
function teamArgument(argv: readonly string[]): { value: string } | undefined {
  for (let at = 0; at < argv.length; at += 1) {
    const token = argv[at] ?? "";
    if (token === "--team") return { value: (argv[at + 1] ?? "").trim() };
    if (token.startsWith("--team=")) return { value: token.slice("--team=".length).trim() };
  }
  return undefined;
}

function nearestTeamFile(from: string): string | undefined {
  let dir = resolve(from);
  for (;;) {
    const names = listTeamFilesHere(dir);
    // A directory holding several team files is left alone: there is no ordering between
    // them, and taking the first sorted name would read a team nobody chose.
    if (names.length === 1) return join(dir, names[0] ?? "");
    if (names.length > 1) return undefined;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function listTeamFilesHere(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.filter((name) => name.endsWith(TEAM_FILE_SUFFIX)).sort(compareNames);
}

function compareNames(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** What reading a team file produced: the validator's own answer, never a second parse. */
type TeamRead =
  | { ok: true; path: string; team: TeamFile; validation: ReturnType<typeof validateTeam> }
  | { ok: false; message: string };

function readTeam(source: TeamSource): TeamRead {
  if (!("path" in source)) return { ok: false, message: source.error };
  let text: string;
  try {
    text = readFileSync(source.path, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `${source.path} could not be read: ${reason}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `${source.path} is not valid JSON: ${reason}` };
  }
  const validation = validateTeam(parsed);
  if (validation.data === undefined) {
    const first = validation.issues.find((issue) => issue.layer === "structure");
    const said = first === undefined ? "its shape did not parse" : `${first.path}: ${first.message}`;
    return { ok: false, message: `${source.path} is not a team file: ${said}` };
  }
  return { ok: true, path: source.path, team: validation.data, validation };
}

/**
 * Whether a tool may serve this team at all.
 *
 * The answer comes from the gate, never from reading `result.data` and deciding the team
 * looks fine (amendment 58): a file whose shape did not parse has no `data`, and the team
 * the lead is shown has to be the one the validator parsed.
 *
 * The gate is **save**, the structure layer. Both of this server's tools are read-only, and
 * amendment 2 keeps unverified host facts from blocking a read-only surface: whether the
 * agent a member names is installed on this machine has nothing to do with a lead choosing
 * that member, and a server that refused on that would make a shared team unusable
 * everywhere except the host it was written on.
 */
function refusal(read: TeamRead & { ok: true }): string | undefined {
  if (!gateBlocked(read.validation, "save")) return undefined;
  const lines = read.validation.issues
    .filter((issue) => issue.layer === "structure")
    .map((issue) => `  ${issue.path}: ${issue.message}`)
    .join("\n");
  return `${read.path} is not a valid team file:\n${lines}`;
}

/** A tool's answer. `isError` is how MCP reports a refusal; the JSON-RPC call still succeeded. */
export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function toolText(text: string, isError = false): ToolResult {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

function toolJson(value: unknown): ToolResult {
  return toolText(JSON.stringify(value, null, 2));
}

/** The enabled members, in file order. A disabled member is hidden from both tools. */
function enabledMembers(team: TeamFile): TeamFile["members"] {
  return team.members.filter((member) => member.enabled !== false);
}

/**
 * What `list_profiles` returns, and the only shape it has.
 *
 * `agent`, `model`, `effort` and `instructions` never appear here. The two-stage reading is
 * the whole design of the tool surface: a lead that sees every member's model picks models
 * instead of reading guidance, which is what brief 216-218 forbids.
 */
export function listProfiles(team: TeamFile): ProfileListing {
  return {
    team: team.team.name,
    ...(team.team.description === undefined ? {} : { description: team.team.description }),
    lead: { name: team.lead.name },
    members: enabledMembers(team).map((member) => ({
      name: member.name,
      whenToUse: member.whenToUse,
      notFor: member.notFor ?? "",
      writes: member.writes,
      selection: member.selection ?? "auto",
    })),
  };
}

/**
 * What `get_profile` returns for one member, or `undefined` when no enabled member has that
 * name.
 *
 * The launch slots go through `slotValue`, so the lead receives the value a launch compares
 * with rather than the author's string: `" pi "` arrives as `pi`, and a `model` of only
 * whitespace is absent, because an empty model means the agent's default. `instructions` is
 * author text and stays verbatim.
 *
 * `fallback` is the member's own, or the top-level `fallbacks[]` entry naming the member,
 * which is how a converted team's fallback still reaches the lead.
 */
export function getProfile(team: TeamFile, name: string): MemberProfile | undefined {
  const wanted = nameKey(name);
  if (wanted === undefined) return undefined;
  const member = enabledMembers(team).find((each) => nameKey(each.name) === wanted);
  if (member === undefined) return undefined;

  const topLevel = (team.fallbacks ?? []).find((entry) => nameListed(entry.for, name));
  const fallback = member.fallback ?? (topLevel === undefined ? undefined : { agent: topLevel.agent, model: topLevel.model, effort: topLevel.effort, when: topLevel.when });

  const profile: MemberProfile = {
    instructions: member.instructions ?? "",
    writes: member.writes,
    folders: [...(member.folders ?? [])],
    selection: member.selection ?? "auto",
  };
  const agent = slotValue("agent", member.agent);
  if (agent !== undefined) profile.agent = agent;
  const model = slotValue("model", member.model);
  if (model !== undefined) profile.model = model;
  const effort = slotValue("effort", member.effort);
  if (effort !== undefined) profile.effort = effort;
  if (fallback !== undefined) profile.fallback = slotFallback(fallback);
  return profile;
}

function slotFallback(fallback: { agent: string; model?: string; effort?: string; when: string }): FallbackView {
  const view: FallbackView = { when: fallback.when };
  const agent = slotValue("agent", fallback.agent);
  if (agent !== undefined) view.agent = agent;
  const model = slotValue("model", fallback.model);
  if (model !== undefined) view.model = model;
  const effort = slotValue("effort", fallback.effort);
  if (effort !== undefined) view.effort = effort;
  return view;
}

/** The `name` argument, trimmed. An empty one is refused rather than matched against none. */
function nameArgument(params: unknown): { name: string } | { error: string } {
  if (typeof params !== "object" || params === null) return { error: "get_profile needs an object with a name" };
  const record = params as Record<string, unknown>;
  if (typeof record["name"] !== "string") return { error: "get_profile needs a name" };
  const name = record["name"].trim();
  if (name === "") return { error: "get_profile's name is empty" };
  return { name };
}

function callTool(name: string, params: unknown, source: TeamSource): ToolResult {
  if (!isToolName(name)) {
    return toolText(`unknown tool "${name}"; this server offers ${TOOL_NAMES.join(", ")}`, true);
  }
  const schema = name === "list_profiles" ? listProfilesSchema : getProfileSchema;
  const parsed = schema.safeParse(params ?? {});
  if (!parsed.success) {
    const said = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    return toolText(`invalid arguments for ${name}: ${said}`, true);
  }
  if (name === "get_profile") {
    const named = nameArgument(params);
    if ("error" in named) return toolText(named.error, true);
  }

  const read = readTeam(source);
  if (!read.ok) return toolText(read.message, true);
  const blocked = refusal(read);
  if (blocked !== undefined) return toolText(blocked, true);

  if (name === "list_profiles") return toolJson(listProfiles(read.team));

  const named = nameArgument(params);
  if ("error" in named) return toolText(named.error, true);
  const profile = getProfile(read.team, named.name);
  if (profile === undefined) {
    const names = enabledMembers(read.team).map((member) => member.name);
    const said = names.length === 0 ? "this team has no enabled members" : `the enabled members are ${names.map((each) => `"${each}"`).join(", ")}`;
    return toolText(`no enabled member named "${named.name}"; ${said}`, true);
  }
  return toolJson(profile);
}

function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

function handle(message: RpcMessage, source: TeamSource): RpcReply | undefined {
  const id = message.id ?? null;
  const isNotification = message.id === undefined || message.id === null;

  switch (message.method) {
    case "initialize": {
      const params = (message.params ?? {}) as { protocolVersion?: unknown };
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION;
      if (!SUPPORTED_PROTOCOL_VERSIONS.has(asked)) {
        return err(id, JSONRPC_INVALID_REQUEST, `unsupported protocolVersion "${asked}"; this server speaks ${[...SUPPORTED_PROTOCOL_VERSIONS].join(", ")}`);
      }
      return ok(id, {
        protocolVersion: asked,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, title: "Agent Profiles", version: SERVER_VERSION },
      });
    }
    case "ping":
      return isNotification ? undefined : ok(id, {});
    case "notifications/initialized":
    case "notifications/cancelled":
      return undefined;
    case "tools/list":
      return ok(id, { tools: TOOLS });
    case "tools/call": {
      const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
      if (typeof params.name !== "string") return err(id, JSONRPC_INVALID_PARAMS, "tools/call requires a tool name");
      return ok(id, callTool(params.name, params.arguments, source));
    }
    default:
      if (message.method === undefined) return err(id, JSONRPC_INVALID_REQUEST, "a JSON-RPC message requires a method");
      if (isNotification) return undefined;
      return err(id, JSONRPC_METHOD_NOT_FOUND, `${message.method} is not a method of this server`);
  }
}

/** One line of stdin in, at most one reply on stdout, and never a thrown error. */
export function handleLine(line: string, source: TeamSource): RpcReply | undefined {
  const message = parseMessage(line);
  if (message === undefined) return err(null, JSONRPC_PARSE_ERROR, "the received line is not a JSON-RPC 2.0 object");
  try {
    return handle(message, source);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(`${message.method ?? "<no method>"} failed: ${reason}`);
    // A notification that threw must still not answer, or the agent would read the error
    // frame as the reply to a message that never asked for one.
    if (message.id === undefined || message.id === null) return undefined;
    return err(message.id, JSONRPC_INTERNAL_ERROR, `${message.method ?? "request"} failed: ${reason}`);
  }
}

function runServer(): void {
  const source = resolveTeamSource({
    argv: process.argv.slice(2),
    env: process.env,
    serverDir: dirname(entryPath()),
    cwd: process.cwd(),
    exists: (path) => {
      try {
        return existsSync(path);
      } catch {
        return false;
      }
    },
  });
  const described = "path" in source ? `${source.origin}: ${source.path}` : source.error;
  log(`reading the team from ${described}; cwd ${process.cwd()}`);

  const lines = createInterface({ input: process.stdin, terminal: false });
  lines.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    const reply = handleLine(trimmed, source);
    if (reply === undefined) return;
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
  lines.on("close", () => process.exit(0));
}

/**
 * This file's own path on disk.
 *
 * The real path, not `process.argv[1]`: the server is launched through the stable copy's
 * path, which may be reached through a symlinked folder, and the `team.json` beside it is
 * found from where the file really is.
 */
function entryPath(): string {
  try {
    return realpathSync(fileURLToPath(import.meta.url));
  } catch {
    const launched = process.argv[1];
    return launched !== undefined && isAbsolute(launched) ? launched : join(process.cwd(), MCP_SERVER_FILE);
  }
}

/**
 * True when this file is the process entry, not something a test imported.
 *
 * Both sides are compared as real paths: Node loads the entry module from its real path, so
 * `node <link>/mcp-server.mjs` through a symlinked folder still counts as the entry, while
 * `process.argv[1]` keeps the link.
 */
function isEntrypoint(): boolean {
  const launched = process.argv[1];
  if (launched === undefined) return false;
  try {
    return realpathSync(launched) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) main();
