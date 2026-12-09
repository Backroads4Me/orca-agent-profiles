// The one way any surface of the plugin reaches the teams that ship with it.
//
// Presets are shipped code, not plugin storage: `dev-docs/decisions.md` D26 with blessed
// amendment 22 is the operative rule, and its reason is the one a reader needs, namely that
// a preset held in the plugin's own source is reviewable and versioned with the plugin. The
// owner's brief still describes presets as kept in plugin storage (brief section 5, "Team file
// and import/export", the starter-teams line); that line is the deviation the owner blessed, and
// it is the only reason a detached process can be served at all: the team CLI is a separate Node
// program with no host object (`src/cli/team-cli.ts:7-9`), and the plugin's private store is
// reachable only from the worker, the panel and the editor.
//
// A consumer takes a `PresetProvider` and asks it for what it needs; it never imports the
// preset data. This module is the only file under `src/` that reads `src/shared/presets.ts` as
// data; the one other import of it is the `copyPreset` transform, which turns a preset the provider
// already handed over into a new team file. `tests/preset-provider.test.ts` holds that by walking
// the import graph. The team
// CLI is the detached consumer, and the panel's create-from-preset flow takes the same
// interface, so the two cannot end up reading different lists.
//
// A failed read is handled here too, in one place: `listPresets`, `selectPreset` and
// `presetRefusal` turn a provider's answer into what a surface says and does next. A state
// answered inside one surface instead would be answered differently by the next one.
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
//
// Two further rules live here because they belong to the interface rather than to any surface. A
// document that carries no entries answers `absent`, never an ok with an empty list: a listing that
// names nothing and exits 0, and a structure check that calls zero presets clean, both read as good
// news to a person who was given nothing. And a consumer handed no provider at all is answered with
// `unreadable`, because the types cannot prevent that handover - `Partial<CliDeps>` takes an
// explicit `undefined` and `tsconfig.json` does not enable `exactOptionalPropertyTypes` - so a
// missing injection is a refusal in these words rather than a TypeError inside the source. And an
// answer that is not the result its method promises - a listing whose ok carries one preset where a
// list belongs, or a failure that withholds the reason its own state owes - is `malformed`, because
// something was answered and what came back is not a preset document. Each method is read against its
// own payload, which is the one way a source outside these constants can reach that state.

import { PRESETS, type Preset } from "./presets.ts";

/** The shape of one shipped team, named here so a surface needs only this module to import. */
export type { Preset };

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
 * The methods answer a promise because the one credible second source is the host's own store,
 * whose read answers a promise (`StorageApi.get` of the Orca host's services API). A synchronous
 * interface could not host that read inside a worker without blocking or being rewritten, which is
 * the redesign the five result states exist to avoid. There is no synchronous sibling either: a
 * second, synchronous surface is how a detached consumer and an in-host consumer end up on
 * different providers again.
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
  // A document with no entries has nothing to offer, which is `absent` rather than a success with
  // an empty list: `absent` is the state whose sentence already says the source holds no presets,
  // so the rule needs no vocabulary of its own. The version is read first, so a document at a
  // version this build cannot read stays `incompatible`, which is the fact a person can act on.
  if (presets.length === 0) return { state: "absent" };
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

/** The name of a failure, for a consumer that picks its answer by state. */
export type PresetFailureState = PresetFailure["state"];

/** What a surface is left holding when it asked for the list and none came. */
export type PresetListAnswer =
  | { ok: true; presets: readonly Preset[] }
  | { ok: false; state: PresetFailureState; refusal: string };

/** What a surface is left holding when it asked for one preset by id and none came. */
export type PresetSelectAnswer =
  | { ok: true; preset: Preset }
  | { ok: false; state: PresetFailureState; refusal: string };


/** What is wrong with a failure answer, or nothing when it carries what its own state promises. */
function failureDefect(state: string, answer: Record<string, unknown>): string | undefined {
  switch (state) {
    case "absent":
      return undefined;
    case "unreadable":
      return nonEmptyText(answer["reason"]) ? undefined : "unreadable came without the reason it owes";
    case "malformed":
      return nonEmptyText(answer["detail"]) ? undefined : "malformed came without the detail it owes";
    case "incompatible":
      return typeof answer["found"] === "number" && typeof answer["supported"] === "number"
        ? undefined
        : "incompatible came without the version it found and the one this build reads";
    case "duplicateId":
      return nonEmptyText(answer["id"]) && typeof answer["count"] === "number"
        ? undefined
        : "duplicateId came without the shared id and the number of entries that hold it";
    default:
      return `it claims the state "${state}", which this interface does not define`;
  }
}

/**
 * What is wrong with an answer to `list()`, or nothing when it is a listing. Each method is read
 * against its own payload, because a record-valued `preset` is not a list: accepting either shape
 * for either method lets a consumer read `presets.length` off an answer that never carried one, so
 * a source's contract violation would arrive at a person as a crash instead of a refusal.
 */
function listDefect(answer: unknown): string | undefined {
  if (!isRecord(answer)) return "the listing was not an object";
  const state = answer["state"];
  if (typeof state !== "string") return "the listing carried no state";
  if (state === "ok") return Array.isArray(answer["presets"]) ? undefined : "the listing answered ok without a presets list";
  return failureDefect(state, answer);
}

/** The same question put to an answer to `get(id)`, against the payload that method owes. */
function getDefect(answer: unknown, id: string): string | undefined {
  if (!isRecord(answer)) return `the answer for "${id}" was not an object`;
  const state = answer["state"];
  if (typeof state !== "string") return `the answer for "${id}" carried no state`;
  if (state === "ok") return isRecord(answer["preset"]) ? undefined : `the answer for "${id}" answered ok without a preset`;
  return failureDefect(state, answer);
}

/** What a source's own failure is worth as a reason. */
function reasonOf(error: unknown): string {
  return error instanceof Error && error.message.trim() !== "" ? error.message : String(error);
}

/** Whether a handover is something a consumer can ask for presets at all. */
function answersTheInterface(candidate: unknown): candidate is PresetProvider {
  return isRecord(candidate) && typeof candidate["list"] === "function" && typeof candidate["get"] === "function";
}

/** What a surface says when it was never handed a source to ask. */
export const NO_PRESET_PROVIDER_REASON =
  "no preset provider was injected into this run, so the plugin's preset source was never consulted";

/**
 * The provider a consumer is allowed to hold.
 *
 * A handover that is not a provider - `undefined` from an override that erased the default, a
 * `CliDeps` object built by hand, a cast that outran the types - becomes a source that answers
 * every question with `unreadable`, so the consumer refuses in the vocabulary every other failure
 * is refused in. Nothing here falls back to the shipped list: a run that was never given a source
 * has no reason to be answering with it, and a `TypeError` inside the source is not a refusal.
 */
function usablePresetProvider(candidate: unknown): PresetProvider {
  if (answersTheInterface(candidate)) return candidate;
  const failure: PresetFailure = { state: "unreadable", reason: NO_PRESET_PROVIDER_REASON };
  return { list: async () => failure, get: async () => failure };
}

/** Ask one source for the list: a throw means it could not be consulted, a wrong answer means it is malformed. */
async function askList(source: PresetProvider): Promise<PresetListResult> {
  let answer: unknown;
  try {
    answer = await source.list();
  } catch (error) {
    return { state: "unreadable", reason: `asking the preset source for its list failed: ${reasonOf(error)}` };
  }
  // A source that answered something other than a listing is `malformed`, the state that means
  // "something was answered and it is not a preset document": the read did happen, so the source was
  // consulted, and what came back cannot be read. Refusing here is what keeps the cast below honest.
  const defect = listDefect(answer);
  if (defect !== undefined) return { state: "malformed", detail: `the preset source answered the listing wrongly: ${defect}` };
  // SAFETY: `listDefect` has just read the state this answer claims and, for an ok answer, the
  // presets list that state owes. TypeScript cannot tie a judgement made over `unknown` back to the
  // method that was asked, so which of the two results stands here is stated, not proven.
  return answer as PresetListResult;
}

/** Ask one source for one id, read against the payload that method owes it. */
async function askGet(source: PresetProvider, id: string): Promise<PresetGetResult> {
  let answer: unknown;
  try {
    answer = await source.get(id);
  } catch (error) {
    return { state: "unreadable", reason: `asking the preset source for "${id}" failed: ${reasonOf(error)}` };
  }
  // The mirror of the listing: an ok that carries a list rather than one preset is the source
  // breaking its own contract, and `malformed` is what that fact is called here.
  const defect = getDefect(answer, id);
  if (defect !== undefined) return { state: "malformed", detail: `the preset source answered wrongly: ${defect}` };
  // SAFETY: `getDefect` has just read the state this answer claims and, for an ok answer, the preset
  // that state owes, which is the payload the caller was promised for one id.
  return answer as PresetGetResult;
}

/** A failed read as a consumer is left holding it: the state, and the sentence that state earns. */
function refused(failure: PresetFailure): { ok: false; state: PresetFailureState; refusal: string } {
  return { ok: false, state: failure.state, refusal: presetRefusal(failure) };
}
/**
 * The one sentence a failed preset read earns.
 *
 * This is the whole handling of the five states, and every consumer reaches a person through it:
 * the team CLI prints what it returns and the panel's create-from-preset flow answers with it.
 * A state handled inside a surface instead of here is how one screen can fall back while the
 * other refuses, which is the property both consumers are held to.
 *
 * Each sentence names the fact that separates its state and the step that follows from it, so an
 * unreadable source never reads as an empty one and a version this build cannot read never reads
 * as a broken file. No sentence carries a preset, so a consumer that prints one has printed
 * nothing it could have used.
 */
export function presetRefusal(failure: PresetFailure): string {
  switch (failure.state) {
    case "absent":
      return "the plugin's preset source answered that it holds no presets, so there is nothing to create from";
    case "unreadable":
      return `the plugin's presets could not be read: ${failure.reason}`;
    case "malformed":
      return `the plugin's presets are not in the form this build reads: ${failure.detail}`;
    case "incompatible":
      return `the plugin's presets are written for document version ${failure.found}, and this build reads only version ${failure.supported}; update the plugin, or read the presets with the version that wrote them`;
    case "duplicateId":
      return `two of the plugin's presets share the id "${failure.id}" (${failure.count} entries), so neither one can be chosen`;
  }
}

/**
 * The shipped list, or the one true reason there is none.
 *
 * The `state` travels beside the sentence so a surface can choose a control or a tone without
 * reading its own wording back; the sentence is what a person is shown.
 */
export async function listPresets(provider: PresetProvider): Promise<PresetListAnswer> {
  const source = usablePresetProvider(provider);
  const answer = await askList(source);
  // A source that answers with no entries has nothing to offer, so it is refused as `absent`
  // rather than carried on as a success. This is the rule `readPresetDocument` applies to a
  // document, applied to the answer as well, so a hand-written source cannot be the listing that
  // names nothing and exits 0, or the structure check that calls zero presets clean.
  if (answer.state === "ok" && answer.presets.length === 0) return refused({ state: "absent" });
  if (answer.state === "ok") return { ok: true, presets: answer.presets };
  return refused(answer);
}

/**
 * One preset by id, or the reason that id has no answer.
 *
 * An id nothing holds is answered with the ids that are held, which is what makes `absent`
 * something a person can act on instead of a dead end. Those names come from a `list()` on the
 * same provider, so the refusal and the list a person was just shown cannot disagree. When that
 * read fails as well the refusal says so, rather than naming a preset it does not have.
 */
export async function selectPreset(provider: PresetProvider, id: string): Promise<PresetSelectAnswer> {
  const source = usablePresetProvider(provider);
  const answer = await askGet(source, id);
  if (answer.state === "ok") return { ok: true, preset: answer.preset };
  if (answer.state !== "absent") return refused(answer);
  const listed = await listPresets(source);
  if (!listed.ok) {
    if (listed.state === "absent") {
      // Nothing is held at all, so the second sentence is the same one a failed listing earns.
      return { ok: false, state: "absent", refusal: `there is no preset "${id}", and ${presetRefusal({ state: "absent" })}` };
    }
    return { ok: false, state: "absent", refusal: `there is no preset "${id}", and the preset list could not be consulted either (${listed.refusal})` };
  }
  const ids = listed.presets.map((preset) => preset.id).join(", ");
  return { ok: false, state: "absent", refusal: `there is no preset "${id}"; the plugin ships ${ids}` };
}
