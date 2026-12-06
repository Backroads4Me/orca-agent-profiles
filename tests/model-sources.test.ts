// The model sources' tests, driven entirely through the fake executables: the pi
// table parsed to provider/model with the thinking column as a flag only, the agy
// listing with its progress line, tab-separated entries and folded effort
// suffixes, claude as the one unlistable source, and the two rules that decide
// what ships: `failed` is never `unlistable`, and a missing answer is `"unknown"`,
// never `[]` (amendment 57).
//
// Nothing here shells out to a real `pi`, `agy` or `claude`: the fakes express the
// real output shapes, observed from the binaries (pi) or the recorded spikes (agy,
// claude), and every answer arrives through `dev/fake-cli.ts`.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  gatherHostFacts,
  parseAgyModels,
  parseInstalledAgents,
  parsePiEffortNames,
  parsePiModels,
  CLAUDE_EFFORT_NAMES,
  HOST_COMMAND_TIMEOUT_MS,
  type HostFactSources,
} from "../src/shared/model-sources.ts";
import type { HostFacts, ModelListing } from "../src/shared/schema.ts";
import { OrcaCliNotFoundError, runCli, runOrcaJson } from "../src/shared/cli.ts";
import { fakeCli, type FakeAnswers, type FakeCli, type FakeCommand } from "../dev/fake-cli.ts";
import { tempTree } from "../dev/fixtures.ts";

/** The pi table as the real binary answers it: aligned columns, invented ids. */
const PI_TABLE = [
  "provider   model      context  max-out  thinking  images",
  "testllm    one        8K       4K       yes       yes   ",
  "tinyllm    tiny-7b    4K       2K       no        no    ",
  "",
].join("\n");

/** The pi --help line that names the effort levels, as observed. */
const PI_HELP = [
  "Usage: pi [options]",
  "  --model <pattern>    Model pattern or ID",
  "  --thinking <level>   Set thinking level: off, minimal, low, medium, high, xhigh, max",
  "",
].join("\n");

/** The agy listing as spike 3a observed it: progress line, tabs, suffixed ids. */
const AGY_LISTING = [
  "Fetching available models...",
  "hosted-one\tHosted One",
  "hosted-one-high\tHosted One, high effort",
  "hosted-two-xhigh\tHosted Two, xhigh",
  "bare-hosted\tBare Hosted",
  "",
].join("\n");

const INSTALLED = JSON.stringify({
  ok: true,
  result: { agents: [{ id: "pi" }, { id: "antigravity" }, { id: "claude" }] },
});

/** A harness whose stand-ins answer with the shapes above. */
function sourcesWith(answers: Partial<Record<FakeCommand, FakeAnswers>>): { cli: FakeCli; sources: HostFactSources } {
  const cli = fakeCli({
    "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: INSTALLED } },
    ...answers,
  });
  return {
    cli,
    sources: {
      run: (command, args) => runCli(command, args, { env: cli.env }),
      orcaJson: (args) => runOrcaJson(args, { env: cli.env }),
    },
  };
}

function factsOrThrow(sources: HostFactSources): HostFacts {
  const facts = gatherHostFacts(sources);
  if ("reason" in facts) throw new Error(`gatherHostFacts failed: ${facts.reason}`);
  return facts;
}

/** The listed models, or a failure that says which state arrived instead. */
function listedModels(facts: HostFacts, agent: string): string[] {
  const listing = facts.modelListing(agent);
  assert.equal(listing.state, "listed", `expected ${agent} to list, got ${JSON.stringify(listing)}`);
  return listing.state === "listed" ? listing.models : [];
}

/** The failure reason of a listing that must be `failed`. */
function failedReason(listing: ModelListing): string {
  assert.equal(listing.state, "failed", `expected a failed listing, got ${JSON.stringify(listing)}`);
  return listing.state === "failed" ? listing.reason : "";
}

// ---------------------------------------------------------------- parsers

test("the pi table parses to provider/model ids; the thinking column is a flag, not a model", () => {
  const table = parsePiModels(PI_TABLE);
  assert.ok(table);
  assert.deepEqual(table.models, ["testllm/one", "tinyllm/tiny-7b"]);
  assert.equal(table.thinking.get("testllm/one"), true);
  assert.equal(table.thinking.get("tinyllm/tiny-7b"), false);
  // The thinking cell text never reaches the model list.
  assert.ok(!table.models.some((id) => id.includes("yes") || id.includes("no")));
});

test("output that is not a pi table is not a listing", () => {
  assert.equal(parsePiModels(""), null);
  assert.equal(parsePiModels("model\nonly-a-header\n"), null, "a header without provider is not the table");
  assert.equal(parsePiModels("provider  model\n"), null, "a table with no rows is not an answer");
  assert.equal(parsePiModels("pi: something went wrong\n"), null, "an error line is not a listing");
});

test("the pi effort names come from the --thinking line, and their absence is silence", () => {
  assert.deepEqual(parsePiEffortNames(PI_HELP), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.equal(parsePiEffortNames("Usage: pi\n  --model <pattern>  Models\n"), null);
});

test("the agy listing skips its progress line, splits id<TAB>label, and folds effort suffixes", () => {
  const table = parseAgyModels(AGY_LISTING);
  assert.ok(table);
  // The progress line is not a model, the label column never appears, and a
  // suffixed id is the base id, not a separate one (spike 3a).
  assert.deepEqual(table.models, ["hosted-one", "hosted-two", "bare-hosted"]);
  assert.ok(!table.models.some((id) => id.includes("Fetching") || id.includes(" ")), "labels and progress never ride into the id list");
  assert.deepEqual(table.efforts.get("hosted-one"), ["high"]);
  assert.deepEqual(table.efforts.get("hosted-two"), ["xhigh"]);
  assert.equal(table.efforts.get("bare-hosted"), undefined, "a bare id carries no efforts of its own");
});

test("an agy listing with nothing parseable is failed, not empty", () => {
  assert.equal(parseAgyModels(""), null);
  assert.equal(parseAgyModels("Fetching available models...\n"), null, "the progress line alone lists nothing");
  assert.equal(parseAgyModels("Error: not signed in\n"), null, "an error is not an entry");
});

test("the installed-agent list needs an agents array of ids", () => {
  assert.deepEqual(parseInstalledAgents({ agents: [{ id: "pi" }, { id: "claude" }] }), ["pi", "claude"]);
  assert.equal(parseInstalledAgents({ agents: "pi" }), null);
  assert.equal(parseInstalledAgents({}), null, "a result without agents is not an answer");
  assert.equal(parseInstalledAgents({ agents: [{ name: "Pi" }] }), null, "an entry without an id is not an answer");
});

// ---------------------------------------------------------------- pi source

test("pi lists provider/model ids and answers efforts from the --thinking line", () => {
  const { cli, sources } = sourcesWith({
    pi: {
      [JSON.stringify(["--list-models"])]: { stdout: PI_TABLE },
      [JSON.stringify(["--help"])]: { stdout: PI_HELP },
    },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.deepEqual(facts.installedAgents, ["pi", "antigravity", "claude"]);
    assert.deepEqual(listedModels(facts, "pi"), ["testllm/one", "tinyllm/tiny-7b"]);
    assert.deepEqual(facts.effortsFor("pi", "testllm/one"), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    // The thinking column is a yes/no capability flag: `no` is the agent saying
    // this model takes no effort levels, which is `[]`, an answer (D39).
    assert.deepEqual(facts.effortsFor("pi", "tinyllm/tiny-7b"), []);
    // A model the table does not carry: nothing said, so silence, never `[]`.
    assert.equal(facts.effortsFor("pi", "testllm/missing"), "unknown");
    // Each command ran once through the fakes, cached across the calls above.
    const piCalls = cli.calls().filter((call) => call.command === "pi");
    assert.deepEqual(piCalls.map((call) => call.args.join(" ")).sort(), ["--help", "--list-models"]);
  } finally {
    cli.dispose();
  }
});

test("a pi whose --help carries no thinking list answers unknown, never an empty set", () => {
  const { cli, sources } = sourcesWith({
    pi: {
      [JSON.stringify(["--list-models"])]: { stdout: PI_TABLE },
      [JSON.stringify(["--help"])]: { stdout: "Usage: pi\n  --model <pattern>  Models\n" },
    },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.equal(facts.effortsFor("pi", "testllm/one"), "unknown");
  } finally {
    cli.dispose();
  }
});

test("a broken pi is failed with the reason, never unlistable and never empty", () => {
  // Non-zero exit.
  const broken = sourcesWith({
    pi: { [JSON.stringify(["--list-models"])]: { stderr: "boom", exit: 3 } },
  });
  try {
    const facts = factsOrThrow(broken.sources);
    // The reason carries the command's own stderr: the cause is the line an owner acts on.
    assert.equal(failedReason(facts.modelListing("pi")), "pi --list-models exited 3: boom");
    // `failed` keeps profiles unverified: an effort question against it is silence.
    assert.equal(facts.effortsFor("pi", "testllm/one"), "unknown");
  } finally {
    broken.cli.dispose();
  }

  // Missing binary: the only way to a spawn failure is an env whose PATH carries
  // no pi at all, so an empty directory stands in for PATH.
  const missing = tempTree("aps-no-pi-");
  try {
    const orphan = {
      run: (command: string, args: readonly string[]) => runCli(command, args, { env: { PATH: missing.dir } }),
      orcaJson: () => ({ ok: true as const, result: { agents: [{ id: "pi" }] } }),
    };
    const facts = factsOrThrow(orphan);
    assert.match(failedReason(facts.modelListing("pi")), /^pi --list-models did not run \(ENOENT\)$/);
  } finally {
    missing.remove();
  }

  // Unparseable output.
  const junk = sourcesWith({ pi: { [JSON.stringify(["--list-models"])]: { stdout: "all models are fine\n" } } });
  try {
    const facts = factsOrThrow(junk.sources);
    assert.equal(facts.modelListing("pi").state, "failed");
  } finally {
    junk.cli.dispose();
  }
});

// ---------------------------------------------------------------- antigravity source

test("agy lists: the progress line is skipped and suffixes fold into base ids plus efforts", () => {
  const { cli, sources } = sourcesWith({
    agy: { [JSON.stringify(["models"])]: { stdout: AGY_LISTING } },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.deepEqual(listedModels(facts, "antigravity"), ["hosted-one", "hosted-two", "bare-hosted"]);
    assert.deepEqual(facts.effortsFor("antigravity", "hosted-one"), ["high"]);
    assert.deepEqual(facts.effortsFor("antigravity", "hosted-two"), ["xhigh"]);
    assert.equal(cli.calls().filter((call) => call.command === "agy").length, 1, "one listing serves every question");
  } finally {
    cli.dispose();
  }
});

test("agy is not unlistable: it lists, and a broken agy is failed with the reason", () => {
  const { cli, sources } = sourcesWith({
    agy: { [JSON.stringify(["models"])]: { stderr: "network down", exit: 1 } },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.equal(failedReason(facts.modelListing("antigravity")), "agy models exited 1: network down", "the spike showed agy lists; silence here means it broke");
    assert.equal(facts.effortsFor("antigravity", "hosted-one"), "unknown");
  } finally {
    cli.dispose();
  }
});

test("a bare agy id among suffixed ones says nothing about its efforts", () => {
  const { cli, sources } = sourcesWith({
    agy: { [JSON.stringify(["models"])]: { stdout: AGY_LISTING } },
  });
  try {
    const facts = factsOrThrow(sources);
    // `bare-hosted` is listed while other ids carry suffixes: the listing said
    // nothing about it, which is `"unknown"`, not `[]` (amendment 57).
    assert.equal(facts.effortsFor("antigravity", "bare-hosted"), "unknown");
    // An id the listing does not carry is also silence.
    assert.equal(facts.effortsFor("antigravity", "no-such-model"), "unknown");
  } finally {
    cli.dispose();
  }
});

test("when no agy id carries a suffix at all, efforts are unknown, never a list (amendment 57)", () => {
  const { cli, sources } = sourcesWith({
    agy: {
      [JSON.stringify(["models"])]: {
        stdout: "Fetching available models...\nplain-one\tPlain One\nplain-two\tPlain Two\n",
      },
    },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.deepEqual(listedModels(facts, "antigravity"), ["plain-one", "plain-two"]);
    // A list here would be an assertion about the model built from the CLI's own help
    // text, and would turn "we could not ask" into a refusal of a valid effort.
    assert.equal(facts.effortsFor("antigravity", "plain-one"), "unknown");
    assert.equal(facts.effortsFor("antigravity", "plain-two"), "unknown");
  } finally {
    cli.dispose();
  }
});

test("a failed host command carries its trimmed stderr, for every source and the installed list", () => {
  const { cli, sources } = sourcesWith({
    "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: INSTALLED } },
    agy: { [JSON.stringify(["models"])]: { stderr: "\n  Error: not signed in. Run agy login.  \n", exit: 1 } },
    pi: { [JSON.stringify(["--list-models"])]: { stderr: "no providers configured\n", exit: 2 } },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.equal(failedReason(facts.modelListing("antigravity")), "agy models exited 1: Error: not signed in. Run agy login.");
    assert.equal(failedReason(facts.modelListing("pi")), "pi --list-models exited 2: no providers configured");
  } finally {
    cli.dispose();
  }

  // The installed list's own failure keeps the host's stderr too when it gave no JSON.
  const down = fakeCli({ "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stderr: "runtime is not running\n", exit: 4 } } });
  try {
    const gathered = gatherHostFacts({}, { env: { ...down.env, ORCA_CLI_COMMAND: `${down.dir}/orca-ide` } });
    assert.ok("reason" in gathered);
    assert.match(gathered.reason, /exited 4 without a JSON answer: runtime is not running$/);
  } finally {
    down.dispose();
  }
});

test("the default sources time a hung command out instead of stalling the worker", () => {
  // No sources are injected: this is the gather the plugin worker runs, with only the
  // env pointed at the stand-ins. A default without a timeout would hang here for the
  // full 60 seconds the stand-in sleeps.
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: INSTALLED } } });
  try {
    cli.responder("agy", "exec sleep 60");
    const started = Date.now();
    const facts = gatherHostFacts({}, { env: { ...cli.env, ORCA_CLI_COMMAND: `${cli.dir}/orca-ide` } });
    if ("reason" in facts) throw new Error(`gatherHostFacts failed: ${facts.reason}`);
    assert.equal(failedReason(facts.modelListing("antigravity")), "agy models timed out");
    const took = Date.now() - started;
    assert.ok(took >= HOST_COMMAND_TIMEOUT_MS - 1_000, `the default timeout fired early, after ${took} ms`);
    assert.ok(took < HOST_COMMAND_TIMEOUT_MS + 10_000, `the default timeout did not fire, ${took} ms`);
  } finally {
    cli.dispose();
  }
});

test("an explicit gather timeout is honoured and reported as a timeout", () => {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: INSTALLED } } });
  try {
    cli.responder("pi", "exec sleep 60");
    const started = Date.now();
    const facts = gatherHostFacts({}, { env: { ...cli.env, ORCA_CLI_COMMAND: `${cli.dir}/orca-ide` }, timeoutMs: 300 });
    if ("reason" in facts) throw new Error(`gatherHostFacts failed: ${facts.reason}`);
    assert.equal(failedReason(facts.modelListing("pi")), "pi --list-models timed out");
    assert.ok(Date.now() - started < 10_000);
  } finally {
    cli.dispose();
  }
});

// ---------------------------------------------------------------- claude source

test("claude is the one unlistable source and answers efforts without ever being run", () => {
  const { cli, sources } = sourcesWith({
    agy: { [JSON.stringify(["models"])]: { stdout: AGY_LISTING } },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.deepEqual(facts.modelListing("claude"), { state: "unlistable" });
    assert.deepEqual(facts.effortsFor("claude", "anything-goes"), [...CLAUDE_EFFORT_NAMES]);
    assert.deepEqual(facts.effortsFor("claude", ""), [...CLAUDE_EFFORT_NAMES], "an empty model is the agent default, not an error");
    assert.deepEqual(cli.calls().filter((call) => call.command === "claude"), [], "the claude binary is never shelled out to");
  } finally {
    cli.dispose();
  }
});

// ---------------------------------------------------------------- the gather itself

test("an agent with no source fails the listing rather than calling it unlistable", () => {
  const { cli, sources } = sourcesWith({});
  try {
    const facts = factsOrThrow(sources);
    const listing = facts.modelListing("hermes");
    assert.equal(listing.state, "failed", "not knowing how to ask is `failed`, not `this agent lists nothing`");
    assert.equal(failedReason(listing), 'no model source for agent "hermes"');
    assert.equal(facts.effortsFor("hermes", "any-model"), "unknown");
  } finally {
    cli.dispose();
  }
});

test("a gather whose installed list fails carries a reason, not an empty install", () => {
  // An empty `installedAgents` would read as "nothing is installed" and turn a
  // broken CLI into refusals for every member; the gather must report failure
  // instead so callers pass no host facts and every host rule stays unverified.
  const cli = fakeCli({
    "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: "not json" } },
  });
  try {
    const gathered = gatherHostFacts({
      run: (command, args) => runCli(command, args, { env: cli.env }),
      orcaJson: (args) => runOrcaJson(args, { env: cli.env }),
    });
    assert.ok("reason" in gathered, "a failed installed list is a failed gather");
    assert.match((gathered as { reason: string }).reason, /did not answer with JSON/);
  } finally {
    cli.dispose();
  }
});

test("agent names are looked up trimmed and case-folded, because team strings are untrimmed (amendment 58)", () => {
  const { cli, sources } = sourcesWith({
    pi: {
      [JSON.stringify(["--list-models"])]: { stdout: PI_TABLE },
      [JSON.stringify(["--help"])]: { stdout: PI_HELP },
    },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.deepEqual(listedModels(facts, " Pi "), ["testllm/one", "tinyllm/tiny-7b"]);
    assert.deepEqual(facts.effortsFor(" CLAUDE ", "whatever"), [...CLAUDE_EFFORT_NAMES]);
  } finally {
    cli.dispose();
  }
});

// ---------------------------------------------------------------- the fakes express the parsed shapes

test("the fakes can express everything the parsers read, including a deliberate non-zero exit", () => {
  // One harness, every shape: the progress line on stdout, tabs, suffixes, a
  // queue whose second answer is a deliberate non-zero exit with stderr.
  const { cli, sources } = sourcesWith({
    agy: { [JSON.stringify(["models"])]: [{ stdout: AGY_LISTING }, { stderr: "gone", exit: 7 }] },
  });
  try {
    const first = factsOrThrow(sources);
    assert.deepEqual(listedModels(first, "antigravity"), ["hosted-one", "hosted-two", "bare-hosted"]);

    // The queue's second answer belongs to the later call: a fresh gather asks
    // again and reports the failure, rather than reusing the first answer.
    const second = factsOrThrow({
      run: (command, args) => runCli(command, args, { env: cli.env }),
      orcaJson: () => ({ ok: true as const, result: { agents: [{ id: "antigravity" }] } }),
    });
    assert.equal(failedReason(second.modelListing("antigravity")), "agy models exited 7: gone");
    const failure = second.modelListing("antigravity");
    assert.ok(failure.state === "failed" && failure.reason.includes("exited 7"));
  } finally {
    cli.dispose();
  }
});

test("model ids are looked up trimmed too, because team strings are untrimmed (amendment 58)", () => {
  const { cli, sources } = sourcesWith({
    pi: {
      [JSON.stringify(["--list-models"])]: { stdout: PI_TABLE },
      [JSON.stringify(["--help"])]: { stdout: PI_HELP },
    },
    agy: { [JSON.stringify(["models"])]: { stdout: AGY_LISTING } },
  });
  try {
    const facts = factsOrThrow(sources);
    // The agent half was already trimmed; the model half must be as well, or a
    // padded string misses a row in a table that was parsed clean and answers
    // "unknown" for a model that is plainly listed.
    assert.deepEqual(facts.effortsFor(" pi ", " testllm/one "), ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(facts.effortsFor("antigravity", "  hosted-one\t"), ["high"]);
    assert.deepEqual(listedModels(facts, " PI "), ["testllm/one", "tinyllm/tiny-7b"]);
  } finally {
    cli.dispose();
  }
});

test("a gather with no usable Orca CLI reports its reason, it does not throw", () => {
  // S6 and S10 call the shared gather; meeting an exception from it would be a
  // crash in their UI. A failed host question is a reason and unverified facts.
  const facts = gatherHostFacts({
    orcaJson: () => {
      throw new OrcaCliNotFoundError({ envCommand: undefined, homeBinary: undefined, pathBinary: "orca-ide" });
    },
  });
  assert.ok("reason" in facts, "a missing CLI must be a failed gather, not a throw");
  assert.match(facts.reason, /no usable Orca CLI/);
});

test("agy's progress line on stderr leaves a clean stdout listing (D46)", () => {
  // Observed: when stdout is not a TTY the real binary puts the progress line on
  // stderr. The parser reads stdout only, and must tolerate the line on either
  // channel.
  const { cli, sources } = sourcesWith({
    agy: {
      [JSON.stringify(["models"])]: {
        stdout: "hosted-one\tHosted One\nhosted-one-high\tHosted One, high effort\n",
        stderr: "Fetching available models...\n",
      },
    },
  });
  try {
    const facts = factsOrThrow(sources);
    assert.deepEqual(listedModels(facts, "antigravity"), ["hosted-one"]);
    assert.deepEqual(facts.effortsFor("antigravity", "hosted-one"), ["high"]);
  } finally {
    cli.dispose();
  }
});
