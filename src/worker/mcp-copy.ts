// The stable copy of the MCP server, and the ownership header on it.
//
// Orca launches `contributes.mcpServers` with the launched agent's working directory, and
// names an installed plugin's folder by a content hash, so the manifest cannot point at
// `dist/mcp-server.mjs`: the server is copied to a stable path under the home directory
// and every registration names that path (D14, D28). The root is `os.homedir()/.orca`,
// never `$ORCA_USER_DATA_PATH`, which the plugin host sets to Orca's Electron profile
// directory (amendment 25); `src/shared/paths-node.ts` builds it.
//
// The copy carries an ownership header naming the plugin and the version that wrote it
// (amendment 26). Two things follow, and both are refusals rather than repairs:
//
//   - A file at that path with no header is someone else's. The catalog's
//     `erom.agent-profiles` shares this plugin id, so overwriting an unowned file could
//     replace a different vendor's server.
//   - A file written by a *newer* version of this plugin is left alone. Whichever install
//     runs last must not downgrade the other.
//
// Every write goes through `fs-writer.ts`, the single writer under `src/**`, so the byte
// comparison is exact and the write itself is temp-plus-rename.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

import { childEnv, type Env } from "../shared/cli.ts";
import { MCP_SERVER_FILE, stableServerPath, type PathRoots } from "../shared/paths.ts";
import { resolveStableServerPath } from "../shared/paths-node.ts";
import { observedBytes, preWriteState, readBack, writeObservedFile, WriteBlocked, WriteModeUnknown, WriteStalePairing, nodeWriteFs, type PathProbe, type WriteFs, type WriteOutcome } from "./fs-writer.ts";

/** Who owns the stable copy: the values stamped into its header. */
export type Ownership = {
  /** The manifest's `id`, which is what a refusal is actually about. */
  plugin: string;
  /** The manifest's `name`, for whoever opens the file. */
  pluginName: string;
  /** The manifest's `version`, which decides who may overwrite whom. */
  version: string;
};

/** The markers around an ownership header, exported so the skill's comment form matches. */
export const HEADER_START = ">>> agent-profiles-owned-file >>>";
export const HEADER_END = "<<< agent-profiles-owned-file <<<";
/** Only this many leading bytes are searched for the header. */
export const HEADER_SCAN_BYTES = 4096;

/** The header the stable copy is written with. A comment block, so the file still runs. */
export function ownershipHeader(ownership: Ownership): string {
  return [
    `// ${HEADER_START}`,
    `// plugin: ${ownership.plugin}`,
    `// plugin-name: ${ownership.pluginName}`,
    `// plugin-version: ${ownership.version}`,
    "// Do not edit: the Agent Profiles plugin installs and replaces this file.",
    `// ${HEADER_END}`,
    "",
  ].join("\n");
}
/**
 * The bytes a header-installed file carries: its shebang, then the ownership header,
 * then the body unchanged.
 *
 * A `#!` line is a shebang only at byte 0. Anywhere else it is bare text and Node
 * refuses to parse the file, so the header goes after it rather than in front: what
 * `node <path>` and `node --check <path>` see is a runnable file that still carries the
 * markers ownership is read from. Every header-installed artifact is a bundle whose
 * first line is the shebang its entry carries, so that line is lifted verbatim and put
 * back first, and a body with no shebang keeps the header at the top of the file.
 */
export function ownedBytesWithHeader(body: Uint8Array | string, ownership: Ownership): Uint8Array {
  const text = typeof body === "string" ? body : new TextDecoder().decode(body);
  const shebang = leadingShebangLine(text);
  const head = shebang === undefined ? "" : `${shebang}\n`;
  return new TextEncoder().encode(`${head}${ownershipHeader(ownership)}${text.slice(head.length)}`);
}

/** The `#!` line a bundle starts with, without its line break, or nothing when it has none. */
function leadingShebangLine(text: string): string | undefined {
  if (!text.startsWith("#!")) return undefined;
  const end = text.indexOf("\n");
  return end < 0 ? text : text.slice(0, end);
}

/** The header's `key: value` lines, as far as the end marker. */
function headerLines(text: string): string[] | undefined {
  const start = text.indexOf(HEADER_START);
  const end = text.indexOf(HEADER_END);
  if (start < 0 || end < 0 || end < start) return undefined;
  return text.slice(start + HEADER_START.length, end).split("\n");
}

/**
 * The header this file was written with, or `undefined` when it carries none.
 *
 * A header that is present but unreadable counts as no header: the safe answer to "whose
 * file is this?" when the answer cannot be read is that it is not ours.
 */
export function readOwnership(bytes: Uint8Array | string): Ownership | undefined {
  const text = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
  const lines = headerLines(text.slice(0, HEADER_SCAN_BYTES));
  if (lines === undefined) return undefined;
  const fields = new Map<string, string>();
  for (const line of lines) {
    const match = /^\s*\/\/\s*([a-z-]+):\s*(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) fields.set(match[1], match[2].trim());
  }
  const plugin = fields.get("plugin");
  const version = fields.get("plugin-version");
  if (plugin === undefined || plugin === "" || version === undefined || version === "") return undefined;
  return { plugin, pluginName: fields.get("plugin-name") ?? plugin, version };
}

/** Whose file an owned path holds, as one read of its header decides it. */
export type OwnershipVerdict =
  /** A readable header naming this plugin: this plugin may replace the file, and a command may name it. */
  | { kind: "ours"; owner: Ownership }
  /** No header, or one too damaged to read: the safe answer to "whose file is this?" is that it is not ours. */
  | { kind: "unowned" }
  /** A readable header naming a different plugin. */
  | { kind: "foreign"; owner: Ownership };

/**
 * Ask one file whose it is, against the plugin asking.
 *
 * `readOwnership` answers whether a header can be read; this answers whether the header names
 * *this* plugin, which is the question the two holders of an owned path really face. The install
 * refuses to replace a file this does not call ours, and the bind command hands a line over only
 * for a file the same install would accept. Both ask through here so they cannot disagree: an
 * answer that accepted any header at all would tell the owner to register as this plugin's tool
 * the very program its own installer refuses to write. A header that cannot be read counts as
 * not ours, which is `readOwnership`'s own rule. The header's version plays no part, because it
 * decides who may overwrite whom, not whose file the path holds.
 */
export function judgeOwnership<Bytes extends Uint8Array | string>(
  bytes: Bytes,
  ownership: Ownership,
  readHeader: (bytes: Bytes) => Ownership | undefined = readOwnership,
): OwnershipVerdict {
  const owner = readHeader(bytes);
  if (owner === undefined) return { kind: "unowned" };
  if (owner.plugin !== ownership.plugin) return { kind: "foreign", owner };
  return { kind: "ours", owner };
}

/**
 * Compare two versions written as dot-separated numbers.
 *
 * Only numbers are compared, so a pre-release tag cannot make a build look newer than the
 * release it leads to: `0.1.0-beta` and `0.1.0` are the same version for the purpose of
 * deciding who may overwrite whom, which is the only thing this ordering decides.
 */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string) => value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const diff = (left[at] ?? 0) - (right[at] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/** What an install attempt did. */
export type InstallOutcome = {
  path: string;
  /**
   * `installed` wrote the bytes and read them back from the path, `unchanged` found the path
   * already holding those bytes and confirmed them by the same no-follow read, and each carries the
   * permission bits this run settled on, read back off the file that was reached. `refused` wrote
   * nothing, and `unverified` is the answer for a path this run cannot attest to: the read-back did
   * not confirm the bytes, or the run never had bits for it to confirm, whether or not this run
   * renamed them into place. `unverified` is not a success and no surface may report it as one, link
   * to it, or start it.
   *
   * `blocked` is the answer when the state at the path could not be established before any write:
   * the entry never came back, or a name that `lstat` called a file gave no bytes, so no ownership
   * header could be read to decide whose file this is. Nothing was made, renamed or linked. It is
   * deliberately neither `refused`, which is a judgement about a file somebody did read, nor
   * `unverified`, which is a judgement about bytes this run put there; no surface may start or
   * link to a `blocked` path either.
   *
   * What `installed` and `unchanged` attest to is byte equality at the moment of the read, not
   * the identity of the file: a name replaced with a file of the same bytes right after the
   * rename reads back the same and is reported the same.
   */
  status: "installed" | "unchanged" | "refused" | "unverified" | "blocked";
  /**
   * Whether this call put its own bytes at the path. True for `installed`, false for `unchanged`,
   * `refused` and `blocked`, and for `unverified` it is the difference between "this run wrote them
   * and cannot confirm them" and "this run wrote nothing and cannot attest to what is there".
   */
  wrote?: boolean;
  /** Why nothing was written: for `refused` the ownership conflict, for `blocked` the lookup that did not complete, for `unchanged` the no-op, and for `unverified` what the read-back could not confirm. */
  reason?: string;
  /** The temp file that was renamed into place, for `installed`, and for an `unverified` answer to a run that wrote. */
  temp?: string;
  /** The header the file now carries, when one could be read. */
  ownership?: Ownership;
};

/**
 * Say what a finished install left at `path`, from the bytes the path gives back.
 *
 * Both endings ask the name the same question, and it is the safe one: `readBack` asks what
 * stands there, then opens it without following a final-component link, so a link, a name that
 * will not open, or bytes that are not the intended ones comes back `unverified` rather than as a
 * success. The no-write ending needs the question as much as the rename does, because
 * either writer door decides not to write from an ordinary read, an answer's bytes or a fresh `read`,
 * which follows a
 * final-component link: without it a shared `SKILL.md` that is a link to identical bytes, or a
 * path whose read-back keeps failing, would answer `unchanged` and then be linked, started and
 * trusted by the next run.
 *
 * Nothing here removes or replaces anything: a rename this call made is not undone, and the path
 * is left for the owner to look at, exactly as the writer leaves a failed create.
 *
 * Every installer of the plugin's own artifacts asks through here - the stable server copy, the
 * skill and the team CLI - so the three cannot arrive at three different meanings of "installed".
 */
export function installedOutcome(
  path: string,
  wanted: Uint8Array,
  wrote: WriteOutcome,
  ownership: Ownership,
  probe: PathProbe,
): InstallOutcome {
  // Bytes and bits are attested by the same look. The read-back is handed the bits this run's decision
  // settled on, so a file that comes back carrying permission bits nobody here chose is no more
  // `installed` than one carrying other bytes. Neither success word means bytes alone: a run whose
  // answer learned no bits and whose caller chose none has nothing for the read-back to attest, so
  // the byte-equal ending it would have called `unchanged` is `unverified` like any other path this
  // run cannot vouch for. The writer's sentence about the bytes stays true; what is missing is the
  // other half of what a success word means here.
  const back = readBack(path, wanted, probe, wrote.mode);
  if (back === "holds-these-bytes" && wrote.mode !== undefined) {
    return wrote.wrote
      ? { path, status: "installed", wrote: true, temp: wrote.temp, ownership }
      : { path, status: "unchanged", wrote: false, reason: wrote.reason, ownership };
  }
  // Each ending says what this run did first, because a run that renamed bytes and a run that wrote
  // nothing are two situations wearing the same uncertainty. The path is the caller's to prefix, so
  // the sentence never names it twice.
  const did = wrote.wrote ? "this run wrote the bytes, and" : "this run wrote nothing, and";

  // Bytes confirmed, bits never in hand. The run settled on no bits, so the read-back was handed no
  // bits question to ask, and `unchanged` is a word for a run that attested both. This says which of
  // the two it confirmed, so a reader cannot take it for the attested no-change beside it.
  if (back === "holds-these-bytes") {
    return {
      path,
      status: "unverified",
      wrote: wrote.wrote,
      temp: wrote.temp,
      ownership,
      reason: `${did} the file holds the bytes this run expected under permission bits this run never learned, so they are unverified`,
    };
  }
  return {
    path,
    status: "unverified",
    wrote: wrote.wrote,
    temp: wrote.temp,
    ownership,
    reason:
      back === "cannot-read"
        ? `${did} the bytes at the path could not be read back, so they are unverified`
        : back === "holds-other-bytes"
          ? `${did} the file does not hold the bytes this run expected there`
          : back === "holds-other-bits"
            ? `${did} the file holds the bytes this run expected under permission bits that are not the ones this run decided on, so neither is confirmed`
            : `${did} the file would not say what permission bits it carries, so they are unverified`,
  };
}

/**
 * Put `wanted` at `path`, or say why the path will not take it.
 *
 * Every installed file of this plugin - the stable server copy, the shared skill, and the team CLI -
 * comes through this one function, so no installer can be the one that forgot to ask what stands at
 * the path before writing. One question is asked, and it is asked once: `preWriteState` answers
 * proven absence, bytes in hand, or a state the filesystem would not answer for. Proven absence
 * creates. Bytes in hand settle the ownership header. The third stops the run with `blocked`, before
 * any directory is made, any temp file created, or any rename. The write then goes through
 * `writeObservedFile`, which is the door that takes the answer the header was judged from and refuses
 * it if it is no longer the current one for this path and this filesystem - before the folder, before
 * the temp file, before the rename. A refused pairing retires the judgement rather than patching it:
 * `installOwnedFile` takes the whole ownership decision again from a fresh observation, and an install
 * that cannot pair within `PAIRING_ATTEMPTS` rounds reports `blocked` instead of writing.
 *
 * How a header is read is the caller's, because the three files wear it in different forms: a
 * JavaScript comment for the bundles, an HTML comment after the frontmatter for the skill. The bytes
 * to write are the caller's too, already carrying that header.
 *
 * What this cannot promise, and does not: the state was observed before the write, and the rename is
 * a separate operation. Against a process that can write the directory, a recheck just before the
 * rename would race the same moment it means to close, so none is attempted, and the guarantee is
 * about the state the plugin could see, not about a stranger's behaviour during the call. The
 * read-back then attests to byte equality at one moment, and the probe opens the path again. D75
 * holds all three limits.
 */
export function installOwnedFile(options: {
  /** Where the bytes go. */
  path: string;
  /** The bytes as they will stand on disk, ownership header included. */
  wanted: Uint8Array;
  /** Who is writing. */
  ownership: Ownership;
  /** The filesystem to write through. */
  fs: WriteFs;
  /** How this file's ownership header is read out of its bytes. */
  readHeader: (bytes: Uint8Array) => Ownership | undefined;
  /** The mode a finished file needs, when the installer rather than the file decides it. */
  desiredMode?: number;
}): InstallOutcome {
  const { path, wanted, ownership, fs } = options;
  // The ownership judgement and the write are one decision about one path, so they rest on one answer,
  // and `writeObservedFile` is what makes that a rule rather than a habit. It refuses an answer that is
  // no longer current before anything is touched, which is the sign that the header above was judged
  // from a file this write would not have seen. A stale judgement is retired, not repaired: observation,
  // header and pairing are all taken again, and an install that cannot establish a valid pairing inside
  // `PAIRING_ATTEMPTS` rounds reports `blocked` rather than writing on an answer it does not hold.
  for (let attempt = 1; ; attempt += 1) {
    const state = preWriteState(path, fs);
    if (state.kind === "blocked") {
      return { path, status: "blocked", wrote: false, reason: `the file could not be read to learn whose file it is, so nothing was written: ${state.cause}` };
    }
    if (state.kind === "read") {
      const bytes = observedBytes(state);
      if (bytes === undefined) {
        // A `read` answer from `preWriteState` always carries its bytes, so a handle without them never
        // came from it. That is this module's own bookkeeping failing rather than the filesystem
        // declining to answer, and the owner still sees the fail-closed family: nothing was written, and
        // nothing here claims a read was attempted or a byte was in doubt.
        return { path, status: "blocked", wrote: false, reason: "the answer this module holds for the path carries no bytes, which is its own bookkeeping rather than anything the filesystem said, so nothing was written" };
      }
      const owned = judgeOwnership(bytes, ownership, options.readHeader);
      if (owned.kind === "unowned") {
        return { path, status: "refused", reason: `the file carries no agent-profiles ownership header, so it is not this plugin's file to replace` };
      }
      if (owned.kind === "foreign") {
        return { path, status: "refused", reason: `the file belongs to plugin "${owned.owner.plugin}", not "${ownership.plugin}"`, ownership: owned.owner };
      }
      if (compareVersions(owned.owner.version, ownership.version) > 0) {
        return { path, status: "refused", reason: `the file was installed by a newer version (${owned.owner.version}) than this one (${ownership.version})`, ownership: owned.owner };
      }
    }
    let wrote: WriteOutcome;
    try {
      wrote = writeObservedFile({ path, bytes: wanted, fs, desiredMode: options.desiredMode, observed: state });
    } catch (error) {
      // The writer asks the same question itself, so an entry that turned between the two answers
      // stops here rather than renaming. Both routes carry the same claim: nothing was written.
      if (error instanceof WriteBlocked) {
        return { path, status: "blocked", wrote: false, reason: `the file could not be read to learn whose file it is, so nothing was written: ${error.causeText}` };
      }
      // A name whose permission bits are only reachable by following a link is the writer refusing to
      // leave bits it never decided, and it refuses before the folder, the temp file and the rename, so
      // nothing of this call is on the disk. The owner sees the same fail-closed family as a lookup that
      // would not answer, with the bits named as the cause rather than a read that failed.
      if (error instanceof WriteModeUnknown) {
        return { path, status: "blocked", wrote: false, reason: `the file's permission bits could not be learned without following the link, so nothing was written: ${error.causeText}` };
      }
      if (error instanceof WriteStalePairing) {
        if (attempt >= PAIRING_ATTEMPTS) {
          return { path, status: "blocked", wrote: false, reason: `this install could not establish a current answer for the path in ${PAIRING_ATTEMPTS} attempts, so nothing was written: ${error.causeText}` };
        }
        continue;
      }
      throw error;
    }
    return installedOutcome(path, wanted, wrote, ownership, fs);
  }
}

/**
 * How many times one install will make its ownership decision before it gives up.
 *
 * A pairing can only go stale between the judgement and the write, so a second look normally settles it,
 * and a third failing look means the path is being fought over rather than installed onto. The bound is
 * what keeps a retry honest: without it a rival could keep an install spinning forever.
 */
const PAIRING_ATTEMPTS = 3;

/**
 * Install `server` at the stable copy path, or explain why it will not.
 *
 * The bytes written are the bundle's shebang, the header, and the server bytes, so a
 * byte-equal re-run really is a no-op: the same input always produces the same output.
 */
export function installStableCopy(options: {
  /** The bundled server bytes, as `dist/mcp-server.mjs` holds them. */
  server: Uint8Array | string;
  /** Who is writing. */
  ownership: Ownership;
  /** Where the copy goes. Defaults to the real roots, guarded by the test tripwire. */
  path?: string;
  /** The filesystem to write through. */
  fs?: WriteFs;
}): InstallOutcome {
  const fs = options.fs ?? nodeWriteFs;
  const path = options.path ?? resolveStableServerPath();
  const bytes = typeof options.server === "string" ? new TextEncoder().encode(options.server) : options.server;
  const wanted = ownedBytesWithHeader(bytes, options.ownership);
  return installOwnedFile({ path, wanted, ownership: options.ownership, fs, readHeader: readOwnership });
}

/** Where the built server is read from, beside the worker this module is bundled into. */
export function bundledServerBytes(moduleUrl: string): Uint8Array {
  const beside = new URL(`./${MCP_SERVER_FILE}`, moduleUrl);
  return readFileSync(beside);
}

/** The stable copy's path under an Orca root, for the panel and the status line. */
export function stableCopyPath(roots: PathRoots): string {
  return stableServerPath(roots);
}

/** What asking the stable copy whether it is alive produced. */
export type ProbeResult =
  | { ok: true; protocolVersion: string; serverName: string }
  | { ok: false; reason: string };

/**
 * Ask `path` whether it is a server, by driving one `initialize` exchange.
 *
 * A contributed MCP server that fails to start produces no Orca log line at all, so this
 * is the only thing that can tell an owner their copy is dead (brief 272-273, 381-383).
 * It is launched with `node` from `PATH` (amendment 27): `process.execPath` in a worker is
 * Orca's Electron binary under a version-hashed appimage path, which is not what the
 * manifest or a registered bot tool should name. The child env is the D18 allowlist from
 * `src/shared/cli.ts`, so no Orca session variable reaches it.
 */
export function probeStableServer(
  path: string,
  options: { env?: Env; timeoutMs?: number; nodePath?: string; cwd?: string } = {},
): Promise<ProbeResult> {
  const env = childEnv(options.env ?? process.env);
  const timeoutMs = options.timeoutMs ?? 5000;
  const node = options.nodePath ?? "node";
  if (env["PATH"] === undefined || env["PATH"] === "") {
    return Promise.resolve({ ok: false, reason: "the worker env carries no PATH, so node cannot be found" });
  }
  if (!path.endsWith(".mjs")) {
    return Promise.resolve({ ok: false, reason: `${path} is not a .mjs file` });
  }

  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let buffer = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(node, [path], {
        env: env as NodeJS.ProcessEnv,
        cwd: options.cwd,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ ok: false, reason: `${node} could not be started: ${error instanceof Error ? error.message : String(error)}` });
      return;
    }

    const finish = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: `${path} did not answer initialize within ${timeoutMs} ms` }), timeoutMs);

    const stdout = child.stdout;
    const stderr = child.stderr;
    const stdin = child.stdin;
    if (stdout === null || stderr === null || stdin === null) {
      finish({ ok: false, reason: `${node} was started without the pipes the probe reads` });
      return;
    }

    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line === "") continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line) as unknown;
        } catch {
          continue; // The server's own diagnostics on stdout are not an answer.
        }
        const reply = parsed as { id?: unknown; result?: { protocolVersion?: unknown; serverInfo?: { name?: unknown } } };
        if (reply.id !== 1 || typeof reply.result !== "object" || reply.result === null) continue;
        const protocolVersion = reply.result.protocolVersion;
        const serverName = reply.result.serverInfo?.name;
        if (typeof protocolVersion !== "string" || typeof serverName !== "string") {
          finish({ ok: false, reason: `${path} answered initialize without a protocol version and a server name` });
          return;
        }
        finish({ ok: true, protocolVersion, serverName });
        return;
      }
    });
    stderr.setEncoding("utf8");
    let said = "";
    stderr.on("data", (chunk: string) => {
      said += chunk;
    });
    stdin.on("error", () => undefined);
    child.on("error", (error) => finish({ ok: false, reason: `${node} could not run ${path}: ${error.message}` }));
    child.on("close", (code) => {
      if (settled) return;
      const trimmed = said.trim().replace(/\s+/g, " ");
      const carried = trimmed === "" ? "" : `: ${trimmed}`;
      finish({ ok: false, reason: `${path} exited ${String(code)} before answering initialize${carried}` });
    });

    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "agent-profiles-worker", version: "1" } } })}\n`);
  });
}

/** The `node` the manifest and a registered bot tool name: the one on `PATH` (amendment 27). */
export function nodeLaunchArgument(): string {
  return "node";
}

/**
 * The characters that survive the quoting in `botToolCommand` and still change the file the
 * server is started on, so a path holding any of them is refused.
 */
const SHELL_ACTIVE_CHARACTERS = [
  {
    character: '"',
    name: "double quote",
    effect: "The double quote closes the quoting around its own path, and the rest of the path reaches the server as other arguments",
  },
  {
    character: "$",
    name: "dollar sign",
    effect: "A shell expands what follows a dollar sign inside the quoting pair, and the expansion can name another file",
  },
  {
    character: "`",
    name: "backtick",
    effect: "A shell runs what sits between backticks inside the quoting pair, and the answer can name another file",
  },
  {
    character: "\\",
    name: "backslash",
    effect: "A split that honours escapes reads a backslash as escaping the next character, and a trailing one swallows the closing quote",
  },
] as const;

/** The registered command for one bot's tool: `node <stable copy> --team <team file>`. */
export function botToolCommand(serverPath: string, teamFile: string): string {
  // Quoted because the command is one string to `bot tools add` and either path can carry
  // a space, and the split Orca makes of it is not documented (amendment 45).
  //
  // The quoting carries a space and nothing else that is safe to leave in: a double quote
  // ends the pair around its own path, a dollar sign or a backtick opens an expansion the
  // shell carries out inside the pair, and a backslash escapes the character after it in a
  // split that honours escapes, the closing quote included. Any of the four can start the
  // server on a file the owner never named, and while the split is undocumented there is no
  // escaping to trust in place of the refusal, which names the path so the owner knows what
  // to change.
  //
  // Both paths must be absolute. A relative name reaches the server as written and is
  // resolved against the folder the lead's session runs in, so the lead would run on a file
  // other than the one the owner bound.
  for (const [label, path] of [
    ["server path", serverPath],
    ["team file path", teamFile],
  ] as const) {
    if (!isAbsolute(path)) {
      throw new Error(
        `botToolCommand refuses a ${label} that is not an absolute path: ${path}. A ` +
          `relative path is resolved against the working folder of the session that runs the ` +
          `command, which for a registered bot tool is the lead's own folder, so the lead ` +
          `would run on a file the owner never named. Register the command with the full path ` +
          `to the file.`,
      );
    }

    for (const { character, name, effect } of SHELL_ACTIVE_CHARACTERS) {
      if (!path.includes(character)) continue;
      throw new Error(
        `botToolCommand refuses a ${label} that holds a ${name}: ${path}. ` +
          `${effect}, so the lead would run on a file the owner never named. ` +
          `Orca's split of the registered command is not documented (amendment 45), so a ` +
          `path holding a character the split could act on is refused rather than escaped: ` +
          `use a path with none of them in it.`,
      );
    }
  }
  return `${nodeLaunchArgument()} "${serverPath}" --team "${teamFile}"`;
}

/** The Orca CLI as the owner types it: the bind command is pasted into the owner's own terminal. */
const ORCA_CLI = "orca-ide";

/**
 * `text` inside one POSIX single-quote pair, with any quote inside it leaving the pair and
 * returning as `'\''`. The owner pastes the line `botToolLines` composes into a shell, and three
 * of the values in it are read from elsewhere: the two paths inside the command `bot tools add`
 * registers, and the bot it registers them on. The pair is what keeps a space in a folder, or a
 * space in a bot name, one argument, and it holds every metacharacter down. A single quote is
 * not refused the way the other four shell-active characters are: it cannot start an
 * expansion, and leaving the pair and returning is the one spelling that survives it.
 */
function singleQuoted(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The two lines the owner pastes to put this plugin's tool on a bot: the one that adds it, and
 * the one that takes an existing tool off first.
 *
 * The worker composes both, the quoting included, because the paths, the bot and the server the
 * command starts are all facts about the owner's disk that only the worker reads. A screen that
 * rebuilt either line would be free to name a file the worker never confirmed. `botToolCommand`
 * throws for a path a shell could act on, and that refusal is the answer: no half line, and no
 * escaping invented here to stand in for the refusal. The bot arrives out of the saved file, and
 * the schema confines `lead.bot` to a plain lowercase bot id, and it is quoted rather than trusted: the
 * line is pasted into a shell, and a quoting that leaned on that rule would break the day the
 * rule moved.
 */
export function botToolLines(options: {
  /** The stable copy the command starts. */
  serverPath: string;
  /** The team file the command binds. */
  teamFile: string;
  /** The name the tool is registered under, which is the plugin's own id. */
  toolName: string;
  /** The lead bot's Orca id, as the saved file names it. */
  bot: string;
}): { addCommand: string; removeCommand: string } {
  const { serverPath, teamFile, toolName, bot } = options;
  return {
    addCommand: `${ORCA_CLI} bot tools add ${singleQuoted(botToolCommand(serverPath, teamFile))} --name ${toolName} --bot ${singleQuoted(bot)}`,
    removeCommand: `${ORCA_CLI} bot tools rm ${toolName} --bot ${singleQuoted(bot)}`,
  };
}

/** Where the PATH step would find `node`, or `undefined` when nothing does. */
export function findNode(env: Env = process.env): string | undefined {
  for (const directory of (env["PATH"] ?? "").split(delimiter)) {
    if (directory === "") continue;
    const candidate = join(directory, "node");
    try {
      if (readFileSync(candidate) !== undefined) return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}
