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
  PRESET_SCHEMA_VERSION,
  codePresetProvider,
  readPresetDocument,
  type PresetAnswer,
  type PresetListResult,
} from "../src/shared/preset-provider.ts";
import { PRESETS } from "../src/shared/presets.ts";
import { validTeam } from "./team-fixtures.ts";
import { relativeImports } from "./import-graph.ts";

/** The five states, so a test can say "this answer, and none of the others". */
const ALL_STATES = ["ok", "absent", "unreadable", "malformed", "incompatible", "duplicateId"] as const;

/** One shipped-shaped entry as data: a preset is an id, a name, and a team's bytes. */
function entry(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: `${id} label`, team: structuredClone(validTeam()), ...overrides };
}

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
