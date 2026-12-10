// The one way any surface of the plugin reaches the teams that ship with it.
//
// Presets are shipped code, not plugin storage (brief section 5), so they are reviewable and
// versioned with the plugin. The team CLI is a separate Node program with no host object
// (`src/cli/team-cli.ts:7-9`); it cannot directly access the plugin's private store.
//
// A consumer takes a `PresetProvider` and asks it for what it needs; it never imports the
// preset data. This module is the only file under `src/` that reads `src/shared/presets.ts` as
// data; the one other import of it is the `copyPreset` transform, which turns a preset the provider
// already handed over into a new team file, and which this module re-exports so a consumer reaches
// the transform without importing the data. `tests/preset-provider.test.ts` holds that by walking
// the import graph. The team CLI and the worker's new-team requests consume this provider, and a
// panel reaches the presets through those two requests: its bundle is held to the plugin's own byte
// budget, so it imports neither this module nor the data.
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
// list belongs, an entry that is not a preset, or a failure that withholds the reason its own state
// owes - is `malformed`, because something was answered and what came back is not a preset document.
// One family of schemas says what a preset, a listing and an answer for one id are, and every route
// into a consumer parses through it, which is the one way a source outside these constants can reach
// that state.

import { z } from "../../node_modules/zod/index.js";
import { PRESETS, type Preset } from "./presets.ts";

/** The shape of one shipped team, named here so a surface needs only this module to import. */
export type { Preset };

/**
 * The one transform a consumer may apply to a preset it was handed: a copy that records the preset
 * it came from, which is the document a new team file is written from (brief 126-128).
 *
 * It is re-exported here so the create path reaches the transform without importing the data
 * module; the list of shipped presets stays behind this module, which is what
 * `tests/preset-provider.test.ts` walks.
 */
export { copyPreset } from "./presets.ts";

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

/**
 * The shape of a preset and of a provider's answer, written once as schemas instead of as
 * if-statements. `readPresetDocument` reads a document through them and `askList` and `askGet` read a
 * provider's answer through them, so a preset has one definition and a source that breaks its contract
 * is refused in the provider's own vocabulary instead of crashing a consumer one field deeper. Zod is
 * already the plugin's validator (`src/shared/schema.ts`), so this adds no dependency and bundles into
 * both browser shapes as it does today.
 */

/** Text a preset can be chosen and named by: there is some, and something in it. */
const namedText = z.string({ error: "is missing, not text, or blank" }).refine((value) => value.trim() !== "", { error: "is missing, not text, or blank" });

/** The version a document declares, named by number rather than by a shrug. */
const versionRule = "is missing, not a number, or not a positive whole number";
const versionSchema = z.number({ error: versionRule }).int({ error: versionRule }).positive({ error: versionRule });

/**
 * A team as its two consumers actually read it: `runListPresets` prints `preset.team.team.description`
 * and `copyPreset` copies `preset.team` whole, so the schema requires the header that description lives
 * in and passes the rest of the bytes through untouched - `passthrough` because dropping unknown keys
 * here would strip a member list off a team someone then writes. Whether those bytes are a *valid
 * team* stays `validateTeam`'s question (`src/shared/schema.ts`), which the CLI's save gate and
 * `tools/check-teams.ts` ask before anything is written, so a listing never turns `malformed` over a
 * choice that reports as merely incomplete.
 */
const teamSchema = z
  .object(
    {
      team: z
        .object({ description: z.string({ error: "is not text" }).optional() }, { error: "is missing, and a preset's team needs a header to be named and described by" })
        .passthrough(),
    },
    { error: "is missing, or is not an object" },
  )
  .passthrough();

/** The one definition of a well-formed preset entry: what it is called, what it is named, its bytes. */
const presetEntrySchema = z.object({ id: namedText, name: namedText, team: teamSchema }, { error: "is missing, or is not an object" }).passthrough();

/** The five failures, each carrying the payload its own state owes, so a half-failure is refused too. */
const presetFailureSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("absent") }),
  z.object({ state: z.literal("unreadable"), reason: namedText }),
  z.object({ state: z.literal("malformed"), detail: namedText }),
  z.object({ state: z.literal("incompatible"), found: z.number({ error: "is not a number" }), supported: z.number({ error: "is not a number" }) }),
  z.object({ state: z.literal("duplicateId"), id: namedText, count: z.number({ error: "is not a number" }) }),
]);

/** What `list()` owes: the entries it offers, or one of the five reasons there are none. */
const presetListResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ok"), presets: z.array(presetEntrySchema, { error: "is missing, or is not a list" }) }),
  ...presetFailureSchema.options,
]);

/** What `get(id)` owes: the one preset it found, or the same five reasons. */
const presetGetResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ok"), preset: presetEntrySchema }),
  ...presetFailureSchema.options,
]);

/** A shipped or stored document: the entries it carries, and the version it declares. */
const presetDocumentSchema = z.object({ presets: z.array(presetEntrySchema, { error: "is missing, or is not a list" }), schemaVersion: versionSchema });

/**
 * One entry the entry schema has just read, handed on as the `Preset` its type declares. This is the
 * one place the module's shallow schema and the deep declared type meet.
 */
function asPreset(entry: z.output<typeof presetEntrySchema>): Preset {
  // SAFETY: the schema has read `id` and `name` as non-blank text, and `team` as an object carrying a
  // header object whose `description` is text when the entry gives one - a preset with no description
  // is legal, and the CLI prints it as having none. The rest of `TeamFile` is what the shipped data
  // declares and what `validateTeam` confirms before a byte is written, so the cast states a fact the
  // save gate enforces rather than one this module assumes.
  return entry as unknown as Preset;
}

/**
 * The entries a source handed over, read back out of an answer a schema has just accepted.
 *
 * The parse is the check, and `presetEntrySchema` passes every key through at each level it
 * reaches, fills no default and runs no transform, so what it rebuilds holds exactly the source's
 * keys in the schema's own field order. Handing the source's own entries on is what keeps
 * `copyPreset`'s copy - the bytes a create puts down - the document the source wrote rather than a
 * re-rendering of it, and it lets through nothing the parse did not already keep or refuse.
 */
function entryAsWritten(value: unknown): Preset {
  return asPreset(value as z.output<typeof presetEntrySchema>);
}

/** The `presets` of an answer `readPresetDocument` has just parsed, as that source wrote them. */
function entriesAsWritten(answer: PresetAnswer): readonly Preset[] {
  const entries = (answer as { presets?: unknown }).presets;
  return Array.isArray(entries) ? entries.map(entryAsWritten) : [];
}

/** The first thing a schema found wrong, said as the field it was read at and what that field owed. */
function issueText(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return "the answer carried nothing this build could read";
  let where = "";
  for (const step of issue.path) {
    const field = String(step);
    where += typeof step === "number" ? `[${field}]` : where === "" ? field : `.${field}`;
  }
  return `${where === "" ? "the answer" : where} ${issue.message}`;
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
  // The document's own shape comes from the schemas, entries included, so a document read from storage
  // or a file is held to exactly what a provider's `list()` is held to. The precedence is the module's:
  // shape, then the version, then one id two entries share, then a document with nothing in it.
  const read = presetDocumentSchema.safeParse(answer);
  if (!read.success) return { state: "malformed", detail: issueText(read.error) };
  const presets = entriesAsWritten(answer);
  if (read.data.schemaVersion !== PRESET_SCHEMA_VERSION) {
    return { state: "incompatible", found: read.data.schemaVersion, supported: PRESET_SCHEMA_VERSION };
  }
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
  // consulted, and what came back cannot be read. The listing and every entry in it come back through
  // the schemas, so nothing below this line is a value the module has not read.
  const read = presetListResultSchema.safeParse(answer);
  if (!read.success) return { state: "malformed", detail: `the preset source answered the listing wrongly: ${issueText(read.error)}` };
  return read.data.state === "ok" ? { state: "ok", presets: read.data.presets.map(asPreset) } : read.data;
}

/** Ask one source for one id, read against the payload that method owes it. */
async function askGet(source: PresetProvider, id: string): Promise<PresetGetResult> {
  let answer: unknown;
  try {
    answer = await source.get(id);
  } catch (error) {
    return { state: "unreadable", reason: `asking the preset source for "${id}" failed: ${reasonOf(error)}` };
  }
  // The mirror of the listing, against the payload this method owes: one preset, validated by the same
  // entry schema the document and the listing use, or one of the five reasons there is none.
  const read = presetGetResultSchema.safeParse(answer);
  if (!read.success) return { state: "malformed", detail: `the preset source answered wrongly: ${issueText(read.error)}` };
  if (read.data.state !== "ok") return read.data;
  return { state: "ok", preset: entryAsWritten((answer as { preset?: unknown }).preset) };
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
