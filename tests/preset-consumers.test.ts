// Both consumers of the preset provider, against every result the interface can carry.
//
// Presets reach a surface through `src/shared/preset-provider.ts` and nowhere else, so this is the
// file where "missing, unreadable, malformed, incompatible and duplicate-id data have distinct
// actionable results, and nothing falls back to the shipped constants" is actually shown. The
// shipped provider cannot produce `unreadable`, `malformed` or `incompatible` at run time (its
// document is built from typed constants), and `duplicateId` only if the shipped data held one, so
// the states are supplied by a fake provider here while the handling under test is the module both
// consumers call: `listPresets`, `selectPreset` and `presetRefusal`.
//
// The team CLI is the detached consumer, run the way `tools/check-teams.ts` is run, with the outside
// world injected and nothing but a temp tree written. The second consumer is the panel-shaped one
// below: it lives here because slice 1 requires the provider to be injectable into a surface inside
// the plugin host, while the panel's own create-from-preset control belongs to slice 2. It takes a
// `PresetProvider` and nothing else, so the only presets it can name are the ones it was given.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { tempTree } from "../dev/fixtures.ts";
import { main, productionDeps, EXIT_OK, EXIT_REFUSED, MESSAGE_PREFIX, type CliDeps } from "../src/cli/team-cli.ts";
import {
  NO_PRESET_PROVIDER_REASON,
  PRESET_SCHEMA_VERSION,
  listPresets,
  presetRefusal,
  readPresetDocument,
  selectPreset,
  type Preset,
  type PresetFailure,
  type PresetGetResult,
  type PresetListResult,
  type PresetProvider,
} from "../src/shared/preset-provider.ts";
import { checkAll } from "../tools/check-teams.ts";
import { STARTER_TEAM, copyPreset } from "../src/shared/presets.ts";
import type { TeamFile } from "../src/shared/schema.ts";
import { realReadFs, recordingWriteFs } from "./team-fixtures.ts";
import { ENTRY_ROWS, HEADERLESS_ENTRY } from "./preset-entry-table.ts";

/** The ids the shipped code holds. A refusal may never name one the provider did not give. */
const SHIPPED_IDS = ["starter-five", "reference-nine"];

/** A preset no shipped list carries, so anything printed from it came from the fake. */
const FOREIGN_ID = "provider-fixture-team";

function foreignPreset(): Preset {
  const team = structuredClone(STARTER_TEAM.team);
  return { id: FOREIGN_ID, name: "Provider fixture", team: { ...team, team: { name: "Provider fixture" } } };
}

/** The five failures, each with the fact only its own state carries. */
const FAILURES: { state: string; failure: PresetFailure; fact: string }[] = [
  { state: "absent", failure: { state: "absent" }, fact: "holds no presets" },
  { state: "unreadable", failure: { state: "unreadable", reason: "the store refused to answer" }, fact: "the store refused to answer" },
  { state: "malformed", failure: { state: "malformed", detail: "presets[1].name is missing, not text, or blank" }, fact: "presets[1].name" },
  { state: "incompatible", failure: { state: "incompatible", found: 2, supported: PRESET_SCHEMA_VERSION }, fact: "version 2" },
  { state: "duplicateId", failure: { state: "duplicateId", id: "twin", count: 2 }, fact: '"twin"' },
];

/** A provider that answers one fixed way and records what a consumer actually asked it. */
type FakeProvider = PresetProvider & { listCalls(): number; getCalls(): string[] };

function fakeProvider(options: {
  list?: () => PresetListResult;
  get?: (id: string) => PresetGetResult;
}): FakeProvider {
  let listCalls = 0;
  const getCalls: string[] = [];
  return {
    listCalls: () => listCalls,
    getCalls: () => getCalls,
    list: async () => {
      listCalls += 1;
      return options.list?.() ?? { state: "ok", presets: [foreignPreset()] };
    },
    get: async (id: string) => options.get?.(id) ?? { state: "absent" },
  };
}

/** The CLI run with one injected provider and nothing else from the outside world. */
/** One run of the team CLI with the outside world injected and nothing else. */
type CliHarness = {
  run(argv: string[]): Promise<{ code: number; out: string; err: string }>;
  /** The temp tree the run is aimed at, so a test can name the file it expects. */
  dir: string;
  writes(): { path: string }[];
  bytes(path: string): string;
  remove(): void;
};

type WriteRecorder = ReturnType<typeof recordingWriteFs>;

/** The outside world every harness here replaces: no host, no git, no clock, no writes outside the tree. */
function outsideTheWorld(cwd: string, fs: WriteRecorder, out: string[], err: string[]): Omit<CliDeps, "presets"> {
  return {
    env: {},
    cwd,
    selfDir: join(cwd, "stable"),
    readFs: realReadFs,
    writeFs: fs,
    out: (line) => void out.push(line),
    err: (line) => void err.push(line),
    identity: () => ({ home: "/host/home", hostName: "sandbox-host", userName: "tester-one", unavailable: [] }),
    hostFacts: () => ({ reason: "this test asked no host" }),
    diff: () => ({ kind: "unavailable", reason: "this test supplies no git" }),
    now: () => new Date("2026-12-09T05:00:00.000Z"),
  };
}

/** The harness both builders hand back: one argv at a time, with the writes and the output recorded. */
function harnessOver(deps: CliDeps, tree: ReturnType<typeof tempTree>, fs: WriteRecorder, out: string[], err: string[]): CliHarness {
  return {
    dir: tree.dir,
    run: async (argv: string[]) => ({ code: await main(argv, deps), out: out.join("\n"), err: err.join("\n") }),
    writes: () => fs.writes(),
    bytes: (path: string) => {
      const read = fs.read(path);
      assert.ok(read !== undefined, `nothing stands at ${path}`);
      return new TextDecoder().decode(read);
    },
    remove: () => tree.remove(),
  };
}

/** The CLI run with one injected provider and nothing else from the outside world. */
function cliWith(presets: PresetProvider): CliHarness {
  const tree = tempTree("agent-profiles-preset-consumers-");
  const out: string[] = [];
  const err: string[] = [];
  const fs = recordingWriteFs();
  return harnessOver({ ...outsideTheWorld(tree.dir, fs, out, err), presets }, tree, fs, out, err);
}

/**
 * The CLI run on the production dependency factory, which is the route an override takes to the
 * deps the installed CLI runs with, and the one a caller can hand `presets: undefined` down.
 */
function cliFromFactory(overrides: Partial<CliDeps>): CliHarness {
  const tree = tempTree("agent-profiles-preset-consumers-");
  const out: string[] = [];
  const err: string[] = [];
  const fs = recordingWriteFs();
  return harnessOver(productionDeps({ ...outsideTheWorld(tree.dir, fs, out, err), ...overrides }), tree, fs, out, err);
}

/** What the in-host consumer says when a read fails; the prefix is its own voice, not its handling. */
function panelLines(): { out: string[]; err: string[] } {
  return { out: [], err: [] };
}

/**
 * A consumer inside the plugin host: the shape a panel's create-from-preset flow takes. It is
 * constructed from a provider and two sinks and holds nothing else, so every preset it can name
 * arrived through the injected interface.
 */
function panelConsumer(deps: { presets: PresetProvider; out: string[]; err: string[] }): {
  offerPresets(): Promise<boolean>;
  createFrom(id: string): Promise<{ ok: boolean; reason?: string; team?: TeamFile }>;
} {
  return {
    async offerPresets() {
      const listed = await listPresets(deps.presets);
      if (!listed.ok) {
        deps.err.push(`presets: ${listed.refusal}`);
        return false;
      }
      for (const preset of listed.presets) deps.out.push(`offer ${preset.id}`);
      return true;
    },
    async createFrom(id) {
      const chosen = await selectPreset(deps.presets, id);
      if (!chosen.ok) {
        deps.err.push(`presets: ${chosen.refusal}`);
        return { ok: false, reason: chosen.refusal };
      }
      return { ok: true, team: copyPreset(chosen.preset) };
    },
  };
}

/** A refusal with the surface's own voice taken back off it, so two surfaces can be compared. */
function saidAs(line: string): string {
  return line.replace(`${MESSAGE_PREFIX} `, "").replace(/^presets: /, "").replace(/\. Nothing was written$/, "");
}

/**
 * What a surface should say when one preset was asked for and the provider could not answer.
 * `absent` is the one state with a second sentence to tell: the ids the provider does hold, read
 * from that same provider. The others answer with their own.
 */
function getRefusal(each: { state: string; failure: PresetFailure }, id: string): string {
  return each.state === "absent" ? `there is no preset "${id}"; the plugin ships ${FOREIGN_ID}` : presetRefusal(each.failure);
}

// ---------------------------------------------------------------- the handling both consumers share

test("each failure state earns its own sentence, and says the fact only it can say", () => {
  const sentences = FAILURES.map((each) => presetRefusal(each.failure));
  assert.equal(new Set(sentences).size, FAILURES.length, "two states answered with one sentence, so one of them is not actionable");
  for (const [index, each] of FAILURES.entries()) {
    assert.ok(sentences[index]?.includes(each.fact), `${each.state}: its own fact is missing from "${sentences[index]}"`);
  }
});

test("listPresets carries a failure through with its state and never a preset", async () => {
  for (const each of FAILURES) {
    const answer = await listPresets(fakeProvider({ list: () => each.failure }));
    assert.equal(answer.ok, false, `${each.state}: the list came back as a success`);
    if (answer.ok) continue;
    assert.equal(answer.state, each.state, `${each.state}: a consumer was told it was ${answer.state}`);
    assert.equal(answer.refusal, presetRefusal(each.failure), `${each.state}: the sentence is not the one that state earns`);
    assert.ok(!("presets" in answer), `${each.state}: a refusal still carried a list, which is a fallback by another name`);
  }
});

test("selectPreset passes the four read failures through, and asks the list nothing", async () => {
  for (const each of FAILURES.filter((failure) => failure.state !== "absent")) {
    const provider = fakeProvider({ get: () => each.failure });
    const answer = await selectPreset(provider, FOREIGN_ID);
    assert.equal(answer.ok, false, `${each.state}: an unreadable source answered with a preset`);
    if (answer.ok) continue;
    assert.equal(answer.state, each.state, `${each.state}: reported as ${answer.state}`);
    assert.equal(answer.refusal, presetRefusal(each.failure), `${each.state}: the sentence is not the one that state earns`);
    assert.equal(provider.listCalls(), 0, `${each.state}: a consumer went looking for ids it could not have been given`);
  }
});

test("an id the provider does not hold is answered with the ids it does, from the same provider", async () => {
  const other: Preset = { ...foreignPreset(), id: "second-fixture", name: "Second fixture" };
  const provider = fakeProvider({ get: () => ({ state: "absent" }), list: () => ({ state: "ok", presets: [foreignPreset(), other] }) });
  const answer = await selectPreset(provider, "no-such-team");
  assert.equal(answer.ok, false);
  if (answer.ok) return;
  assert.equal(answer.state, "absent");
  assert.match(answer.refusal, /there is no preset "no-such-team"; the plugin ships /);
  assert.ok(answer.refusal.includes(FOREIGN_ID) && answer.refusal.includes("second-fixture"), `the refusal named the list someone was just shown: ${answer.refusal}`);
  for (const shipped of SHIPPED_IDS) {
    assert.ok(!answer.refusal.includes(shipped), `the refusal named the shipped preset ${shipped}, which this provider never offered`);
  }
});

test("an absent id whose list also failed says both, rather than naming a preset it does not have", async () => {
  const provider = fakeProvider({ get: () => ({ state: "absent" }), list: () => ({ state: "unreadable", reason: "the store refused to answer" }) });
  const answer = await selectPreset(provider, "no-such-team");
  assert.equal(answer.ok, false);
  if (answer.ok) return;
  assert.equal(answer.state, "absent", "the id is still the fact a person asked about");
  assert.match(answer.refusal, /there is no preset "no-such-team"/);
  assert.match(answer.refusal, /the store refused to answer/, "and the second failure is told, not swallowed");
  for (const shipped of SHIPPED_IDS) {
    assert.ok(!answer.refusal.includes(shipped), `the refusal named the shipped preset ${shipped} to fill the gap`);
  }
});

// ---------------------------------------------------------------- the detached consumer: the team CLI

test("create --list prints the provider's list and writes nothing", async () => {
  const each = cliWith(fakeProvider({ list: () => ({ state: "ok", presets: [foreignPreset()] }) }));
  const run = await each.run(["create", "--list"]);
  assert.equal(run.code, EXIT_OK, run.err);
  assert.match(run.out, new RegExp(`\\b${FOREIGN_ID}\\b`), "the provider's own preset was not named");
  for (const shipped of SHIPPED_IDS) {
    assert.ok(!run.out.includes(shipped) && !run.err.includes(shipped), `listing fell back to the shipped preset ${shipped}`);
  }
  assert.deepEqual(each.writes(), [], "listing wrote somewhere");
  each.remove();
});

test("create --list refuses each failure state in its own words, on stderr, and writes nothing", async () => {
  for (const each of FAILURES) {
    const cli = cliWith(fakeProvider({ list: () => each.failure }));
    const run = await cli.run(["create", "--list"]);
    assert.equal(run.code, EXIT_REFUSED, `${each.state}: a failed read was reported as a list (${run.out})`);
    assert.equal(run.out, "", `${each.state}: a failure printed part of a list`);
    assert.ok(run.err.includes(presetRefusal(each.failure)), `${each.state}: refused in other words: ${run.err}`);
    for (const shipped of SHIPPED_IDS) {
      assert.ok(!run.err.includes(shipped), `${each.state}: the refusal named the shipped preset ${shipped}`);
    }
    assert.deepEqual(cli.writes(), [], `${each.state}: a refused listing wrote somewhere`);
    cli.remove();
  }
});

test("create --preset writes the preset its provider answered with, and records where it came from", async () => {
  const each = cliWith(fakeProvider({ get: () => ({ state: "ok", preset: foreignPreset() }) }));
  const into = join(each.dir, "new/team.team.json");
  const run = await each.run(["create", "--preset", FOREIGN_ID, "--file", into, "--yes"]);
  assert.equal(run.code, EXIT_OK, run.err);
  const written = JSON.parse(each.bytes(into)) as { preset?: { id: string; name: string }; members: unknown[] };
  assert.deepEqual(written.preset, { id: FOREIGN_ID, name: "Provider fixture" }, "the copy does not record the provider's preset as its origin");
  assert.ok(Array.isArray(written.members) && written.members.length > 0, "the written team is the provider's, not an empty stand-in");
  each.remove();
});

test("create --preset refuses each failure state, creates nothing, and keeps its hands off the shipped constants", async () => {
  for (const each of FAILURES) {
    const cli = cliWith(fakeProvider({ get: () => each.failure, list: () => ({ state: "ok", presets: [foreignPreset()] }) }));
    const into = join("created/team.team.json");
    const run = await cli.run(["create", "--preset", "some-id", "--file", into, "--yes"]);
    assert.equal(run.code, EXIT_REFUSED, `${each.state}: a failed read produced a team file (${run.out})`);
    assert.ok(run.err.includes(getRefusal(each, "some-id")), `${each.state}: refused in other words: ${run.err}`);
    assert.match(run.err, /Nothing was written/, `${each.state}: a refusal about a write did not say nothing was written`);
    for (const shipped of SHIPPED_IDS) {
      assert.ok(!run.err.includes(shipped), `${each.state}: the refusal named the shipped preset ${shipped}`);
    }
    assert.deepEqual(cli.writes(), [], `${each.state}: a refused create wrote a team file`);
    cli.remove();
  }
});

// ---------------------------------------------------------------- the in-host consumer

test("the in-host consumer offers only what its provider lists, and names nothing when the list fails", async () => {
  const lines = panelLines();
  const offered = await panelConsumer({ presets: fakeProvider({ list: () => ({ state: "ok", presets: [foreignPreset()] }) }), ...lines }).offerPresets();
  assert.equal(offered, true);
  assert.deepEqual(lines.out, [`offer ${FOREIGN_ID}`], "the offer came from somewhere other than the provider");

  for (const each of FAILURES) {
    const blank = panelLines();
    const answered = await panelConsumer({ presets: fakeProvider({ list: () => each.failure }), ...blank }).offerPresets();
    assert.equal(answered, false, `${each.state}: the panel was told there were presets to offer`);
    assert.deepEqual(blank.out, [], `${each.state}: an offer was drawn from a failed read`);
    for (const shipped of SHIPPED_IDS) {
      assert.ok(!blank.err.join("\n").includes(shipped), `${each.state}: the panel named the shipped preset ${shipped}`);
    }
  }
});

test("the in-host consumer creates only from the preset its provider answered with", async () => {
  const lines = panelLines();
  const created = await panelConsumer({ presets: fakeProvider({ get: () => ({ state: "ok", preset: foreignPreset() }) }), ...lines }).createFrom(FOREIGN_ID);
  assert.equal(created.ok, true, created.reason);
  assert.deepEqual(created.team?.preset, { id: FOREIGN_ID, name: "Provider fixture" }, "the team it built records another origin");
  assert.equal(created.team?.members.length, STARTER_TEAM.team.members.length, "and is not the team it was handed");

  for (const each of FAILURES) {
    const blank = panelLines();
    const refused = await panelConsumer({ presets: fakeProvider({ get: () => each.failure }), ...blank }).createFrom("some-id");
    assert.equal(refused.ok, false, `${each.state}: a team was built from a failed read`);
    assert.equal(refused.reason, getRefusal(each, "some-id"), `${each.state}: the panel invented its own answer`);
    assert.deepEqual(blank.out, [], `${each.state}: the panel offered a preset anyway`);
  }
});

test("both consumers answer one state with one sentence, because both go through the same handling", async () => {
  for (const each of FAILURES) {
    const cli = cliWith(fakeProvider({ list: () => each.failure }));
    const listed = await cli.run(["create", "--list"]);
    const lines = panelLines();
    await panelConsumer({ presets: fakeProvider({ list: () => each.failure }), ...lines }).offerPresets();
    assert.equal(saidAs(listed.err.split("\n")[0] ?? ""), saidAs(lines.err[0] ?? ""), `${each.state}: the two surfaces explained the same failure differently`);
    cli.remove();
  }

  for (const each of FAILURES) {
    const cli = cliWith(fakeProvider({ get: () => each.failure, list: () => ({ state: "ok", presets: [foreignPreset()] }) }));
    const created = await cli.run(["create", "--preset", "some-id", "--file", join("t.team.json"), "--yes"]);
    const lines = panelLines();
    await panelConsumer({ presets: fakeProvider({ get: () => each.failure, list: () => ({ state: "ok", presets: [foreignPreset()] }) }), ...lines }).createFrom("some-id");
    assert.equal(saidAs(created.err.split("\n").find((line) => line.includes(MESSAGE_PREFIX)) ?? ""), saidAs(lines.err[0] ?? ""), `${each.state}: the create paths explain it differently`);
    cli.remove();
  }
});

// ---------------------------------------------------------------- a run that was handed no source

test("a caller cannot erase the injected provider through the production dependency factory", async () => {
  // `Partial<CliDeps>` takes `{ presets: undefined }` because `tsconfig.json` does not enable
  // `exactOptionalPropertyTypes`, and the factory used to spread the overrides over its default.
  const each = cliFromFactory({ presets: undefined });
  const listed = await each.run(["create", "--list"]);
  assert.equal(listed.code, EXIT_REFUSED, `a run with no provider exited ${listed.code} with: ${listed.out}`);
  assert.equal(listed.out, "", "a run with no provider printed a listing");
  assert.ok(
    listed.err.includes(presetRefusal({ state: "unreadable", reason: NO_PRESET_PROVIDER_REASON })),
    `the missing source was explained in other words: ${listed.err}`,
  );
  assert.deepEqual(each.writes(), [], "a run with no provider wrote somewhere");

  const created = await each.run(["create", "--preset", FOREIGN_ID, "--file", join(each.dir, "new/team.team.json"), "--yes"]);
  assert.equal(created.code, EXIT_REFUSED, "a run with no provider created a team file");
  assert.match(created.err, /Nothing was written/);
  assert.deepEqual(each.writes(), [], "a run with no provider created a file");
  each.remove();
});

test("the same factory still hands over the shipped source, and still honours one really injected", async () => {
  const defaulted = cliFromFactory({});
  const listed = await defaulted.run(["create", "--list"]);
  assert.equal(listed.code, EXIT_OK, listed.err);
  assert.match(listed.out, /\bstarter-five\b/, "the factory no longer defaults to the shipped code");
  defaulted.remove();

  const injected = cliFromFactory({ presets: fakeProvider({ list: () => ({ state: "ok", presets: [foreignPreset()] }) }) });
  const shown = await injected.run(["create", "--list"]);
  assert.equal(shown.code, EXIT_OK, shown.err);
  assert.match(shown.out, new RegExp(`\\b${FOREIGN_ID}\\b`), "an injected provider was replaced by a default");
  for (const id of SHIPPED_IDS) {
    assert.ok(!shown.out.includes(id), `the shipped list answered beside the injected one: ${id}`);
  }
  injected.remove();
});

test("a hand-built deps object with no provider is refused at the boundary, not crashed on", async () => {
  const each = cliWith(undefined as unknown as PresetProvider);
  const listed = await each.run(["create", "--list"]);
  assert.equal(listed.code, EXIT_REFUSED, `a provider-less run exited ${listed.code}: ${listed.out}`);
  assert.ok(listed.err.includes(NO_PRESET_PROVIDER_REASON), `the refusal did not name the missing injection: ${listed.err}`);

  const created = await each.run(["create", "--preset", FOREIGN_ID, "--file", join(each.dir, "new/team.team.json"), "--yes"]);
  assert.equal(created.code, EXIT_REFUSED, "a provider-less run created a team file");
  assert.deepEqual(each.writes(), [], "a provider-less run wrote a file");
  each.remove();
});

// ---------------------------------------------------------------- a source that holds nothing

/** A source over a document that carries no entries, read the way the shipped source reads its own. */
function emptyDocumentProvider(): FakeProvider {
  const read = readPresetDocument({ schemaVersion: PRESET_SCHEMA_VERSION, presets: [] });
  if (read.state === "ok") throw new Error("an empty document answered as a list, which is what these tests refuse");
  return fakeProvider({ list: () => read, get: () => read });
}

test("create --list refuses a source that holds nothing, and invites no choice from it", async () => {
  const each = cliWith(emptyDocumentProvider());
  const run = await each.run(["create", "--list"]);
  assert.equal(run.code, EXIT_REFUSED, `an empty source was listed as a success: ${run.out}`);
  assert.equal(run.out, "", "the empty listing printed something to a person who was given nothing");
  assert.ok(!run.out.includes("create one of these"), "the run invited a choice from a source that holds nothing");
  assert.ok(run.err.includes(presetRefusal({ state: "absent" })), `the empty source was explained in other words: ${run.err}`);
  for (const id of SHIPPED_IDS) {
    assert.ok(!run.err.includes(id), `the refusal named the shipped preset ${id}`);
  }
  assert.deepEqual(each.writes(), [], "a refused listing wrote somewhere");
  each.remove();
});

test("create --preset refuses a source that holds nothing, and creates nothing", async () => {
  const each = cliWith(emptyDocumentProvider());
  const into = join(each.dir, "new/team.team.json");
  const run = await each.run(["create", "--preset", FOREIGN_ID, "--file", into, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED, "a team file came from a source that holds nothing");
  assert.ok(
    run.err.includes(`there is no preset "${FOREIGN_ID}", and ${presetRefusal({ state: "absent" })}`),
    `the refusal did not say the source holds nothing: ${run.err}`,
  );
  assert.match(run.err, /Nothing was written/);
  assert.deepEqual(each.writes(), [], "a refused create wrote a team file");
  each.remove();
});

test("the in-host consumer offers nothing and builds nothing from a source that holds nothing", async () => {
  const offered = panelLines();
  const answer = await panelConsumer({ presets: emptyDocumentProvider(), ...offered }).offerPresets();
  assert.equal(answer, false, "the panel was told it had presets to offer");
  assert.deepEqual(offered.out, [], "an offer was drawn from a source that holds no presets");
  assert.ok(offered.err.join("\n").includes(presetRefusal({ state: "absent" })), `the panel invented its own answer: ${offered.err}`);

  const blank = panelLines();
  const created = await panelConsumer({ presets: emptyDocumentProvider(), ...blank }).createFrom(FOREIGN_ID);
  assert.equal(created.ok, false, "the panel built a team from a source that holds no presets");
  assert.equal(created.team, undefined, "a team arrived from a source that holds nothing");
  assert.ok(blank.err.join("\n").includes("holds no presets"), `the panel said something other than empty: ${blank.err}`);
});

// ---------------------------------------------------------------- an answer of the wrong shape

test("the CLI refuses a provider whose list() answers a get-shaped ok, and is never crashed by one", async () => {
  const listSaidGet = { list: async () => ({ state: "ok", preset: foreignPreset() }), get: async () => ({ state: "absent" }) };
  const each = cliWith(listSaidGet as unknown as PresetProvider);
  const run = await each.run(["create", "--list"]);
  assert.equal(run.code, EXIT_REFUSED, `a listing that carried no list was reported as a success: ${run.out}`);
  assert.equal(run.out, "", "the run printed a listing it never had");
  assert.match(run.err, /not in the form this build reads/, `the wrong shape was refused in other words: ${run.err}`);
  assert.match(run.err, /is not a list/, `the refusal did not name the payload that was missing: ${run.err}`);
  for (const id of SHIPPED_IDS) {
    assert.ok(!run.err.includes(id), `the refusal named the shipped preset ${id}`);
  }
  assert.deepEqual(each.writes(), [], "a refused listing wrote somewhere");
  each.remove();
});

test("the CLI refuses a provider whose get() answers a list-shaped ok, and writes no team file", async () => {
  const getSaidList = {
    list: async () => ({ state: "ok", presets: [foreignPreset()] }),
    get: async () => ({ state: "ok", presets: [foreignPreset()] }),
  };
  const each = cliWith(getSaidList as unknown as PresetProvider);
  const into = join(each.dir, "new/team.team.json");
  const run = await each.run(["create", "--preset", FOREIGN_ID, "--file", into, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED, `a team file came from an answer that held no preset: ${run.out}`);
  assert.match(run.err, /not in the form this build reads/, `the wrong shape was refused in other words: ${run.err}`);
  assert.match(run.err, /preset is missing, or is not an object/, `the refusal did not name the payload that was missing: ${run.err}`);
  assert.match(run.err, /Nothing was written/);
  assert.deepEqual(each.writes(), [], "a refused create wrote a team file");
  each.remove();
});

test("the in-host consumer refuses both wrong shapes rather than holding one", async () => {
  const listSaidGet = { list: async () => ({ state: "ok", preset: foreignPreset() }), get: async () => ({ state: "absent" }) };
  const listed = panelLines();
  const offered = await panelConsumer({ presets: listSaidGet as unknown as PresetProvider, ...listed }).offerPresets();
  assert.equal(offered, false, "the panel was told it had a list to offer");
  assert.deepEqual(listed.out, [], "an offer was drawn from an answer that carried no list");
  assert.match(listed.err.join("\n"), /not in the form this build reads/, `the panel explained it differently: ${listed.err}`);

  const getSaidList = { list: async () => ({ state: "absent" }), get: async () => ({ state: "ok", presets: [foreignPreset()] }) };
  const blank = panelLines();
  const created = await panelConsumer({ presets: getSaidList as unknown as PresetProvider, ...blank }).createFrom(FOREIGN_ID);
  assert.equal(created.ok, false, "the panel built a team from an answer that carried no preset");
  assert.equal(created.team, undefined, "a team arrived from an answer that held none");
  assert.match(blank.err.join("\n"), /preset is missing, or is not an object/, `the panel explained it differently: ${blank.err}`);
});

// ---------------------------------------------------------------- the entry schema, at both consumers

test("the CLI refuses the entry whose team has no header, which used to throw as it printed", async () => {
  const headerless = { list: async () => ({ state: "ok", presets: [HEADERLESS_ENTRY] }), get: async () => ({ state: "absent" }) };
  const each = cliWith(headerless as unknown as PresetProvider);
  const run = await each.run(["create", "--list"]);
  assert.equal(run.code, EXIT_REFUSED, `a listing offered a team with no header to describe: ${run.out}`);
  assert.equal(run.out, "", "the run printed a listing it was never allowed to have");
  assert.match(run.err, /needs a header/, `the refusal did not say what the entry lacked: ${run.err}`);
  assert.ok(!`${run.out}${run.err}`.includes("undefined"), `a missing field reached the person: ${run.out} ${run.err}`);
  assert.deepEqual(each.writes(), [], "a refused listing wrote somewhere");
  each.remove();
});

test("the CLI refuses that entry at the boundary, before the copy turns it into a team file", async () => {
  const headerless = { list: async () => ({ state: "ok", presets: [HEADERLESS_ENTRY] }), get: async () => ({ state: "ok", preset: HEADERLESS_ENTRY }) };
  const each = cliWith(headerless as unknown as PresetProvider);
  const into = join(each.dir, "new/team.team.json");
  const run = await each.run(["create", "--preset", "a", "--file", into, "--yes"]);
  assert.equal(run.code, EXIT_REFUSED, `a team file was built from an entry with no header: ${run.out}`);
  assert.match(run.err, /not in the form this build reads/, `the refusal came from somewhere other than the boundary: ${run.err}`);
  assert.match(run.err, /needs a header/, `the refusal did not say what the entry lacked: ${run.err}`);
  assert.match(run.err, /Nothing was written/);
  assert.deepEqual(each.writes(), [], "the copy path wrote a team file");
  each.remove();
});

/**
 * Every row through both production CLI routes, one row at a time, against the same provider object the
 * shared handling reads. The team CLI is the only production consumer, so a row that the schema refuses
 * but a route lets through is the finding that matters; each row therefore compares the run against what
 * `listPresets` and `selectPreset` said about the very same payload, which is how a difference between
 * the two would surface as a failed assertion rather than as a claim in a report.
 */

/** The id both CLI routes are asked for, whatever the row's own entry claims it is. */
const REQUESTED_ID = "row-under-test";

/** A provider that offers one row of the entry table and nothing else, on both of its methods. */
function oneRowProvider(entry: unknown): PresetProvider {
  return {
    list: async () => ({ state: "ok", presets: [entry] }),
    get: async () => ({ state: "ok", preset: entry }),
  } as unknown as PresetProvider;
}

test("every row of the entry table is refused by the CLI's listing route, in listPresets' own words", async () => {
  for (const row of ENTRY_ROWS) {
    const provider = oneRowProvider(row.entry);
    const listed = await listPresets(provider);
    assert.equal(listed.ok, false, `${row.label}: the shared handling carried this row as a preset`);
    if (listed.ok) continue;
    assert.equal(listed.state, "malformed", `${row.label}: the function called this row ${listed.state}`);
    const each = cliWith(provider);
    const run = await each.run(["create", "--list"]);
    assert.equal(run.code, EXIT_REFUSED, `${row.label}: the listing route accepted it with exit ${run.code}: ${run.out}`);
    assert.equal(run.out, "", `${row.label}: the listing route printed a listing it had been refused: ${run.out}`);
    assert.ok(run.err.includes(listed.refusal), `${row.label}: the CLI said "${run.err}" where listPresets said "${listed.refusal}"`);
    assert.match(run.err, row.says, `${row.label}: the CLI's refusal did not carry the schema's words: ${run.err}`);
    assert.ok(!`${run.out}${run.err}`.includes("undefined"), `${row.label}: a missing field reached the person: ${run.out} ${run.err}`);
    for (const id of SHIPPED_IDS) {
      assert.ok(!run.err.includes(id), `${row.label}: the refusal named the shipped preset ${id}`);
    }
    assert.deepEqual(each.writes(), [], `${row.label}: the refused listing wrote somewhere`);
    each.remove();
  }
});

test("every row of the entry table is refused by the CLI's create route, before the copy is reached", async () => {
  for (const row of ENTRY_ROWS) {
    const provider = oneRowProvider(row.entry);
    const chosen = await selectPreset(provider, REQUESTED_ID);
    assert.equal(chosen.ok, false, `${row.label}: the shared handling handed this row out as a preset`);
    if (chosen.ok) continue;
    assert.equal(chosen.state, "malformed", `${row.label}: the function called this row ${chosen.state}`);
    const each = cliWith(provider);
    const into = join(each.dir, "row/team.team.json");
    const run = await each.run(["create", "--preset", REQUESTED_ID, "--file", into, "--yes"]);
    assert.equal(run.code, EXIT_REFUSED, `${row.label}: a team file came from this row: ${run.out}`);
    assert.ok(run.err.includes(chosen.refusal), `${row.label}: the CLI said "${run.err}" where selectPreset said "${chosen.refusal}"`);
    assert.match(run.err, row.says, `${row.label}: the CLI's refusal did not carry the schema's words: ${run.err}`);
    assert.match(run.err, /Nothing was written/, `${row.label}: the refusal did not say nothing was written: ${run.err}`);
    assert.ok(!run.err.includes("would not be a valid team"), `${row.label}: the save gate refused it, so copyPreset was reached: ${run.err}`);
    assert.ok(!`${run.out}${run.err}`.includes("undefined"), `${row.label}: a missing field reached the person: ${run.out} ${run.err}`);
    assert.deepEqual(each.writes(), [], `${row.label}: the refused create wrote a team file`);
    each.remove();
  }
});

test("the structure check does not call a source that holds nothing clean", async () => {
  const tree = tempTree("agent-profiles-check-teams-empty-");
  // The checker prints its own report; what a run of `npm run teams` answers with is the code.
  const code = await checkAll({ localDir: join(tree.dir, "no-such-folder"), presets: emptyDocumentProvider() });
  assert.notEqual(code, 0, "a check that read no presets reported itself structure-clean");
  tree.remove();
});
