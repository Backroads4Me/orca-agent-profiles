// The preset provider: what the code-backed source can really answer, and the one place the
// five failure states are decided.
//
// Presets ship as code (`dev-docs/decisions.md` D26, blessed amendment 22), so the shipped
// provider reads a document this module builds from typed constants. Three of the five states
// are therefore named limits of that source rather than things it can meet at run time:
// `unreadable` needs a source that can fail to answer, and `malformed` and `incompatible` need
// bytes that arrived in the wrong shape or the wrong version. They are decided by
// `readPresetDocument`, which is a judgement over the data a source gave, so they are exercised
// here on data, and every consumer is exercised against a provider that answers with each of the
// five in `tests/preset-consumers.test.ts`. What the shipped provider is tested against is what
// it can produce: the two ok answers and `absent` for an id it does not hold.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import {
  NO_PRESET_PROVIDER_REASON,
  PRESET_SCHEMA_VERSION,
  codePresetProvider,
  listPresets,
  presetRefusal,
  readPresetDocument,
  selectPreset,
  type Preset,
  type PresetAnswer,
  type PresetGetResult,
  type PresetListResult,
  type PresetProvider,
} from "../src/shared/preset-provider.ts";
import { PRESETS } from "../src/shared/presets.ts";
import { ENTRY_ROWS, presetEntry as entry } from "./preset-entry-table.ts";
import { relativeImports } from "./import-graph.ts";

/** The five states, so a test can say "this answer, and none of the others". */
const ALL_STATES = ["ok", "absent", "unreadable", "malformed", "incompatible", "duplicateId"] as const;


/** A preset document as a source would hand it over, with the two fields the reader needs. */
function documentOf(presets: unknown, schemaVersion: unknown = PRESET_SCHEMA_VERSION): PresetAnswer {
  return { schemaVersion, presets } as PresetAnswer;
}

/** The preset ids a list answer carries. */
function idsOf(list: PresetListResult): string[] {
  assert.equal(list.state, "ok", `a list a test expected to succeed answered ${list.state}`);
  return list.presets.map((preset) => preset.id);
}

// ---------------------------------------------------------------- the shipped provider

test("the code provider lists the presets that ship, in the order they are offered", async () => {
  const list = await codePresetProvider().list();
  assert.deepEqual(list, { state: "ok", presets: [...PRESETS] }, "the list is the shipped presets, nothing added and nothing dropped");
  assert.deepEqual(idsOf(list), ["starter-five", "reference-nine"], "the offer order is the one the panel reads");
});

test("the code provider answers a shipped id with that preset", async () => {
  const provider = codePresetProvider();
  for (const preset of PRESETS) {
    const answer = await provider.get(preset.id);
    assert.deepEqual(answer, { state: "ok", preset }, `get("${preset.id}") answered something other than that preset`);
  }
});

test("an id no shipped preset carries is absent, and is nothing else", async () => {
  const answer = await codePresetProvider().get("no-such-team");
  assert.deepEqual(answer, { state: "absent" }, "the source answered, and what it holds is not there");
  assert.ok(!("presets" in answer) && !("preset" in answer), "an absent answer carries no preset to fall back on");
});

test("a blank id is absent rather than an error or a guess", async () => {
  for (const id of ["", "   "]) {
    const answer = await codePresetProvider().get(id);
    assert.deepEqual(answer, { state: "absent" }, `get(${JSON.stringify(id)}) must not choose a preset`);
  }
});

test("what list() names is what get(id) answers, and nothing else is answerable", async () => {
  const provider = codePresetProvider();
  const listed = idsOf(await provider.list());
  for (const id of listed) {
    const answer = await provider.get(id);
    assert.equal(answer.state, "ok", `list() named "${id}", so get() must answer for it`);
  }
  for (const id of ["starter-five ", "Starter team", "reference", "reference-nine-two"]) {
    const answer = await provider.get(id);
    assert.equal(answer.state, "absent", `get("${id}") answered something the list does not name`);
  }
});

test("the shipped data passes the same classification every other answer passes", () => {
  // The shipped document is read through `readPresetDocument`, so an edit to the preset data that
  // breaks its shape is a reported state rather than a consumer holding a half-read object.
  const answer = readPresetDocument(documentOf(PRESETS));
  assert.equal(answer.state, "ok");
  assert.deepEqual(idsOf(answer), ["starter-five", "reference-nine"]);
});

// ---------------------------------------------------------------- the five states, on data

test("nothing answered is absent", () => {
  for (const answer of [null, undefined]) {
    assert.deepEqual(readPresetDocument(answer), { state: "absent" }, `a source that held nothing answered ${JSON.stringify(answer)}`);
  }
});

test("an answer that is not a preset document is malformed", () => {
  const cases: { label: string; answer: PresetAnswer }[] = [
    { label: "text where a document was expected", answer: "starter teams go here" },
    { label: "a list where an object was expected", answer: [entry("one")] },
    { label: "no presets field at all", answer: documentOf(undefined) },
    { label: "presets that is not a list", answer: documentOf("starter-five") },
    { label: "no schemaVersion", answer: { presets: [entry("one")] } as PresetAnswer },
    { label: "a schemaVersion that is not a whole number", answer: documentOf([entry("one")], 1.5) },
    { label: "a schemaVersion that is text", answer: documentOf([entry("one")], "1") },
    { label: "an entry that is not an object", answer: documentOf(["starter-five"]) },
    { label: "an entry with a blank id", answer: documentOf([entry("  ")]) },
    { label: "an entry with no name", answer: documentOf([{ ...entry("one"), name: undefined }]) },
    { label: "an entry whose team is not an object", answer: documentOf([{ ...entry("one"), team: "not a team" }]) },
  ];
  for (const each of cases) {
    const answer = readPresetDocument(each.answer);
    assert.equal(answer.state, "malformed", `${each.label}: answered ${answer.state}`);
    assert.ok(answer.state === "malformed" && answer.detail !== "", `${each.label}: malformed without saying what is wrong`);
  }
});

test("a malformed entry names the entry it was read at", () => {
  const answer = readPresetDocument(documentOf([entry("one"), entry("two"), { ...entry("three"), team: null }]));
  assert.ok(answer.state === "malformed" && answer.detail.includes("presets[2]"), `the detail does not name the third entry: ${JSON.stringify(answer)}`);
});

test("a version this build cannot read is incompatible, named against the one it reads", () => {
  const answer = readPresetDocument(documentOf([entry("one")], PRESET_SCHEMA_VERSION + 1));
  assert.deepEqual(answer, { state: "incompatible", found: PRESET_SCHEMA_VERSION + 1, supported: PRESET_SCHEMA_VERSION });
});

test("a version below every version this build reads is still named by number", () => {
  // `schemaVersion: 0` and a negative version are shape refusals, so a version that is a whole
  // number and simply not this one is the only way into `incompatible`. The branch that reports an
  // older version is the one `src/shared/schema.ts:263-266` keeps written for the release that
  // introduces a second version.
  const answer = readPresetDocument(documentOf([entry("one")], 0));
  assert.equal(answer.state, "malformed", "a version that is not positive is not a version this build can be told apart");
});

test("two entries that share an id are refused rather than answered with the first", () => {
  const answer = readPresetDocument(documentOf([entry("one"), entry("two"), entry("one")]));
  assert.deepEqual(answer, { state: "duplicateId", id: "one", count: 2 }, "one id has two answers, so it has none");
});

test("the states are decided in one order, so one answer cannot be two states", () => {
  // Each state is reachable only after the ones above it are ruled out: a shape problem outranks a
  // version problem, and a version problem outranks a shared id. Pinned here because a consumer's
  // sentence is chosen by `state`, and an answer that could be read two ways would print the wrong
  // advice.
  const cases: { label: string; answer: PresetAnswer; expect: (typeof ALL_STATES)[number] }[] = [
    { label: "wrong version and a shared id", answer: documentOf([entry("one"), entry("one")], 2), expect: "incompatible" },
    { label: "wrong version and a broken entry", answer: documentOf(["not an entry"], 2), expect: "malformed" },
    { label: "a broken entry and a shared id", answer: documentOf([entry("one"), "not an entry"]), expect: "malformed" },
    { label: "a clean document", answer: documentOf([entry("one")]), expect: "ok" },
  ];
  for (const each of cases) {
    const answer = readPresetDocument(each.answer);
    assert.ok((ALL_STATES as readonly string[]).includes(answer.state), `${each.label}: answered "${answer.state}"`);
    assert.equal(answer.state, each.expect, each.label);
  }
});

test("no failure answer carries a preset, so a consumer has nothing to fall back to", () => {
  const answers = [
    readPresetDocument(null),
    readPresetDocument("text"),
    readPresetDocument(documentOf([entry("one")], 2)),
    readPresetDocument(documentOf([entry("one"), entry("one")])),
  ];
  for (const answer of answers) {
    assert.notEqual(answer.state, "ok", "a test fixture meant to fail answered with a preset");
    assert.ok(!("presets" in answer), `${answer.state} carried a list anyway`);
    assert.ok(!("preset" in answer), `${answer.state} carried a preset anyway`);
  }
});

// ---------------------------------------------------------------- one route to a preset

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Every `.ts` file under `dir`, kept as absolute paths. */
function sourcesUnder(dir: string, into: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourcesUnder(path, into);
    else if (entry.isFile() && path.endsWith(".ts")) into.push(path);
  }
  return into;
}

test("the provider is the only shipped surface that reads the preset data", () => {
  const presetModule = join(repoRoot, "src", "shared", "presets.ts");
  const readers = sourcesUnder(join(repoRoot, "src"))
    .filter((file) => relativeImports(readFileSync(file, "utf8")).some((specifier) => join(dirname(file), specifier) === presetModule))
    .map((file) => relative(repoRoot, file))
    .sort();
  assert.deepEqual(readers, ["src/cli/team-cli.ts", "src/shared/preset-provider.ts"], "a shipped surface started reaching the preset data outside the provider");

  // `copyPreset` is the one thing a surface may take from the data module itself: it turns a preset
  // the provider already handed over into the bytes of a new team file (brief 126-128) and reads no
  // list. Anything else named here is a second way to a preset.
  const cli = readFileSync(join(repoRoot, "src", "cli", "team-cli.ts"), "utf8");
  const named = /\{([^}]*)\} from "\.\.\/shared\/presets\.ts"/.exec(cli)?.[1] ?? "";
  assert.deepEqual(named.split(",").map((each) => each.trim()).filter(Boolean), ["copyPreset"], "the CLI reached past the copy transform into the preset data itself");
});

// ---------------------------------------------------------------- nothing to offer

/** A source over data, reading its document the way the shipped source reads its own. */
function documentProvider(answer: PresetAnswer): PresetProvider {
  return {
    list: async () => readPresetDocument(answer),
    get: async (id: string) => {
      const listed = readPresetDocument(answer);
      if (listed.state !== "ok") return listed;
      const preset = listed.presets.find((each) => each.id === id);
      return preset === undefined ? { state: "absent" } : { state: "ok", preset };
    },
  };
}

test("a document that carries no entries is absent, not a success that lists nothing", () => {
  const answer = readPresetDocument(documentOf([]));
  assert.deepEqual(answer, { state: "absent" }, "an empty document answered as a list, which is the misleading success this refuses");
  assert.ok(!("presets" in answer), "an empty document still carried a list for a surface to print");
});

test("an empty document at a version this build cannot read is still that version's own fact", () => {
  assert.deepEqual(
    readPresetDocument(documentOf([], PRESET_SCHEMA_VERSION + 1)),
    { state: "incompatible", found: PRESET_SCHEMA_VERSION + 1, supported: PRESET_SCHEMA_VERSION },
    "an empty document hid the version a reader needs to be told about",
  );
});

test("listing a source that holds nothing refuses, in the words that say nothing is held", async () => {
  const written: PresetProvider = { list: async () => ({ state: "ok", presets: [] }), get: async () => ({ state: "absent" }) };
  for (const [label, source] of [["a hand-written answer", written], ["a document", documentProvider(documentOf([]))]] as const) {
    const listed = await listPresets(source);
    assert.equal(listed.ok, false, `${label}: a source with nothing to offer was reported as a listing`);
    if (listed.ok) continue;
    assert.equal(listed.state, "absent", `${label}: nothing to offer was reported as ${listed.state}`);
    assert.equal(listed.refusal, presetRefusal({ state: "absent" }), `${label}: the empty listing was explained in other words`);
    assert.ok(!("presets" in listed), `${label}: a refused listing still carried a list`);
  }
});

test("asking a source that holds nothing for one id says so, and names no preset it does not have", async () => {
  const chosen = await selectPreset(documentProvider(documentOf([])), "starter-five");
  assert.equal(chosen.ok, false, "a preset came out of a source that holds none");
  if (chosen.ok) return;
  assert.equal(chosen.state, "absent");
  assert.match(chosen.refusal, /there is no preset "starter-five"/);
  assert.match(chosen.refusal, /holds no presets/, `the empty source was described as something other than empty: ${chosen.refusal}`);
  assert.ok(!chosen.refusal.includes("the plugin ships "), `the refusal offered a ship list built from nothing: ${chosen.refusal}`);
});

// ---------------------------------------------------------------- a run that was handed no source

test("the source a consumer is handed is the one that is asked, and its answer arrives untouched", async () => {
  const preset: Preset = { ...structuredClone(PRESETS[0]!), id: "handed-over", name: "Handed over" };
  const asked: string[] = [];
  const injected: PresetProvider = {
    list: async () => {
      asked.push("list");
      return { state: "ok", presets: [preset] };
    },
    get: async (id: string) => {
      asked.push(`get:${id}`);
      return { state: "ok", preset };
    },
  };
  const listed = await listPresets(injected);
  assert.ok(listed.ok && listed.presets.length === 1 && listed.presets[0]?.id === "handed-over", "the injected source's own list did not arrive");
  const chosen = await selectPreset(injected, "handed-over");
  assert.ok(chosen.ok && chosen.preset.id === "handed-over", "the injected source's own preset did not arrive");
  assert.deepEqual(asked, ["list", "get:handed-over"], "a consumer was answered without asking the source it was given");
});

test("a consumer handed no provider refuses in the provider's own words instead of crashing", async () => {
  const nothing = undefined as unknown as PresetProvider;
  const listed = await listPresets(nothing);
  assert.equal(listed.ok, false, "a run with no source was told it had a listing");
  if (listed.ok) return;
  assert.equal(listed.state, "unreadable", "a source that was never handed over is one that could not be consulted");
  assert.equal(listed.refusal, presetRefusal({ state: "unreadable", reason: NO_PRESET_PROVIDER_REASON }), "the refusal is not the sentence that state earns");
  for (const shipped of ["starter-five", "reference-nine"]) {
    assert.ok(!listed.refusal.includes(shipped), `a run with no source fell back to the shipped preset ${shipped}`);
  }

  const chosen = await selectPreset(nothing, "starter-five");
  assert.equal(chosen.ok, false, "a run with no source handed out a preset");
  if (chosen.ok) return;
  assert.equal(chosen.state, "unreadable");
  assert.ok(chosen.refusal.includes(NO_PRESET_PROVIDER_REASON), `the refusal did not say the source was never injected: ${chosen.refusal}`);
});

test("a source that throws could not be consulted, and one that answers wrongly is malformed", async () => {
  const thrower = { list: () => { throw new Error("the store went away"); }, get: async () => ({ state: "absent" }) };
  const listed = await listPresets(thrower as unknown as PresetProvider);
  assert.equal(listed.ok, false, "a source that threw was reported as a listing");
  if (listed.ok) return;
  assert.equal(listed.state, "unreadable");
  assert.match(listed.refusal, /the store went away/, `the source's own words did not travel: ${listed.refusal}`);

  const junk = { list: async () => ({ state: "not-a-state" }), get: async () => undefined };
  const answered = await listPresets(junk as unknown as PresetProvider);
  assert.equal(answered.ok, false, "an answer with a state nobody defines was reported as a listing");
  if (answered.ok) return;
  assert.equal(answered.state, "malformed", `an answer with a state nobody defines is a wrong shape, not an unreadable source`);
  assert.ok(!("presets" in answered), "a refused listing carried a list");
});

// ---------------------------------------------------------------- an answer of the wrong shape

/** One preset-shaped record, for an answer that has put it where a list belongs. */
function shapedPreset(): Preset {
  return { ...structuredClone(PRESETS[0]!), id: "shaped-wrong", name: "Shaped wrong" };
}

test("a listing whose ok carries one preset instead of a list is malformed, and no consumer reads a length off nothing", async () => {
  const listSaidGet = { list: async () => ({ state: "ok", preset: shapedPreset() }), get: async () => ({ state: "absent" }) };
  const listed = await listPresets(listSaidGet as unknown as PresetProvider);
  assert.equal(listed.ok, false, "an ok that carried no list was reported as a listing");
  if (listed.ok) return;
  assert.equal(listed.state, "malformed", `a wrong-shaped answer was called ${listed.state}, which is not what a wrong shape is`);
  assert.match(listed.refusal, /is not a list/, `the refusal did not say the listing owed a list: ${listed.refusal}`);
  assert.ok(!("presets" in listed), "a refused listing still carried a list");
});

test("an answer for one id that carries a list instead of a preset is malformed, and no preset is handed out", async () => {
  const getSaidList = { list: async () => ({ state: "absent" }), get: async () => ({ state: "ok", presets: [shapedPreset()] }) };
  const chosen = await selectPreset(getSaidList as unknown as PresetProvider, "shaped-wrong");
  assert.equal(chosen.ok, false, "an ok that carried no preset was reported as a preset");
  if (chosen.ok) return;
  assert.equal(chosen.state, "malformed", `a wrong-shaped answer was called ${chosen.state}`);
  assert.match(chosen.refusal, /preset is missing, or is not an object/, `the refusal did not say the answer owed a preset: ${chosen.refusal}`);
  assert.ok(!("preset" in chosen), "a refused answer still carried a preset");
});

test("a failure that withholds the payload its own state owes is malformed, not a sentence built from nothing", async () => {
  const bare: { list: () => Promise<unknown>; get: () => Promise<unknown> } = {
    list: async () => ({ state: "unreadable" }),
    get: async () => ({ state: "absent" }),
  };
  const listed = await listPresets(bare as unknown as PresetProvider);
  assert.equal(listed.ok, false, "a failure with no reason was reported as a listing");
  if (listed.ok) return;
  assert.equal(listed.state, "malformed", "a failure that owes a reason and carries none is a wrong shape");
  assert.match(listed.refusal, /reason/, `the refusal did not say the reason was missing: ${listed.refusal}`);
  assert.ok(!listed.refusal.includes("undefined"), `a sentence was built out of a missing field: ${listed.refusal}`);
});

test("each method answers only for its own payload, so the two ok shapes cannot stand in for each other", async () => {
  const ok: PresetGetResult = { state: "ok", preset: shapedPreset() };
  const asList = await listPresets({ list: async () => ok, get: async () => ({ state: "absent" }) } as unknown as PresetProvider);
  const asGet = await selectPreset({ list: async () => ({ state: "absent" }), get: async () => ({ state: "ok", presets: [] }) } as unknown as PresetProvider, "shaped-wrong");
  assert.equal(asList.ok, false, "a get-shaped ok satisfied the listing");
  assert.equal(asGet.ok, false, "a list-shaped ok satisfied the answer for one id");
  if (asList.ok || asGet.ok) return;
  assert.equal(asList.state, "malformed");
  assert.equal(asGet.state, "malformed");
});

// ------------------------------------------------- one entry schema, three accept points

/** A provider that answers with fixed data, which is how a schema is put to an answer. */
function sourceAnswering(answers: { list?: unknown; get?: unknown }): PresetProvider {
  return { list: async () => answers.list, get: async () => answers.get } as unknown as PresetProvider;
}

test("the document reader refuses every entry the entry schema refuses", () => {
  for (const row of ENTRY_ROWS) {
    const answer = readPresetDocument(documentOf([entry("shipped-shaped"), row.entry]));
    assert.equal(answer.state, "malformed", `${row.label}: the document was answered ${answer.state}`);
    if (answer.state !== "malformed") continue;
    assert.match(answer.detail, row.says, `${row.label}: the detail did not say what was wrong: ${answer.detail}`);
    assert.ok(answer.detail.includes("presets[1]"), `${row.label}: the detail did not say which entry: ${answer.detail}`);
    assert.ok(!answer.detail.includes("undefined"), `${row.label}: the detail printed a missing field: ${answer.detail}`);
  }
});

test("a list() cannot answer ok with an entry the entry schema refuses", async () => {
  for (const row of ENTRY_ROWS) {
    const listed = await listPresets(sourceAnswering({ list: { state: "ok", presets: [entry("shipped-shaped"), row.entry] } }));
    assert.equal(listed.ok, false, `${row.label}: the listing carried it as a preset`);
    if (listed.ok) continue;
    assert.equal(listed.state, "malformed", `${row.label}: answered ${listed.state} rather than malformed`);
    assert.match(listed.refusal, row.says, `${row.label}: the refusal did not say what was wrong: ${listed.refusal}`);
    assert.ok(listed.refusal.includes("presets[1]"), `${row.label}: the refusal did not say which entry: ${listed.refusal}`);
    assert.ok(!listed.refusal.includes("undefined"), `${row.label}: the refusal printed a missing field: ${listed.refusal}`);
    assert.ok(!("presets" in listed), `${row.label}: a refused listing still carried a list`);
  }
});

test("a get() cannot answer ok with an entry the entry schema refuses", async () => {
  for (const row of ENTRY_ROWS) {
    const chosen = await selectPreset(sourceAnswering({ get: { state: "ok", preset: row.entry } }), "one");
    assert.equal(chosen.ok, false, `${row.label}: the answer handed it out as a preset`);
    if (chosen.ok) continue;
    assert.equal(chosen.state, "malformed", `${row.label}: answered ${chosen.state} rather than malformed`);
    assert.match(chosen.refusal, row.says, `${row.label}: the refusal did not say what was wrong: ${chosen.refusal}`);
    assert.ok(!chosen.refusal.includes("undefined"), `${row.label}: the refusal printed a missing field: ${chosen.refusal}`);
    assert.ok(!("preset" in chosen), `${row.label}: a refused answer still carried a preset`);
  }
});
