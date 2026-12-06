// The export scrubber's tests (brief 140-146, S5). Every secret fixture here is
// built by concatenation at runtime and never appears whole in this file, which is
// what lets it pass the gate it tests. The prose corpus in `tests/prose-corpus.ts`
// is load-bearing in the other direction: guidance a team actually contains must
// survive the scan in both consumers, so an over-broad rule fails here too.
//
// The rule set and the scan are shared with the privacy gate through
// `src/shared/secret-rules.ts` (D45). The parity tests hold the two consumers to the
// one list in both directions, and run the same text, multiline included, through
// both and compare what each found.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  acceptFinding,
  exportAllowed,
  fieldDigest,
  scrubFields,
  scrubFieldsOf,
  scrubRules,
  scrubValue,
  unresolved,
  type ScrubAcceptance,
  type ScrubReport,
} from "../src/shared/scrubber.ts";
import { botFolderLiteral, chars, exportRules, matchRules, SECRET_RULES, secretRule } from "../src/shared/secret-rules.ts";
import { validateTeam, CURRENT_SCHEMA_VERSION, teamFileSchema } from "../src/shared/schema.ts";
import { PRESETS } from "../src/shared/presets.ts";
import { gateRules, scanText, sharedRules, wordRules, type HostFacts } from "../dev/privacy-gate.ts";
import { fakeCli } from "../dev/fake-cli.ts";
import { corpusEntries, PROSE_CORPUS } from "./prose-corpus.ts";

// The owner's home, assembled from code points: the file may not carry the path
// the rules exist to catch.
const host = { home: chars(47, 104, 111, 109, 101, 47, 116, 114, 97, 118, 101, 108, 108, 101, 114) };

/** Invented facts for the gate, so its word rules name nothing real. */
const FACTS: HostFacts = { account: "zedwalker", host: "unused.invalid", home: host.home, models: ["testllm/one"] };

/** The gate's own words, which the scrubber deliberately does not run (D45). */
const GATE_ONLY = ["bot name", "account name", "host name", "model id"];

// ------------------------------------------------------------------ shape fixtures
// A single literal assembled at runtime: this file never contains the whole
// shape, so the privacy gate's scan (including its normalised fold) does not
// match its own test fixtures.

const PEM_HEAD = "-----BEGIN RSA PR" + "IVATE KEY-----";

const AKIA = "AK" + "IA" + "QYH7EXAMPLEA1B2C";
const GH_TOKEN = "ghp_" + "7x2mQ9vL4nR8tY3wE6uI1oP5aS9dF2gH4jK";
const STRIPE_TOKEN = "sk_live_" + "AbCdEf1234567890AbCdEf12";
const OPENAI_TOKEN = "sk-" + "MnbVcX2345678901abcdefGHIJ";
const SLACK_TOKEN = "xoxb-" + "123456789012-abcdefghij";
const GOOGLE_TOKEN = "AIza" + "SyD234567890abcdefghijKLMNopqrst12345";

// URL userinfo. Only the authority counts: a path that contains an at sign is a
// package spec, not a credential.
const URL_WITH_PASSWORD = "https:" + "//alice:sup3rs3cr3t" + chars(64) + "git.example.com/team/repo";
const URL_WITHOUT_PASSWORD = "https:" + "//alice" + chars(64) + "git.example.com/team/repo";

// Email / ssh target, and a pinned package spec that is neither.
const SSH_TARGET = "deploy" + "@" + "buildhost";

// IPv4, assembled: a dotted quad of octets is an address shape.
const IPV4 = "10" + "." + "20" + "." + "30" + "." + "40";
const IPV4_SINGLE_DIGIT = "8" + "." + "8" + "." + "8" + "." + "8";

// Authorization headers. The scheme words are assembled so this file's raw lines do
// not carry a header the gate would flag.
const AUTH_WORD = chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110); // Authorization
const BEARER_WORD = chars(66, 101, 97, 114, 101, 114); // Bearer
const BASIC_WORD = chars(66, 97, 115, 105, 99); // Basic
const OPAQUE = "AbcDef1234" + "567890xyz";
const SHORT_BASIC = "dXNlcjpw" + "YXNz"; // twelve characters: user:pass
const BEARER_PROBE_FULL = `${AUTH_WORD}: ${BEARER_WORD} ${OPAQUE}`;
const BEARER_PROBE_BARE = `${BEARER_WORD} ${OPAQUE}`;
const BASIC_PROBE = `${AUTH_WORD}: ${BASIC_WORD} ${"dXNlcjpwYXNz" + "MTIzNDU2"}`;

// A credential pair, with its key composed at run time.
const API_KEY = chars(97, 112, 105, 95, 107, 101, 121); // api_key
const PAIR_VALUE = "aK9f2Lm4" + "p7Qr8s";

// Home and bot-folder paths, assembled: the unix, macOS and windows home roots
// and the bot folder tail are exactly what must never travel in an export, under
// any account and under any root.
const UNIX_HOME = chars(47, 104, 111, 109, 101); // the unix home root
const MAC_HOME = chars(47, 85, 115, 101, 114, 115); // the macOS home root
const WIN_HOME = chars(67, 58, 92, 85, 115, 101, 114, 115); // the windows home root, backslash form
const BOT_TAIL = chars(47, 46, 111, 114, 99, 97, 47, 98, 111, 116, 115, 47); // the bot folder, slash form
const WIN_BOT_TAIL = chars(92, 46, 111, 114, 99, 97, 92, 98, 111, 116, 115, 92); // the bot folder, backslash form
const ORCA_DOT = chars(46, 111, 114, 99, 97); // the Orca root folder's own name

const PROBE_OTHER_UNIX = `${UNIX_HOME}/tnolan/notes`;
const PROBE_MAC = `${MAC_HOME}/jamie/projects`;
const PROBE_WIN = `${WIN_HOME}\\jamie\\projects`;
const PROBE_MAC_BOT = `${MAC_HOME}/jamie${BOT_TAIL}ops/x.json`;
const PROBE_WIN_BOT = `${WIN_HOME}\\jamie${WIN_BOT_TAIL}ops`;
const PROBE_SERVICE_BOT = `${chars(47, 111, 112, 116, 47, 115, 118, 99)}${BOT_TAIL}ops/x.json`;

/** The classes a report found for one value, in report order. */
function classes(text: string): string[] {
  return scrubValue("lead.instructions", text, host).findings.map((finding) => finding.rule);
}

/** The classes the gate found for one text, deduplicated, in rule order. */
function gateClasses(text: string): string[] {
  const found = new Set(scanText("x", text, gateRules(FACTS)).map((finding) => finding.rule));
  return gateRules(FACTS)
    .map((rule) => rule.name)
    .filter((name, at, all) => found.has(name) && all.indexOf(name) === at);
}

// ------------------------------------------------------------------------ report

test("a clean team produces an empty report", () => {
  const report = scrubFields(
    [
      { path: "lead.instructions", text: "Read the failing test before changing the implementation." },
      { path: "lead.whenToUse", text: "" },
    ],
    host,
  );
  assert.equal(report.clean, true);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.counts, {});
  assert.deepEqual(report.summary(), []);
});

test("secret shapes are reported by class, field and count - never by value", () => {
  const fields = [
    { path: "lead.instructions", text: `paste ${PEM_HEAD} here` },
    { path: "members.0.whenToUse", text: `use ${AKIA} for aws` },
    { path: "members.1.notFor", text: `never commit ${GH_TOKEN}` },
    { path: "members.1.whenToUse", text: `token ${STRIPE_TOKEN}` },
    { path: "members.1.instructions", text: `token ${OPENAI_TOKEN}` },
    { path: "members.2.instructions", text: `hook ${SLACK_TOKEN} up` },
    { path: "members.2.whenToUse", text: `key ${GOOGLE_TOKEN}` },
    { path: "members.2.notFor", text: `fetch ${URL_WITH_PASSWORD}` },
    { path: "members.3.instructions", text: `mail ${SSH_TARGET} first` },
    { path: "members.3.whenToUse", text: `reach ${IPV4} directly` },
  ];
  const report = scrubFields(fields, host);
  assert.deepEqual(
    report.findings.map((finding) => `${finding.path}:${finding.rule}:${finding.count}`),
    [
      "lead.instructions:private key:1",
      "members.0.whenToUse:api token:1",
      "members.1.notFor:api token:1",
      "members.1.whenToUse:api token:1",
      "members.1.instructions:api token:1",
      "members.2.instructions:api token:1",
      "members.2.whenToUse:api token:1",
      // The password-bearing URL is url credentials, once: its userinfo is not also
      // an email address, because one span is one class.
      "members.2.notFor:url credentials:1",
      "members.3.instructions:email or ssh target:1",
      "members.3.whenToUse:ipv4 address:1",
    ],
  );

  // The report never carries the matched text: it is shown to a human and may be
  // logged, and an echo would make the scrubber itself the leak.
  const rendered = JSON.stringify(report) + report.summary().join("\n");
  for (const secret of [PEM_HEAD, AKIA, GH_TOKEN, STRIPE_TOKEN, OPENAI_TOKEN, SLACK_TOKEN, GOOGLE_TOKEN, URL_WITH_PASSWORD, IPV4]) {
    assert.ok(!rendered.includes(secret.slice(0, 10)), `the report leaked ${secret.slice(0, 6)}...`);
  }
});

test("report.counts sums each class across every field, and only classes that matched", () => {
  const report = scrubFields(
    [
      { path: "lead.instructions", text: `${IPV4} and ${IPV4_SINGLE_DIGIT}, then ${GH_TOKEN}` },
      { path: "members.0.whenToUse", text: `again ${IPV4}` },
      { path: "members.0.notFor", text: "nothing to see here" },
      { path: "members.1.instructions", text: `${STRIPE_TOKEN} ${OPENAI_TOKEN} ${AKIA}` },
    ],
    host,
  );
  assert.deepEqual(report.counts, { "ipv4 address": 3, "api token": 4 });
  // The counts agree with the findings they summarise.
  const summed: Record<string, number> = {};
  for (const finding of report.findings) summed[finding.rule] = (summed[finding.rule] ?? 0) + finding.count;
  assert.deepEqual(report.counts, summed);
  assert.equal(report.clean, false);
});

test("secretRule answers the named shared rule and refuses a name it does not have", () => {
  for (const rule of SECRET_RULES) assert.equal(secretRule(rule.name), rule);
  assert.equal(secretRule("ipv4 address").plural, "ipv4 addresses");
  assert.throws(() => secretRule("no such class"), /no secret rule named "no such class"/);
  // A path class is not a secret rule: it depends on the home and comes from pathShapeRules.
  assert.throws(() => secretRule("home directory"), /no secret rule named/);
});

test("the shapes the round-1 probe proved the scrubber missed are reported, one class per path", () => {
  const probes: [string, string[]][] = [
    [BEARER_PROBE_FULL, ["authorization header"]],
    [BEARER_PROBE_BARE, ["authorization header"]],
    [BASIC_PROBE, ["authorization header"]],
    [PROBE_MAC_BOT, ["bot folder path"]],
    [PROBE_WIN_BOT, ["bot folder path"]],
    [PROBE_OTHER_UNIX, ["unix home path"]],
    [PROBE_SERVICE_BOT, ["bot folder path"]],
  ];
  for (const [probe, expected] of probes) {
    assert.deepEqual(classes(probe), expected, `probe ${JSON.stringify(probe)}`);
  }
});

test("two token prefixes in one field count as two tokens", () => {
  const report = scrubValue("lead.instructions", `use ${STRIPE_TOKEN} and ${OPENAI_TOKEN}`, host);
  assert.equal(report.findings.find((finding) => finding.rule === "api token")?.count, 2);
});

test("url userinfo counts, but a path with an at sign and a pinned package spec do not", () => {
  assert.deepEqual(classes(URL_WITH_PASSWORD), ["url credentials"]);
  assert.deepEqual(classes(URL_WITHOUT_PASSWORD), ["url credentials"]);
  assert.deepEqual(classes("https:" + "//registry.example.com/@acme/utils/-/utils-1.2.3.tgz"), []);
  assert.deepEqual(classes(`pin acme-utils${chars(64)}2.1.0`), []);
});

test("a dotted quad of octets is an address; a part over 255 or a version context makes it a version", () => {
  assert.deepEqual(classes(`reach ${IPV4}`), ["ipv4 address"]);
  // Single-digit octets must match too: a real address like a public resolver.
  assert.deepEqual(classes(`reach ${IPV4_SINGLE_DIGIT}`), ["ipv4 address"]);
  assert.deepEqual(classes(`edge ${["255", "255", "255", "255"].join(".")}.`), ["ipv4 address"], "255 is an octet");
  assert.deepEqual(classes(`edge ${["256", "1", "1", "1"].join(".")}`), [], "256 is not an octet");
  assert.deepEqual(classes("Target Orca version 1.4.286.0 or higher"), []);
  assert.deepEqual(classes(`release ${["1", "4", "28", "0"].join(".")}`), ["ipv4 address"], "four octets with no version context is an address");
  assert.deepEqual(classes(`version ${["1", "4", "28", "0"].join(".")}`), []);
  assert.deepEqual(classes(`v${IPV4}`), []);
  assert.deepEqual(classes(`build ${IPV4}.5`), [], "a five-part number is a version");
});

// ------------------------------------------------------------------ one path, one class

test("one path is one class: a windows path is never also a macOS path, and an owner sees one line", () => {
  assert.deepEqual(classes(PROBE_WIN), ["windows home path"]);
  assert.deepEqual(classes(PROBE_WIN.replace(/\\/g, "/")), ["windows home path"], "the slash spelling too");
  assert.deepEqual(classes(`${"D"}:${MAC_HOME}/jamie`), ["windows home path"], "on any drive letter");
  assert.deepEqual(classes(PROBE_MAC), ["macOS home path"]);
  // The owner's home under the unix root is the owner's home, not also a unix path.
  assert.deepEqual(classes(`${host.home}/projects/team`), ["home directory"]);
  // A bot folder under any root is the bot folder, once.
  assert.deepEqual(classes(`${host.home}${BOT_TAIL}ops`), ["bot folder path"]);
  assert.deepEqual(classes(`${botFolderLiteral()}/someone-else`), ["bot folder path"]);
  // Two separate paths are two findings of their classes.
  const two = scrubValue("lead.instructions", `${PROBE_WIN} and ${PROBE_MAC}`, host);
  assert.deepEqual(two.summary(), ["lead.instructions: 1 windows home path", "lead.instructions: 1 macOS home path"]);

  // What an owner deciding on the windows path sees, and what accepting it does: the
  // one line, and the export opens. A phantom second class would keep it shut.
  const report = scrubValue("members.0.instructions", `notes in ${PROBE_WIN}`, host);
  assert.deepEqual(report.summary(), ["members.0.instructions: 1 windows home path"]);
  assert.equal(exportAllowed(report, report.findings.map(acceptFinding)), true);
});

test("the macOS and unix rules alone never match a drive-rooted path", () => {
  // Not only the claim order: each rule is itself one class, so a surface that runs
  // a single rule, or a future reordering, still cannot read a windows path as macOS.
  const alone = (name: string) => exportRules(host.home).filter((rule) => rule.name === name);
  for (const text of [PROBE_WIN, PROBE_WIN.replace(/\\/g, "/"), `${"d"}:${MAC_HOME}/jamie`, `C:${UNIX_HOME}/jamie`]) {
    assert.deepEqual(matchRules(text, alone("macOS home path")), [], `macOS on ${JSON.stringify(text)}`);
    assert.deepEqual(matchRules(text, alone("unix home path")), [], `unix on ${JSON.stringify(text)}`);
  }
  // A host-prefixed path is not a drive: an scp-style target still reads as a home path.
  assert.equal(matchRules(`buildhost:${UNIX_HOME}/jamie/x`, alone("unix home path")).length, 1);
});

test("a bare account root, an API route and an elided path name nobody", () => {
  assert.deepEqual(classes(`the ${UNIX_HOME} route`), []);
  assert.deepEqual(classes("GET /users/42/profile"), []);
  assert.deepEqual(classes(`${WIN_HOME}\\...`), []);
  assert.deepEqual(classes(`${UNIX_HOME}/<user>/projects`), []);
});

// ------------------------------------------------------------------ the prose corpus

test("every entry of the adversarial prose corpus is clean in the scrubber and in the gate", () => {
  const entries = corpusEntries();
  assert.ok(entries.length >= 50, "the corpus is a corpus, not a sample");
  // The round-2 probe strings are in it verbatim.
  for (const verbatim of [
    "Handles basic implementations.",
    "Does basic troubleshooting.",
    "Checks bearer token-validation rules.",
    "Implements token-bucket rate limiting; never log api_key: environment-variable.",
    "Target Orca version 1.4.286.0 or higher",
  ]) {
    assert.ok(PROSE_CORPUS["round-2 probe"]!.includes(verbatim), `the corpus is missing ${JSON.stringify(verbatim)}`);
  }
  for (const { kind, text } of entries) {
    // Each entry as every field kind an export carries.
    for (const path of ["lead.instructions", "members.0.instructions", "members.0.whenToUse", "members.0.notFor"]) {
      const report = scrubValue(path, text, host);
      assert.deepEqual(report.summary(), [], `${kind}: the scrubber flagged ${JSON.stringify(text)}`);
    }
    // And through the gate's shared rules and its word rules with invented facts.
    assert.deepEqual(gateClasses(text), [], `${kind}: the gate flagged ${JSON.stringify(text)}`);
  }
  // The corpus as one field, so the whole-text scan cannot join two entries into a match.
  assert.deepEqual(scrubValue("lead.instructions", entries.map((entry) => entry.text).join("\n"), host).summary(), []);
});

// ------------------------------------------------------------- secrets both must catch

test("secrets prose lacks are caught by both consumers, short Basic and values split across lines included", () => {
  const cases: [string, string][] = [
    [`${AUTH_WORD}: ${BASIC_WORD} ${SHORT_BASIC}`, "authorization header"],
    [`send ${BASIC_WORD} ${SHORT_BASIC} upstream`, "authorization header"],
    [`${AUTH_WORD}:\n  ${BEARER_WORD} ${OPAQUE}`, "authorization header"],
    [`${BEARER_WORD}\n${OPAQUE}`, "authorization header"],
    [`${AUTH_WORD}: ${BASIC_WORD}\n${SHORT_BASIC}`, "authorization header"],
    // With the header name written out, a credential from eight characters counts.
    [`${AUTH_WORD}: ${"aB3dE5f" + "G7h"}`, "authorization header"],
    // A scheme after the header name is not the credential: the value after it is,
    // whether or not it is a Base64 pair.
    [`${AUTH_WORD}: ${BASIC_WORD} ${"aB3dE5f" + "G7h"}`, "authorization header"],
    [`${API_KEY}:\n  ${PAIR_VALUE}`, "credential pair"],
    [`${API_KEY} =\n"correct-horse-battery"`, "credential pair"],
    [`${API_KEY}: ${PAIR_VALUE}`, "credential pair"],
    [`the ${"pass" + "word"} = "correct-horse-battery"`, "credential pair"],
    // A refused candidate must not swallow a real one that starts inside it: the first
    // scheme word is followed by prose, the second by the token.
    [`${BEARER_WORD} ${BEARER_WORD.toLowerCase()} ${OPAQUE}`, "authorization header"],
  ];
  for (const [text, expected] of cases) {
    assert.deepEqual(classes(text), [expected], `scrubber on ${JSON.stringify(text)}`);
    assert.deepEqual(gateClasses(text), [expected], `gate on ${JSON.stringify(text)}`);
  }
});

test("the gate and the scrubber agree on multiline text: one scanning model", () => {
  // The same texts through both consumers, compared class for class. A consumer that
  // scanned line by line would miss a value on the line after its key while the other
  // found it; both scan whole text, so they agree.
  const texts = [
    `${API_KEY}:\n${PAIR_VALUE}`,
    `${AUTH_WORD}:\n${BEARER_WORD}\n${OPAQUE}`,
    `${PEM_HEAD}\nMIIEow\n`,
    `reach\n${IPV4}\nthen ${SSH_TARGET}`,
    `first line\n${PROBE_WIN}\n${PROBE_MAC}\n${host.home}/x`,
    `${URL_WITH_PASSWORD}\n${GH_TOKEN}`,
    "basic\nsetup and the bearer\nof news",
    `${API_KEY}:\nenvironment-variable`,
  ];
  for (const text of texts) {
    const scrubbed = [...new Set(classes(text))].sort();
    const gated = gateClasses(text).filter((name) => !GATE_ONLY.includes(name)).sort();
    assert.deepEqual(gated, scrubbed, `the consumers disagree on ${JSON.stringify(text)}`);
  }
});

// ---------------------------------------------------------------------- gate parity

test("the gate and the scrubber run one rule list, in both directions, rule for rule", () => {
  // The rule objects themselves: name, pattern source, flags and confirm check, in
  // claim order. A rule added to, dropped from or reshaped in either consumer alone
  // breaks the equality from that side.
  const shape = (rules: readonly { name: string; pattern: RegExp; confirm?: unknown }[]) =>
    rules.map((rule) => ({ name: rule.name, source: rule.pattern.source, flags: rule.pattern.flags, confirm: rule.confirm }));
  const canonical = shape(exportRules(host.home));
  assert.deepEqual(shape(scrubRules(host)), canonical, "the scrubber's rules are the export rules");
  assert.deepEqual(shape(sharedRules(host.home)), canonical, "the gate's shared rules are the export rules");
  assert.deepEqual(
    shape(gateRules(FACTS).filter((rule) => rule.shared)),
    canonical,
    "the gate runs every export rule as a shared rule, and no other",
  );

  // Every gate rule that is not shared is one of the gate's own identity words. A
  // secret shape slipped into the gate's own list fails here, from the gate's side.
  const own = gateRules(FACTS).filter((rule) => !rule.shared);
  assert.deepEqual(own, wordRules(FACTS));
  for (const rule of own) {
    assert.ok(GATE_ONLY.includes(rule.name), `the gate runs "${rule.name}", which the scrubber does not`);
    assert.equal(rule.confirm, undefined);
  }
});

test("every shared rule fires on its sample in both consumers, and no rule lacks a sample", () => {
  const samples: Record<string, string> = {
    "private key": PEM_HEAD,
    "api token": GH_TOKEN,
    "authorization header": BEARER_PROBE_FULL,
    "credential pair": `${API_KEY}: ${PAIR_VALUE}`,
    "url credentials": URL_WITHOUT_PASSWORD,
    "email or ssh target": SSH_TARGET,
    "ipv4 address": IPV4,
    "bot folder path": PROBE_SERVICE_BOT,
    "home directory": `${host.home}/x`,
    "windows home path": PROBE_WIN,
    "macOS home path": PROBE_MAC,
    "unix home path": PROBE_OTHER_UNIX,
  };
  const names = exportRules(host.home).map((rule) => rule.name);
  assert.deepEqual(Object.keys(samples).sort(), [...names].sort(), "a sample per rule, and a rule per sample");
  for (const name of names) {
    assert.deepEqual(classes(samples[name]!), [name], `the scrubber on the ${name} sample`);
    assert.deepEqual(gateClasses(samples[name]!), [name], `the gate on the ${name} sample`);
  }
});

// -------------------------------------------------------------------- scrubFieldsOf

test("scrubFieldsOf carries exactly the travelling fields of a real validated team, untrimmed", () => {
  const team = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    team: { name: "Scrub team", description: "A team built to be scrubbed." },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi", instructions: `  Plan, then dispatch; ${IPV4} is the staging box.  ` },
    members: [
      {
        name: "Builder",
        whenToUse: `  Writes the change and reports what it touched, using ${GH_TOKEN}.  `,
        notFor: "\tNever deploys to production.\n",
        instructions: `Keep notes under ${PROBE_MAC}.`,
        agent: "pi",
        writes: true,
      },
      { name: "Reviewer", whenToUse: "Reads the diff at a pinned commit and reports findings.", agent: "pi", writes: false },
    ],
  };
  const result = validateTeam(team);
  assert.ok(result.data !== undefined, `the team parsed: ${JSON.stringify(result.issues)}`);
  const data = result.data;

  const fields = scrubFieldsOf(data);
  // Every string the team carries, each once, with the text as the author wrote it:
  // the validator's data is untrimmed (amendment 58) and so is what the scrubber sees.
  assert.equal(new Set(fields.map((field) => field.path)).size, fields.length, "each field once");
  assert.deepEqual(Object.fromEntries(fields.map((field) => [field.path, field.text])), {
    "team.name": "Scrub team",
    "team.description": "A team built to be scrubbed.",
    "lead.name": "Lead",
    "lead.bot": "lead-bot",
    "lead.agent": "pi",
    "lead.instructions": team.lead.instructions,
    "members.0.name": "Builder",
    "members.0.whenToUse": team.members[0]!.whenToUse,
    "members.0.notFor": team.members[0]!.notFor,
    "members.0.instructions": team.members[0]!.instructions,
    "members.0.agent": "pi",
    "members.1.name": "Reviewer",
    "members.1.whenToUse": team.members[1]!.whenToUse,
    "members.1.agent": "pi",
  });

  // And the whole path, data to report, finds each planted value at its field.
  const report = scrubFields(fields, host);
  assert.deepEqual(
    report.findings.map((finding) => `${finding.path}:${finding.rule}`),
    ["lead.instructions:ipv4 address", "members.0.whenToUse:api token", "members.0.instructions:macOS home path"],
  );
  // The digest is of the untrimmed text, so trimming in a surface would stale it.
  assert.equal(report.findings[0]!.digest, fieldDigest(team.lead.instructions));
  assert.notEqual(report.findings[0]!.digest, fieldDigest(team.lead.instructions.trim()));
});

/** A zod schema node, read through the internal definition zod 4 exposes on every schema. */
type SchemaNode = { _zod: { def: Record<string, unknown> & { type: string } } };

/**
 * Every string leaf the team schema allows, as a dotted path with `0` for an array
 * element. Read from the schema itself, so a field added later is in this list
 * without anyone writing it here. A schema node of a kind this walk does not know
 * fails the test rather than hiding the fields under it.
 */
function stringLeaves(node: SchemaNode, path = "", out: string[] = [], words: string[] = []): string[] {
  const def = node._zod.def;
  const at = (key: string) => (path === "" ? key : `${path}.${key}`);
  switch (def.type) {
    case "object":
      for (const [key, child] of Object.entries(def["shape"] as Record<string, SchemaNode>)) stringLeaves(child, at(key), out, words);
      break;
    case "array":
      stringLeaves(def["element"] as SchemaNode, at("0"), out, words);
      break;
    case "optional":
    case "nullable":
    case "default":
      stringLeaves(def["innerType"] as SchemaNode, path, out, words);
      break;
    case "pipe":
      stringLeaves(def["in"] as SchemaNode, path, out, words);
      break;
    case "string":
      out.push(path);
      break;
    case "enum":
      words.push(path); // a fixed word: carried and scanned, but it cannot hold a secret
      break;
    case "number":
    case "boolean":
    case "literal":
    case "never":
      break; // no free text: a number, a flag, a fixed word, or a key that holds nothing
    default:
      throw new Error(`the field walk does not know a "${def.type}" schema node at ${path}; teach it before trusting it`);
  }
  return out;
}

/** A value for every key the schema allows, optional ones included, all clean. */
function sampleOf(node: SchemaNode): unknown {
  const def = node._zod.def;
  switch (def.type) {
    case "object": {
      const value: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(def["shape"] as Record<string, SchemaNode>)) {
        if (child._zod.def.type === "optional" && (child._zod.def["innerType"] as SchemaNode)._zod.def.type === "never") continue;
        value[key] = sampleOf(child);
      }
      return value;
    }
    case "array":
      return [sampleOf(def["element"] as SchemaNode)];
    case "optional":
    case "nullable":
    case "default":
      return sampleOf(def["innerType"] as SchemaNode);
    case "pipe":
      return sampleOf(def["in"] as SchemaNode);
    case "string":
      return "plain words";
    case "number":
      return 1;
    case "boolean":
      return true;
    case "enum":
      return Object.values(def["entries"] as Record<string, string>)[0];
    default:
      throw new Error(`no sample for a "${def.type}" schema node`);
  }
}

/** Set the value at a dotted path, numeric segments indexing arrays. */
function setAt(root: unknown, path: string, value: string): void {
  const segments = path.split(".");
  let node = root as Record<string, unknown>;
  for (const segment of segments.slice(0, -1)) node = node[segment] as Record<string, unknown>;
  node[segments.at(-1)!] = value;
}

test("a secret planted in any string field the team schema allows is reported at that field", () => {
  // Amendment 59: every travelling field is scrubbed. The fields come from the schema,
  // so a field added to the team shape is planted here too, and a scrubber walk that
  // misses it fails this test instead of letting the field travel unscanned.
  const words: string[] = [];
  const leaves = stringLeaves(teamFileSchema as unknown as SchemaNode, "", [], words);
  // The walk itself is sound: it reaches the nested and repeated free text.
  for (const expected of ["team.description", "lead.instructions", "members.0.whenToUse", "members.0.folders.0", "members.0.fallback.when", "fallbacks.0.when", "fallbacks.0.for.0"]) {
    assert.ok(leaves.includes(expected), `the schema walk missed ${expected}`);
  }
  assert.ok(leaves.length >= 30, `the schema walk found only ${leaves.length} string fields`);

  const clean = sampleOf(teamFileSchema as unknown as SchemaNode);
  assert.deepEqual(scrubFields(scrubFieldsOf(clean), host).summary(), [], "the clean sample is clean");
  assert.deepEqual(
    scrubFieldsOf(clean).map((field) => field.path).sort(),
    [...leaves, ...words].sort(),
    "the scrubber carries every string the team holds: the free text and the fixed words",
  );

  for (const leaf of leaves) {
    const team = structuredClone(clean);
    setAt(team, leaf, `see ${GH_TOKEN} here`);
    const findings = scrubFields(scrubFieldsOf(team), host).findings.map((finding) => `${finding.path}:${finding.rule}`);
    assert.deepEqual(findings, [`${leaf}:api token`], `a secret in ${leaf} must be reported there, and only there`);
  }
});

test("the shipped teams export clean, names, ids and all", () => {
  // Scrubbing every string must not make the plugin's own presets unexportable.
  for (const preset of PRESETS) {
    const fields = scrubFieldsOf(preset.team);
    assert.ok(fields.length > 20, `${preset.id} carries its strings`);
    assert.deepEqual(scrubFields(fields, host).summary(), [], `${preset.id} must export clean`);
  }
});

test("scrubFieldsOf skips absent fields and carries nothing else of the team", () => {
  assert.deepEqual(scrubFieldsOf({}), []);
  assert.deepEqual(scrubFieldsOf({ lead: {}, members: [{}] }), []);
  // A blank string is still a field: it is carried, and the scan skips it as clean.
  assert.deepEqual(scrubFieldsOf({ lead: { instructions: "" } }), [{ path: "lead.instructions", text: "" }]);
});

// ---------------------------------------------------------------------- acceptance

/** Accept every finding of a report, the way an owner clicking each line would. */
function acceptAll(report: ScrubReport): ScrubAcceptance[] {
  return report.findings.map(acceptFinding);
}

test("export is blocked until every finding is removed or accepted", () => {
  const report = scrubValue("lead.instructions", `${PEM_HEAD}\n${IPV4}`, host);
  assert.equal(exportAllowed(report), false);
  assert.equal(exportAllowed(report, []), false);
  assert.deepEqual(unresolved(report, []), report.findings);

  const [key, address] = report.findings;
  assert.ok(key !== undefined && address !== undefined);
  assert.equal(exportAllowed(report, acceptAll(report)), true);
  assert.deepEqual(unresolved(report, [acceptFinding(key)]), [address]);
});

test("an acceptance matches its field, its class and its text exactly, and nothing else", () => {
  const report = scrubFields(
    [
      { path: "lead.instructions", text: `reach ${IPV4} with ${GH_TOKEN}` },
      { path: "members.0.whenToUse", text: `token ${STRIPE_TOKEN}` },
      { path: "members.1.whenToUse", text: `token ${OPENAI_TOKEN}` },
    ],
    host,
  );
  assert.equal(report.findings.length, 4);
  const at = (path: string, rule: string) => report.findings.find((f) => f.path === path && f.rule === rule)!;
  const left = (accepted: ScrubAcceptance[]) => unresolved(report, accepted).map((f) => `${f.path}:${f.rule}`);

  // The wrong class on a path with a finding resolves nothing.
  const leadToken = acceptFinding(at("lead.instructions", "api token"));
  assert.equal(left([{ ...leadToken, rule: "email or ssh target" }]).length, 4);
  // One class on one field leaves the other class there and the class elsewhere.
  assert.deepEqual(left([leadToken]), ["lead.instructions:ipv4 address", "members.0.whenToUse:api token", "members.1.whenToUse:api token"]);
  // Another field's acceptance, moved to this path, carries that field's digest.
  assert.equal(left([{ ...acceptFinding(at("members.0.whenToUse", "api token")), path: "members.1.whenToUse" }]).length, 4);
  // An acceptance with the right field and class but no text bound to it is nothing.
  assert.equal(left([{ path: "lead.instructions", rule: "api token", digest: "" }]).length, 4);
  // Everything, each for its own text: the export opens.
  assert.equal(exportAllowed(report, acceptAll(report)), true);
});

test("editing an accepted field stales its acceptance, including pasting a second secret of the accepted class", () => {
  const original = `use ${GH_TOKEN} in the fixture`;
  const accepted = acceptAll(scrubValue("lead.instructions", original, host));
  assert.equal(exportAllowed(scrubValue("lead.instructions", original, host), accepted), true);

  // The same class pasted in a second time: the class is accepted, this text is not.
  const pasted = scrubValue("lead.instructions", `${original}, and ${STRIPE_TOKEN} for prod`, host);
  assert.deepEqual(pasted.summary(), ["lead.instructions: 2 api tokens"]);
  assert.equal(exportAllowed(pasted, accepted), false, "an acceptance cannot cover a secret added after it");

  // The accepted token swapped for a different one, same class, same count.
  const swapped = scrubValue("lead.instructions", original.replace(GH_TOKEN, STRIPE_TOKEN), host);
  assert.deepEqual(swapped.summary(), ["lead.instructions: 1 api token"]);
  assert.equal(exportAllowed(swapped, accepted), false, "an acceptance is about the text accepted, not the class");

  // Even a one-character edit elsewhere in the field asks again.
  assert.equal(exportAllowed(scrubValue("lead.instructions", `${original}.`, host), accepted), false);
});

test("reordering members cannot move an acceptance from one member's field to another's", () => {
  const first = { instructions: `use ${GH_TOKEN} for the demo` };
  const second = { instructions: `use ${STRIPE_TOKEN} in prod` };
  const before = scrubFields(scrubFieldsOf({ members: [first, second] }), host);
  // The owner accepts only the first member's demo token.
  const accepted = [acceptFinding(before.findings[0]!)];
  assert.equal(before.findings[0]!.path, "members.0.instructions");
  assert.deepEqual(unresolved(before, accepted).map((f) => f.path), ["members.1.instructions"]);

  // Swapped: the prod token now sits at members.0, where the acceptance's path points.
  const after = scrubFields(scrubFieldsOf({ members: [second, first] }), host);
  assert.deepEqual(
    unresolved(after, accepted).map((f) => f.path),
    ["members.0.instructions", "members.1.instructions"],
    "the prod token at the accepted path is not accepted, and the demo token moved away from its acceptance",
  );
});

test("the digest identifies the text without carrying it", () => {
  const text = `deploy with ${STRIPE_TOKEN}`;
  const report = scrubValue("lead.instructions", text, host);
  const digest = report.findings[0]!.digest;
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, fieldDigest(text));
  assert.notEqual(fieldDigest(text), fieldDigest(`${text} `));
  // Neither the digest nor anything else in the report holds any run of the secret.
  const rendered = JSON.stringify(report) + JSON.stringify(acceptAll(report));
  for (let at = 0; at + 8 <= STRIPE_TOKEN.length; at += 4) {
    assert.ok(!rendered.includes(STRIPE_TOKEN.slice(at, at + 8)), "the report carries part of the secret");
  }
});

test("the digest is SHA-256 of the domain-separated field text, at every padding boundary", () => {
  // A fixed vector pins the framing; node:crypto pins the algorithm across the block
  // and padding boundaries a hand-written SHA-256 gets wrong.
  assert.equal(fieldDigest("abc"), "67fc73cfa3436ede55c370c5b1d4e3df15f21f4add9f122f62733d6271afec95");
  const prefix = "agent-profiles scrub field v1\0";
  for (const length of [0, 1, 25, 26, 27, 34, 35, 90, 91, 200]) {
    const text = "e\u00e9\u2713".repeat(length).slice(0, length);
    assert.equal(fieldDigest(text), createHash("sha256").update(prefix + text, "utf8").digest("hex"), `length ${length}`);
  }
});

// ----------------------------------------------------------------------- summary

test("the summary says path, count and class, pluralised the way English words pluralise", () => {
  const report = scrubValue(
    "lead.instructions",
    `use ${IPV4} then ${IPV4_SINGLE_DIGIT}; fetch ${URL_WITH_PASSWORD} and ${URL_WITHOUT_PASSWORD}; commit ${AKIA} and ${GH_TOKEN}`,
    host,
  );
  const lines = report.summary();
  assert.ok(lines.includes("lead.instructions: 2 ipv4 addresses"), lines.join("|"));
  assert.ok(lines.includes("lead.instructions: 2 url credentials"), lines.join("|"));
  assert.ok(lines.includes("lead.instructions: 2 api tokens"), lines.join("|"));
  assert.deepEqual(scrubValue("lead.notFor", `reach ${IPV4}`, host).summary(), ["lead.notFor: 1 ipv4 address"]);
});

test("scrubValue scans a single string", () => {
  const report = scrubValue("name", AKIA, host);
  assert.deepEqual(report.findings, [{ path: "name", rule: "api token", count: 1, digest: fieldDigest(AKIA) }]);
});

// ------------------------------------------------------------------- protected roots

test("scrubbing and exporting never touch a real home, a bot folder or ~/.orca (S4 merge condition)", () => {
  // Scrubbing is pure string work: a report is built and consumed, and no Orca
  // root appears under either the temp home the harness runs in or anywhere the
  // harness places its stand-ins.
  const report = scrubFields([{ path: "lead", text: `commit ${GH_TOKEN}` }], host);
  assert.equal(report.findings.length, 1);
  assert.equal(exportAllowed(report, acceptAll(report)), true);

  const cli = fakeCli({});
  try {
    const listing = readdirSync(cli.dir).sort();
    assert.ok(listing.includes("orca-ide"));
    assert.ok(!JSON.stringify(listing).includes("bots"), "no bot folder appears in the harness");
    assert.ok(!existsSync(join(cli.home, ORCA_DOT)), "scrubbing created no Orca root under the temp home");
  } finally {
    cli.dispose();
  }
});
