// Test helpers shared by the worker, team-file and MCP-server tests.
//
// Nothing here writes outside a temp tree, and the write spy is how those tests prove what
// the plugin's own writer did: the fs write APIs live in exactly one module under `src/**`,
// so wrapping that module's `WriteFs` sees every byte the loaded plugin can put on disk
// (amendment 50). A test that instead reached for `node:fs` itself would be proving nothing.

import { nodeWriteFs, type WriteFs } from "../src/worker/fs-writer.ts";
import type { ReadFs } from "../src/worker/teams.ts";
import { nodeReadFs } from "../src/shared/team-target.ts";
import type { AgentChoices, BotChoices } from "../src/shared/protocol.ts";

/**
 * The real filesystem, for a test whose fixture tree is already on disk.
 *
 * It is the reader the installed surfaces use, not a hand-written copy of it: a stand-in that
 * answers fewer questions than the surfaces ask lets a path the plugin may not open look like a
 * path that holds nothing, which is a fact a test should never be able to mistake for the other.
 */
export const realReadFs: ReadFs = nodeReadFs;

/** One recorded write, in the order the writer performed them. */
export type WriteRecord = { op: string; path: string; bytes?: number; mode?: number };

/** The real writer, with a log of every operation it was asked to perform. */
export type RecordingWriteFs = WriteFs & {
  records: WriteRecord[];
  /** The operations that put bytes somewhere: what "wrote nothing" is measured against. */
  writes(): WriteRecord[];
};

export function recordingWriteFs(): RecordingWriteFs {
  const records: WriteRecord[] = [];
  return {
    records,
    writes() {
      // A symlink counts: a run that created an entry in someone's skills folder did not
      // "write nothing", whatever the absence of bytes might suggest.
      return records.filter((record) => record.op === "createExclusive" || record.op === "rename" || record.op === "symlink");
    },
    exists: (path) => nodeWriteFs.exists(path),
    read: (path) => nodeWriteFs.read(path),
    readNoFollow: (path) => nodeWriteFs.readNoFollow(path),
    mode: (path) => nodeWriteFs.mode(path),
    // One question, both answers, taken from this adapter's own two answers. A test that replaces
    // `readNoFollow` or `mode` on the object this returns is heard here as well, so "the bytes came back
    // and the bits did not" stays a state an adapter answers rather than one a test has to race a
    // filesystem into, and the pair a read-back is handed is always the pair this adapter means.
    observeFile(path) {
      const bytes = this.readNoFollow(path);
      if (bytes === undefined) return undefined;
      const bits = this.mode(path);
      return bits === undefined ? { bytes } : { bytes, mode: bits };
    },
    mkdir(dir) {
      records.push({ op: "mkdir", path: dir });
      nodeWriteFs.mkdir(dir);
    },
    createExclusive(path, bytes, mode) {
      records.push({ op: "createExclusive", path, bytes: bytes.length });
      nodeWriteFs.createExclusive(path, bytes, mode);
    },
    rename(from, to) {
      records.push({ op: "rename", path: to });
      nodeWriteFs.rename(from, to);
    },
    chmod(path, mode) {
      records.push({ op: "chmod", path, mode });
      nodeWriteFs.chmod(path, mode);
    },
    remove(path) {
      records.push({ op: "remove", path });
      nodeWriteFs.remove(path);
    },
    entry: (path) => nodeWriteFs.entry(path),
    symlink(target, path) {
      records.push({ op: "symlink", path });
      nodeWriteFs.symlink(target, path);
    },
  };
}

/**
 * Where a create fails, in the terms a disk fails in.
 *
 * A create has three moments that can each be the one that breaks, and they leave different
 * things on the disk: a refused open leaves nothing, a write that throws partway leaves bytes
 * that are not the whole file, and a mode step that throws leaves the whole file carrying the
 * private bits it was opened with. A test that collapses these into "the write threw" cannot tell
 * an honest answer from one that says nothing was written over all three.
 *
 * `after` runs between the bytes reaching the file and the create returning, which is the moment
 * another process would use to replace the name.
 */
export type CreateFault =
  | { at: "open"; message: string; code?: string }
  | { at: "write"; keep: "partial" | "all"; message: string; code?: string; after?: (path: string, intended: Uint8Array) => void }
  | { at: "mode"; message: string; code?: string };

/**
 * The real writer, made to fail once, on `target`, at the moment the fault names.
 *
 * `partial` writes a third of the bytes and then throws, which is what a full disk looks like
 * from inside a create; the bytes stay where they were put, because that is what the filesystem
 * does with them. Everything else about the writer is the real one, so the test measures the
 * create's own reporting and cleanup rather than a mock's idea of them.
 */
export function faultedCreateFs(target: string, fault: CreateFault): RecordingWriteFs {
  const inner = recordingWriteFs();
  const boom = (message: string, code?: string): Error => Object.assign(new Error(message), { code: code ?? "EIO" });
  let armed = true;
  return {
    ...inner,
    createExclusive(path, bytes, mode) {
      if (armed && path === target && fault.at === "open") {
        armed = false;
        inner.records.push({ op: "createExclusive", path, bytes: 0 });
        throw boom(fault.message, fault.code);
      }
      if (armed && path === target && fault.at === "write") {
        armed = false;
        const kept = fault.keep === "partial" ? bytes.slice(0, Math.max(1, Math.floor(bytes.length / 3))) : bytes;
        inner.records.push({ op: "createExclusive", path, bytes: kept.length });
        // 0o600, the bits the file was opened with: a create that dies before its mode step never
        // reached that step, so the file keeps the private bits. `after` then runs at the moment a
        // rival process would, with bytes on the disk and the create not yet returned.
        nodeWriteFs.createExclusive(path, kept, 0o600);
        fault.after?.(path, bytes);
        throw boom(fault.message, fault.code);
      }
      if (armed && path === target && fault.at === "mode") {
        armed = false;
        inner.records.push({ op: "createExclusive", path, bytes: bytes.length });
        // The whole file is on the disk and the mode step is what fails, which is the only shape
        // a create can leave a complete file in without the bits a create gives it.
        nodeWriteFs.createExclusive(path, bytes, 0o600);
        throw boom(fault.message, fault.code);
      }
      return inner.createExclusive(path, bytes, mode);
    },
  };
}

/** A writer that records what was asked and touches no disk at all. */
export function silentWriteFs(): RecordingWriteFs {
  const records: WriteRecord[] = [];
  const links = new Map<string, string>();
  return {
    records,
    writes() {
      return records.filter((record) => record.op === "createExclusive" || record.op === "rename" || record.op === "symlink");
    },
    exists: (path) => records.some((record) => record.op === "rename" && record.path === path),
    read: () => undefined,
    readNoFollow: () => undefined,
    mode: () => undefined,
    // The pair question, answered the way every other question is here: with nothing.
    observeFile: () => undefined,
    mkdir: (dir) => void records.push({ op: "mkdir", path: dir }),
    createExclusive: (path, bytes) => void records.push({ op: "createExclusive", path, bytes: bytes.length }),
    rename: (from, to) => void records.push({ op: "rename", path: to }),
    chmod: (path, mode) => void records.push({ op: "chmod", path, mode }),
    remove: (path) => void records.push({ op: "remove", path }),
    entry(path) {
      const target = links.get(path);
      if (target !== undefined) return { kind: "symlink", target };
      return records.some((record) => record.op === "rename" && record.path === path)
        ? { kind: "file" }
        : { kind: "absent" };
    },
    symlink(target, path) {
      // The real writer refuses an existing entry, and the fake refuses the same way so a test
      // cannot pass by installing over something it did not create.
      if (links.has(path) || records.some((record) => record.op === "rename" && record.path === path)) {
        throw new Error(`silentWriteFs: ${path} already exists`);
      }
      records.push({ op: "symlink", path });
      links.set(path, target);
    },
  };
}

/** A team the validator accepts, written out so each test can see the fields it depends on. */
export function validTeam(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    team: { name: "Test team" },
    lead: { name: "Lead", bot: "lead-bot", agent: "" },
    members: [
      {
        name: "Engineer",
        whenToUse: "Writes the change, runs the tests and pushes the branch.",
        notFor: "Reviewing a change its own author has just pushed.",
        agent: "pi",
        model: "local-model",
        effort: "medium",
        instructions: "Run the tests before pushing the branch.",
        writes: true,
        folders: ["src/"],
        fallback: { agent: "claude", model: "hosted-model", effort: "low", when: "when the local model is busy" },
      },
      {
        name: "Reviewer",
        whenToUse: "Reads the whole diff line by line and reports what it finds.",
        notFor: "Writing the change it is reading.",
        agent: "antigravity",
        model: "hosted-model",
        effort: "high",
        writes: false,
        instructions: "Quote the line every finding points at.",
      },
    ],
    ...overrides,
  };
}

/** The team as a string, which is what a team file on disk holds. */
export function validTeamText(overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify(validTeam(overrides), null, 2)}\n`;
}

/** A team file carrying a key the shape rules do not know, which is what a refusal is read from. */
export function refusedTeamText(): string {
  const document = validTeam();
  const members = document["members"] as Record<string, unknown>[];
  const first = members[0];
  if (first === undefined) throw new Error("the fixture team holds no member to carry the unknown key");
  first["futureField"] = true;
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * The `agentChoices` answer of a host with `pi`, `antigravity` and `claude` installed, in
 * the shape the agent-facts gather gives it. `pi` and `antigravity` list the very model
 * values the fixtures put in their fields, and `claude` lists nothing, so its picker stands
 * on the written-down list. Efforts are the levels every one of them takes.
 */
export function installedAgentChoices(): AgentChoices {
  const efforts = ["low", "medium", "high", "xhigh", "max"];
  return {
    state: "ready",
    agents: [
      { agent: "pi", models: ["local-model", "local-model-two"], efforts },
      { agent: "antigravity", models: ["hosted-model"], efforts },
      { agent: "claude", models: "unlistable", efforts },
    ],
  };
}

/**
 * The `botChoices` answer of an Orca with two bots, in the shape the worker's reading of
 * `orca-ide bot list --json` gives it. The first carries the id every fixture team's lead names,
 * so a healthy screen can show that lead by name; the second is there because a picker of one
 * choice says nothing about choosing.
 */
export function ownerBots(): BotChoices {
  return {
    state: "ready",
    bots: [
      { id: "lead-bot", name: "Lead bot" },
      { id: "9f2c4d81-7ab6-4c03-9d15-2e6b0a4f7c13", name: "Second bot" },
    ],
  };
}

/**
 * How the file holds the optional keys of the entry a frame test is drawing.
 *
 * `present` carries every key the entry may carry; `default` leaves out the ones the schema
 * settles, so the frame has to print the plugin's own default for them.
 */
export type ViewerRendering = "present" | "default";

/**
 * The team file the editor frame's tests mount: the team block, the lead under it, and one
 * member under the lead.
 *
 * A plain object rather than a `TeamFile`: the viewer prints the bytes the file holds, and a
 * fixture typed as `TeamFile` could not leave a required key out without a cast. The values
 * are the fixture's own words, so a test can name the text it expects the page to draw.
 */
export function viewerFixture(rendering: ViewerRendering): Record<string, unknown> {
  const profile: Record<string, unknown> = {
    name: "Reviewer",
    whenToUse: "Reads the whole diff line by line and reports what it finds.",
    notFor: "Writing the change it is reading.",
    agent: "pi",
    model: "provider/model",
    effort: "high",
    instructions: "Read every line before saying anything about it.",
    writes: true,
    folders: ["docs/", "src/"],
    selection: "named-only",
    fallback: { agent: "codex", model: "provider/alt", effort: "low", when: "When the first agent is not offered" },
    enabled: true,
    icon: "magnifier",
    color: "#123456",
  };
  const lead: Record<string, unknown> = {
    name: "Lead",
    bot: "lead-bot",
    agent: "pi",
    instructions: "Plans the work, chooses the members and reports to the owner.",
    dispatchSkill: true,
    defaults: { projectMode: "local-merge" },
    icon: "compass",
    color: "#abcdef",
  };
  if (rendering === "default") {
    delete profile.selection;
    delete profile.enabled;
    delete lead.dispatchSkill;
    delete lead.defaults;
  }
  return {
    schemaVersion: 1,
    team: { name: "Viewer team", description: "The team the frame's tests are drawn from." },
    lead,
    members: [profile],
  };
}

/** The document bytes the editor frame's tests hand the viewer. */
export function viewerText(rendering: ViewerRendering): string {
  return `${JSON.stringify(viewerFixture(rendering), null, 2)}\n`;
}
