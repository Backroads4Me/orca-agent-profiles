// The one way any surface of the plugin reaches the teams that ship with it.
//
// Presets are shipped code, not plugin storage: `dev-docs/decisions.md` D26 with blessed
// amendment 22 is the operative rule, and its reason is the one a reader needs, namely that
// a preset held in the plugin's own source is reviewable and versioned with the plugin. The
// owner's brief still describes presets as kept in plugin storage at
// `/home/ted/src/ops/orca/notes/agent-profiles-plugin-brief.md:143-145`; that line is the
// deviation the owner blessed, and it is the only reason a detached process can be served at
// all: the team CLI is a separate Node program with no host object (`src/cli/team-cli.ts:7-9`),
// and plugin storage is reachable only from the worker, the panel and the editor
// (`.orca/types/orca-host/index.d.ts`, the `surfaces` of each `storage.*` method).
//
// A consumer takes a `PresetProvider` and asks it for what it needs; it never imports the
// preset data. `src/shared/presets.ts` is imported by this module and by no other file under
// `src/`, which `tests/preset-provider.test.ts` holds by walking the import graph. The team
// CLI is the detached consumer, and the panel's create-from-preset flow takes the same
// interface, so the two cannot end up reading different lists.
//
// Every read answers with a result. Nothing here throws, and nothing here supplies a default:
// a provider that caught an error and returned the shipped list would put the code constants
// back where the ruling says they belong only as the source, not as a silent answer. The five
// failures are mutually exclusive by construction, because each one is produced only after the
// ones above it have been ruled out:
//
// 1. `absent` - the source answered, and what it holds is not there. Only a source that says so
//    reaches it, so it is never a failed read and never a judgement about content.
// 2. `unreadable` - the source could not be consulted at all, and its own words travel in
//    `reason`. It is produced only by a source reporting a failure, so nothing in the data can
//    produce it and it says nothing about what the data would have said.
// 3. `malformed` - something was answered and it is not a preset document. It requires an
//    answer, so it excludes `absent`, and it is a shape judgement, so it excludes `incompatible`.
// 4. `incompatible` - the document is a preset document and this build cannot read its version.
//    It is reachable only after the shape check passed, and it names the version it found against
//    the one this build reads.
// 5. `duplicateId` - the document parses, its version is readable, and two entries share one id,
//    so that id has no single answer. It is a property of the set rather than of one entry.
//
// What the shipped source can reach at run time is `absent` (for an id no shipped preset carries)
// and the ok answers. `unreadable`, `malformed` and `incompatible` are named limits of a static
// code source: the document is built by this file from typed constants, so no host call can fail
// and no bytes can arrive in the wrong shape or the wrong version. `readPresetDocument` still
// decides them, `tests/preset-provider.test.ts` exercises it on data, and both consumers are
// tested against a provider that answers with each of the five, which is where a surface's
// handling of a state is actually observable. `duplicateId` is reachable in the same two ways:
// the shipped list cannot hold one, and the refusal is written so a source with real entries can
// be added without changing this interface.

import { PRESETS, type Preset } from "./presets.ts";

/** The preset document version this build reads. A future source's document names its own. */
export const PRESET_SCHEMA_VERSION = 1;

/** Why a preset read came back without a preset. Each state answers a different question. */
export type PresetFailure =
  /** The source answered, and this key, or this id, simply is not there. */
  | { state: "absent" }
  /** The source could not be consulted; `reason` carries its own words and nothing is known about content. */
  | { state: "unreadable"; reason: string }
  /** Something was answered, and it is not a preset document. */
  | { state: "malformed"; detail: string }
  /** It is a preset document, and this build cannot read the version it declares. */
  | { state: "incompatible"; found: number; supported: number }
  /** Two entries share one id, so that id has no single answer. */
  | { state: "duplicateId"; id: string; count: number };

/** What `list()` answers: the shipped presets, or the one true reason there are none to list. */
export type PresetListResult = { state: "ok"; presets: readonly Preset[] } | PresetFailure;

/** What `get(id)` answers: one preset, or the one true reason there is no answer for that id. */
export type PresetGetResult = { state: "ok"; preset: Preset } | PresetFailure;

/**
 * The injected preset source. A consumer holds one of these and no other route to a preset.
 *
 * The methods answer a promise because the surfaces that read a preset are host surfaces, and
 * the host's own store is asynchronous (`.orca/types/orca-services/index.d.ts`, `StorageApi`).
 * There is no synchronous sibling: a second, synchronous surface is how a detached consumer and
 * an in-host consumer end up on different providers again.
 */
export type PresetProvider = {
  list(): Promise<PresetListResult>;
  get(id: string): Promise<PresetGetResult>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyText(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

/** What is wrong with one entry, or nothing when it is a preset. */
function entryDefect(at: number, entry: unknown): string | undefined {
  if (!isRecord(entry)) return `presets[${at}] is not an object`;
  if (!nonEmptyText(entry["id"])) return `presets[${at}].id is missing, not text, or blank`;
  if (!nonEmptyText(entry["name"])) return `presets[${at}].name is missing, not text, or blank`;
  if (!isRecord(entry["team"])) return `presets[${at}].team is not an object`;
  return undefined;
}

/** The id two or more entries share, or nothing when every id stands alone. */
function sharedId(entries: readonly Preset[]): { id: string; count: number } | undefined {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  for (const [id, count] of counts) if (count > 1) return { id, count };
  return undefined;
}

/** A preset document this build can read: one version, and the presets it carries. */
export type PresetDocument = { schemaVersion: number; presets: readonly Preset[] };

/**
 * What a source holds for the document, before this module has read it.
 *
 * The shipped source hands over a `PresetDocument`. A source that reads stored JSON hands over
 * whatever came back, and a source whose lookup found nothing hands over `null` or `undefined`.
 * The answer arrives as data rather than as a type this module vouches for, because `absent` and
 * `malformed` are judgements about an answer: a source that could not be asked is `unreadable`,
 * which is the source's own report and not something a caller can hand in here.
 */
export type PresetAnswer =
  | PresetDocument
  | { [key: string]: unknown }
  | readonly unknown[]
  | string
  | number
  | boolean
  | null
  | undefined;

/**
 * What a source answered, judged as a preset document.
 *
 * This is the whole classification, and it is a judgement over the data a source gave rather
 * than over the shipped constants, so the five states are decided in one place and can be
 * exercised on data. `list()` answers with exactly this, and `get(id)` answers with this plus a
 * lookup, so both share every failure path and cannot disagree about what is wrong.
 *
 * A team's own bytes are not judged here: whether a preset's team is a valid team is the strict
 * team schema's question (`src/shared/schema.ts`), which the CLI's save gate and
 * `tools/check-teams.ts` both ask of it. A preset document whose shape this function cannot read
 * is a different fact from a team whose fields it would refuse.
 */
export function readPresetDocument(answer: PresetAnswer): PresetListResult {
  if (answer === null || answer === undefined) return { state: "absent" };
  if (!isRecord(answer)) return { state: "malformed", detail: "the preset document is not an object" };

  const answered = answer["presets"];
  if (!Array.isArray(answered)) return { state: "malformed", detail: "presets is missing or is not a list" };
  const version = answer["schemaVersion"];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { state: "malformed", detail: "schemaVersion is missing, not a number, or not a positive whole number" };
  }

  const entries: readonly unknown[] = answered;
  const presets: Preset[] = [];
  for (let at = 0; at < entries.length; at += 1) {
    const entry = entries[at];
    const defect = entryDefect(at, entry);
    if (defect !== undefined) return { state: "malformed", detail: defect };
    // SAFETY: `entryDefect` has just read this same entry's `id` and `name` as non-blank text and
    // its `team` as an object, which are the three fields a `Preset` holds. TypeScript cannot tie
    // a judgement made over `unknown` back to the value it was made about, so the fact that every
    // field is present and of the right type is stated here rather than proven.
    presets.push(entry as Preset);
  }

  if (version !== PRESET_SCHEMA_VERSION) return { state: "incompatible", found: version, supported: PRESET_SCHEMA_VERSION };
  const shared = sharedId(presets);
  if (shared !== undefined) return { state: "duplicateId", id: shared.id, count: shared.count };
  return { state: "ok", presets };
}

/** The one entry a list answers for `id`, or the reason it has no answer. */
function pickPreset(list: PresetListResult, id: string): PresetGetResult {
  if (list.state !== "ok") return list;
  const preset = list.presets.find((each) => each.id === id);
  // A shared id never reaches here: `readPresetDocument` refused the document that holds one,
  // which is what keeps `duplicateId` a property of the set rather than an answer `get` can give
  // for one id and not for another.
  return preset === undefined ? { state: "absent" } : { state: "ok", preset };
}

/** What the shipped code answers with: one versioned document over the preset constants. */
function shippedDocument(): PresetDocument {
  return { schemaVersion: PRESET_SCHEMA_VERSION, presets: PRESETS };
}

/**
 * The provider over the shipped code, and the only provider the plugin builds.
 *
 * The entries it hands out are the shipped constants, read as they are: `list()` is for naming
 * and describing, and the copy a consumer writes to a file is `copyPreset`'s, which is the one
 * place a preset becomes a team's own bytes and records where it came from (brief 126-128).
 */
export function codePresetProvider(): PresetProvider {
  return {
    list: async () => readPresetDocument(shippedDocument()),
    get: async (id: string) => pickPreset(readPresetDocument(shippedDocument()), id),
  };
}
