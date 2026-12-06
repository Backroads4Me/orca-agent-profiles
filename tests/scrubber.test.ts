// The export scrubber's tests (brief 140-146, S4). Every secret fixture here is
// built by concatenation at runtime and never appears whole in this file, which is
// what lets it pass the gate it tests. The prose cases are load-bearing in the
// other direction: guidance a team actually contains must survive the scan, so an
// over-broad rule is a failure too.
//
// The rule set is shared with the privacy gate through `src/shared/secret-rules.ts`
// (D45). The parity test pins the two consumers against each other pattern-for-
// pattern, not just name-for-name: the round-1 review found that name-only pinning
// let the gate's copy of a pattern be rewritten while every suite stayed green.

import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { exportAllowed, scrubFields, scrubRules, scrubValue, unresolved } from "../src/shared/scrubber.ts";
import { botFolderLiteral, chars, pathShapeRules, SECRET_RULES } from "../src/shared/secret-rules.ts";
import { identityRules, SECRET_RULES as GATE_SECRET_RULES, type HostFacts } from "../dev/privacy-gate.ts";
import { fakeCli } from "../dev/fake-cli.ts";

// The owner's home, assembled from code points: the file may not carry the path
// the rules exist to catch.
const host = { home: chars(47, 104, 111, 109, 101, 47, 116, 114, 97, 118, 101, 108, 108, 101, 114) };

// ------------------------------------------------------------------ shape fixtures
// A single literal assembled at runtime: this file never contains the whole
// shape, so the privacy gate's scan (including its normalised fold) does not
// match its own test fixtures.

const PEM_HEAD = "-----BEGIN RSA PR" + "IVATE KEY-----";

const AKIA = "AK" + "IA" + "QYH7EXAMPLEA1B2C";
const GH_TOKEN = "ghp_" + "7x2mQ9vL4nR8tY3wE6uI1oP5aS9dF2gH4jK";
const AWS_TOKEN = "sk_live_" + "AbCdEf1234567890AbCdEf12";
const OPENAI_TOKEN = "sk-" + "MnbVcX2345678901abcdefGHIJ";
const SLACK_TOKEN = "xoxb-" + "123456789012-abcdefghij";
const GOOGLE_TOKEN = "AIza" + "SyD234567890abcdefghijKLMNopqrst12345";

// URL userinfo. Only the authority counts: a path that contains an at sign is a
// package spec, not a credential.
const URL_WITH_PASSWORD = "https:" + "//alice:sup3rs3cr3t" + chars(64) + "git.example.com/team/repo";
const URL_WITHOUT_PASSWORD = "https:" + "//alice" + chars(64) + "git.example.com/team/repo";
const URL_WITH_AT_IN_PATH = "https:" + "//registry.example.com/@acme/utils/-/utils-1.2.3.tgz";

// Email / ssh target. The host's first label must hold a letter, so a pinned
// package spec (a name, an at sign, a version) is not read as an address.
const SSH_TARGET = "deploy" + "@" + "buildhost";
const PINNED_PACKAGE = "acme-utils" + "@" + "2.1.0";

// IPv4, assembled: a dotted quad is an address shape.
const IPV4 = "10" + "." + "20" + "." + "30" + "." + "40";
const IPV4_SINGLE_DIGIT = "8" + "." + "8" + "." + "8" + "." + "8";
const IP_FRAGMENT = "1.2" + "." + "3";

// Authorization headers, in the three shapes the round-1 probe missed: the full
// header, the bare scheme, and Base64 Basic. The scheme words are assembled so
// this file's raw lines do not carry a header the gate would flag.
const AUTH_WORD = chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110); // Authorization
const BEARER_WORD = chars(66, 101, 97, 114, 101, 114); // Bearer
const BASIC_WORD = chars(66, 97, 115, 105, 99); // Basic
const BEARER_PROBE_FULL = `${AUTH_WORD}: ${BEARER_WORD} AbcDef1234567890xyz`;
const BEARER_PROBE_BARE = `${BEARER_WORD} AbcDef1234567890xyz`;
const BASIC_PROBE = `${AUTH_WORD}: ${BASIC_WORD} dXNlcjpwYXNzMTIzNDU2`;
// Prose a team actually contains: the same scheme words, followed by ordinary
// words, must stay clean.
const BEARER_PROSE = "The lead explains the bearer of the release notes and the basic setup in plain English.";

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
const PROBE_MAC_BOT = `${MAC_HOME}/jamie${BOT_TAIL}ops/x.json`;
const PROBE_WIN_BOT = `${WIN_HOME}\\jamie${WIN_BOT_TAIL}ops`;
const PROBE_SERVICE_BOT = `${chars(47, 111, 112, 116, 47, 115, 118, 99)}${BOT_TAIL}ops/x.json`;
const PROSE_PATHS = "The config lives under the home directory; the bot folder is documented in the handbook.";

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
  assert.deepEqual(report.summary(), []);
});

test("secret shapes are reported by class, field and count - never by value", () => {
  const fields = [
    { path: "lead.instructions", text: `paste ${PEM_HEAD} here` },
    { path: "members[0].whenToUse", text: `use ${AKIA} for aws` },
    { path: "members[1].notFor", text: `never commit ${GH_TOKEN}` },
    { path: "lead.whenToUse", text: `token ${AWS_TOKEN}` },
    { path: "lead.notFor", text: `token ${OPENAI_TOKEN}` },
    { path: "members[2].instructions", text: `hook ${SLACK_TOKEN} up` },
    { path: "members[2].whenToUse", text: `key ${GOOGLE_TOKEN}` },
    { path: "members[2].notFor", text: `fetch ${URL_WITH_PASSWORD}` },
    { path: "members[3].instructions", text: `mail ${SSH_TARGET} first` },
    { path: "members[3].whenToUse", text: `reach ${IPV4} directly` },
  ];
  const report = scrubFields(fields, host);
  const hits = (path: string, rule: string) => report.findings.some((f) => f.path === path && f.rule === rule);

  assert.ok(hits("lead.instructions", "private key"));
  assert.ok(hits("members[0].whenToUse", "api token"));
  assert.ok(hits("members[1].notFor", "api token"));
  assert.ok(hits("lead.whenToUse", "api token"));
  assert.ok(hits("lead.notFor", "api token"));
  assert.ok(hits("members[2].instructions", "api token"));
  assert.ok(hits("members[2].whenToUse", "api token"));
  assert.ok(hits("members[2].notFor", "url credentials"));
  assert.ok(hits("members[3].instructions", "email or ssh target"));
  assert.ok(hits("members[3].whenToUse", "ipv4 address"));
  // The password-bearing URL reads as userinfo and the userinfo also reads as an
  // address: both classes report, and neither silently replaces the other.
  assert.ok(hits("members[2].notFor", "email or ssh target"));
  assert.equal(report.findings.length, 11);

  // The report never carries the matched text: it is shown to a human and may be
  // logged, and an echo would make the scrubber itself the leak.
  const rendered = JSON.stringify(report) + report.summary().join("\n");
  for (const secret of [PEM_HEAD, AKIA, GH_TOKEN, AWS_TOKEN, OPENAI_TOKEN, SLACK_TOKEN, GOOGLE_TOKEN]) {
    assert.ok(!rendered.includes(secret.slice(0, 12)), `the report leaked ${secret.slice(0, 6)}...`);
  }
});

test("the shapes the round-1 probe proved the scrubber missed are reported", () => {
  // Each probe is a round-1 miss, run through the scrubber with only the
  // home fact supplied: a probe that finds nothing here is a leak this file
  // would ship.
  const probes: [string, string][] = [
    [BEARER_PROBE_FULL, "authorization header"],
    [BEARER_PROBE_BARE, "authorization header"],
    [BASIC_PROBE, "authorization header"],
    [PROBE_MAC_BOT, "bot folder path"],
    [PROBE_WIN_BOT, "bot folder path"],
    [PROBE_OTHER_UNIX, "unix home path"],
    [PROBE_SERVICE_BOT, "bot folder path"],
  ];
  for (const [probe, expected] of probes) {
    const report = scrubValue("lead.instructions", probe, host);
    assert.ok(
      report.findings.some((finding) => finding.rule === expected),
      `probe missed ${expected}: ${JSON.stringify(report.findings)}`,
    );
  }

  // The macOS and windows probes also name another account's home root, which is
  // its own class.
  assert.ok(
    scrubValue("lead.instructions", PROBE_MAC_BOT, host).findings.some((f) => f.rule === "macOS home path"),
    "the macOS home root must be reported too",
  );
  assert.ok(
    scrubValue("lead.instructions", PROBE_WIN_BOT, host).findings.some((f) => f.rule === "windows home path"),
    "the windows home root must be reported too",
  );
});

test("two token prefixes in one field count as two tokens", () => {
  const report = scrubValue("lead.instructions", `use ${AWS_TOKEN} and ${OPENAI_TOKEN}`, host);
  const token = report.findings.find((finding) => finding.rule === "api token");
  assert.equal(token?.count, 2);
});

test("the credential pair rule reports password and api key shapes", () => {
  const report = scrubValue(
    "lead.instructions",
    `the ${"password"} = "correct-horse-battery"\n${"api_key"}: 'aK9f-2Lm4p-7Qr8s'`,
    host,
  );
  assert.ok(
    report.findings.some((finding) => finding.rule === "credential pair"),
    `no credential pair: ${JSON.stringify(report.findings)}`,
  );
});

test("url userinfo counts, but a path with an at sign and a pinned package spec do not", () => {
  assert.ok(scrubValue("lead.whenToUse", URL_WITH_PASSWORD, host).findings.some((f) => f.rule === "url credentials"));
  assert.ok(scrubValue("lead.whenToUse", URL_WITHOUT_PASSWORD, host).findings.some((f) => f.rule === "url credentials"));
  // Only the authority carries a credential: an at sign after the first slash
  // belongs to the path, as in a registry URL for a scoped package.
  assert.ok(scrubValue("lead.whenToUse", URL_WITH_AT_IN_PATH, host).clean);
  // A host label of only digits is a version, not a domain: a pinned package
  // spec is not an address.
  assert.ok(scrubValue("lead.notFor", `pin ${PINNED_PACKAGE}`, host).clean);
});

test("a dotted quad is an address, an incomplete one is a version", () => {
  assert.ok(scrubValue("f", `reach ${IPV4}`, host).findings.some((f) => f.rule === "ipv4 address"));
  // Single-digit octets must match too: narrowing the octet width would miss a
  // real address like Google's public resolver.
  assert.ok(scrubValue("f", `reach ${IPV4_SINGLE_DIGIT}`, host).findings.some((f) => f.rule === "ipv4 address"));
  assert.ok(scrubValue("f", `released ${IP_FRAGMENT}`, host).clean);
});

test("home-directory paths are reported, the owner's own and any other account's", () => {
  // The owner's home, in its own spelling.
  assert.equal(
    scrubValue("m.instructions", `the team lives at ${host.home}/projects/team`, host).findings.find(
      (f) => f.rule === "home directory",
    )?.rule,
    "home directory",
  );
  // Another account on the same machine: a path under the unix home root names
  // somebody's home without naming the account first.
  assert.ok(scrubValue("m.notFor", PROBE_OTHER_UNIX, host).findings.some((f) => f.rule === "unix home path"));
  // The generic roots catch foreign machines whatever the account is.
  assert.ok(scrubValue("m.notFor", `${MAC_HOME}/jamie/projects`, host).findings.some((f) => f.rule === "macOS home path"));
  assert.ok(
    scrubValue("m.notFor", `${WIN_HOME}\\jamie\\projects`, host).findings.some((f) => f.rule === "windows home path"),
  );
});

test("bot-folder paths are reported under any root and in any spelling", () => {
  for (const probe of [
    `${botFolderLiteral()}/someone-else`,
    `${host.home}${BOT_TAIL}ops`,
    PROBE_MAC_BOT,
    PROBE_WIN_BOT,
    PROBE_SERVICE_BOT,
  ]) {
    assert.ok(
      scrubValue("m.whenToUse", probe, host).findings.some((f) => f.rule === "bot folder path"),
      `bot folder not reported: ${JSON.stringify(probe)}`,
    );
  }
});

test("ordinary team prose survives every rule", () => {
  // These are near-misses for every class, written the way the team files
  // actually phrase guidance.
  const report = scrubFields(
    [
      { path: "lead.instructions", text: "The Engineer implements on the pi agent, reviews with the claude agent." },
      { path: "lead.whenToUse", text: "Use for testllm/one and testllm/two work; skipEmptyWhenToUse must stay." },
      { path: "lead.notFor", text: `released ${IP_FRAGMENT} and changelog ${IP_FRAGMENT} are fine` },
      {
        path: "members[0].instructions",
        text: `docs.example.com has the guide; my-app/api/key names the env var; pin ${PINNED_PACKAGE}`,
      },
      { path: "members[0].whenToUse", text: BEARER_PROSE },
      { path: "members[0].notFor", text: PROSE_PATHS },
    ],
    host,
  );
  assert.deepEqual(report.findings, [], `prose flagged: ${JSON.stringify(report.findings)}`);
  assert.equal(report.clean, true);
});

test("the summary says path, count and class, pluralised the way English words pluralise", () => {
  const report = scrubValue(
    "lead.instructions",
    `use ${IPV4} then ${IPV4_SINGLE_DIGIT}; fetch ${URL_WITH_PASSWORD} and ${URL_WITHOUT_PASSWORD}; commit ${AKIA} and ${GH_TOKEN}`,
    host,
  );
  const lines = report.summary();
  assert.ok(lines.some((line) => line.includes("2 ipv4 addresses")), lines.join("|"));
  assert.ok(lines.some((line) => line.includes("2 url credentials")), lines.join("|"));
  assert.ok(lines.some((line) => line.includes("2 api tokens")), lines.join("|"));
  const single = scrubValue("lead.notFor", `reach ${IPV4}`, host).summary();
  assert.ok(single.some((line) => line.includes("1 ipv4 address") && !line.includes("addresss")), single.join("|"));
});

test("scrubValue scans a single string", () => {
  const report = scrubValue("name", AKIA, host);
  assert.deepEqual(report.findings, [{ path: "name", rule: "api token", count: 1 }]);
});

// ---------------------------------------------------------------------- gate parity

test("the gate and the scrubber run the same rules, pattern-for-pattern, not just name-for-name", () => {
  // Names are the contract; patterns are pinned too, at their source and flags.
  // A rule shape may not drift in one consumer while both suites stay green.
  const facts: HostFacts = { account: "traveller", host: "unused.invalid", home: host.home, models: ["testllm/one"] };
  const gateByName = new Map([...identityRules(facts), ...GATE_SECRET_RULES].map((rule) => [rule.name, rule]));
  const scrubByName = new Map(scrubRules(host).map((rule) => [rule.name, rule]));

  for (const rule of [...SECRET_RULES, ...pathShapeRules(host.home)]) {
    const gate = gateByName.get(rule.name);
    assert.ok(gate !== undefined, `the gate has no rule named "${rule.name}"`);
    assert.equal(gate.pattern.source, rule.pattern.source, `the gate's "${rule.name}" pattern drifted`);
    assert.equal(gate.pattern.flags, rule.pattern.flags, `the gate's "${rule.name}" flags drifted`);

    const scrub = scrubByName.get(rule.name);
    assert.ok(scrub !== undefined, `the scrubber has no rule named "${rule.name}"`);
    assert.equal(scrub.pattern.source, rule.pattern.source, `the scrubber's "${rule.name}" pattern drifted`);
    assert.equal(scrub.pattern.flags, rule.pattern.flags, `the scrubber's "${rule.name}" flags drifted`);
  }

  // Everything the scrubber runs must exist on the gate too, so an export can
  // never pass a weaker set than the committed tree.
  for (const rule of scrubRules(host)) {
    assert.ok(gateByName.has(rule.name), `the gate is missing the scrubber's "${rule.name}" rule`);
  }
});

// ---------------------------------------------------------------------- acceptance

test("export is blocked until every finding is removed or accepted", () => {
  const report = scrubValue("lead.instructions", `${PEM_HEAD}\n${IPV4}`, host);
  assert.equal(exportAllowed(report), false);
  assert.equal(exportAllowed(report, []), false);
  assert.deepEqual(unresolved(report, []), report.findings);

  assert.equal(
    exportAllowed(report, [
      { path: "lead.instructions", rule: "private key" },
      { path: "lead.instructions", rule: "ipv4 address" },
    ]),
    true,
  );
  assert.deepEqual(unresolved(report, [{ path: "lead.instructions", rule: "private key" }]), [
    { path: "lead.instructions", rule: "ipv4 address", count: 1 },
  ]);
});

test("an acceptance matches the field and the class it names, exactly, and nothing else", () => {
  const report = scrubFields(
    [
      // Two classes on one field: an acceptance must name the right one.
      { path: "lead.instructions", text: `reach ${IPV4} with ${GH_TOKEN}` },
      // The same class on two same-named fields: accepting one must leave the
      // other, or one click on one member would silence another member's token.
      { path: "members[0].whenToUse", text: `token ${AWS_TOKEN}` },
      { path: "members[1].whenToUse", text: `token ${OPENAI_TOKEN}` },
    ],
    host,
  );
  assert.equal(report.findings.length, 4);

  // The wrong class on a path that does have a finding resolves nothing: the
  // owner accepting an "email or ssh target" there has not spoken about the
  // token at all.
  assert.deepEqual(
    unresolved(report, [{ path: "lead.instructions", rule: "email or ssh target" }]).map((f) => `${f.path}:${f.rule}`),
    [
      "lead.instructions:api token",
      "lead.instructions:ipv4 address",
      "members[0].whenToUse:api token",
      "members[1].whenToUse:api token",
    ],
  );

  // Accepting one class on one field leaves the other class on the same field
  // and the same class on the other field.
  assert.deepEqual(
    unresolved(report, [{ path: "lead.instructions", rule: "api token" }]).map((f) => `${f.path}:${f.rule}`),
    ["lead.instructions:ipv4 address", "members[0].whenToUse:api token", "members[1].whenToUse:api token"],
  );

  // An acceptance on one member's field does not cover the same class on the
  // other member's same-named field.
  assert.deepEqual(
    unresolved(report, [{ path: "members[0].whenToUse", rule: "api token" }]).map((f) => `${f.path}:${f.rule}`),
    ["lead.instructions:api token", "lead.instructions:ipv4 address", "members[1].whenToUse:api token"],
  );

  // Everything named, on the right fields and classes: the export opens.
  assert.equal(
    exportAllowed(report, [
      { path: "lead.instructions", rule: "api token" },
      { path: "lead.instructions", rule: "ipv4 address" },
      { path: "members[0].whenToUse", rule: "api token" },
      { path: "members[1].whenToUse", rule: "api token" },
    ]),
    true,
  );
});

// ------------------------------------------------------------------- protected roots

test("scrubbing and exporting never touch a real home, a bot folder or ~/.orca (S4 merge condition)", () => {
  // Scrubbing is pure string work: a report is built and consumed, and no Orca
  // root appears under either the temp home the harness runs in or anywhere the
  // harness places its stand-ins.
  const report = scrubFields([{ path: "lead", text: `commit ${GH_TOKEN}` }], host);
  assert.equal(report.findings.length, 1);
  assert.equal(exportAllowed(report, [{ path: "lead", rule: "api token" }]), true);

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
