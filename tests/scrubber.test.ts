// The export scrubber's tests (brief 140-146, S5): the report, the two tiers, the
// acceptance rules, the field walk, and the single shared set of credential formats.
//
// The properties that are generated rather than listed - P1 prose cannot block, P2
// every claimed format is caught, P5 the two consumers agree - are in
// `tests/scrubber-properties.test.ts`. This file holds P3 (one shared set, both
// directions), P4 (an acceptance is bound to its field's text and re-derives across
// contexts, and every travelling field is scanned), and the cases that fixed the contract.
//
// Every secret fixture is assembled at run time and never appears whole in this file,
// which is what lets it pass the gate it tests.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  acceptFinding,
  acceptPossible,
  exportAllowed,
  fieldDigest,
  hostFactRules,
  possibleRules,
  scrubFields,
  scrubFieldsOf,
  scrubRules,
  scrubValue,
  unresolved,
  type ScrubAcceptance,
  type ScrubReport,
} from "../src/shared/scrubber.ts";
import { chars, isJwt, isPlaceholder, matchRules, PLACEHOLDER_WORDS, SECRET_RULES, secretRule } from "../src/shared/secret-rules.ts";
import { botFolderLiteral, macHomeRe, unixHomeRe } from "../src/shared/locators.ts";
import { validateTeam, CURRENT_SCHEMA_VERSION, teamFileSchema } from "../src/shared/schema.ts";
import { PRESETS } from "../src/shared/presets.ts";
import { credentialRules, gateRules, locatorRules, scanText, wordRules, type HostFacts } from "../dev/privacy-gate.ts";
import { fakeCli } from "../dev/fake-cli.ts";

// The owner's home, assembled from code points: the file may not carry the path
// the rules exist to catch.
const UNIX_HOME = chars(47, 104, 111, 109, 101); // the unix home root
const MAC_HOME = chars(47, 85, 115, 101, 114, 115); // the macOS home root
const WIN_HOME = chars(67, 58, 92, 85, 115, 101, 114, 115); // the windows home root, backslash form
const host = { home: `${UNIX_HOME}/traveller` };

/** Invented facts for the gate, so its word rules name nothing real. */
const FACTS: HostFacts = { account: "zedwalker", host: "unused.invalid", home: host.home, models: ["testllm/one"] };

// ------------------------------------------------------------------ shape fixtures

const PEM_HEAD = "-----BEGIN RSA PR" + "IVATE KEY-----";
const AKIA = "AK" + "IA" + "QYH7EXAMPLEA1B2C";
const GH_SAMPLE = "ghp_" + "7x2mQ9vL4nR8tY3wE6uI1oP5aS9dF2gH4jK";
const STRIPE_SAMPLE = "sk_live_" + "AbCdEf1234567890AbCdEf12";
const OPENAI_SAMPLE = "sk-" + "MnbVcX2345678901abcdefGHIJ";
const SLACK_SAMPLE = "xoxb-" + "123456789012-abcdefghij";
const GOOGLE_SAMPLE = "AIza" + "SyD234567890abcdefghijKLMNopqrst123";
const JWT = "eyJ" + "hbGciOiJIUzI1NiJ9" + ".eyJ" + "zdWIiOiIxIn0" + ".c2lnbmF0dXJl";
const AT = chars(64);
const URL_USERPASS = "https:" + "//alice:sup3rs3cr3t" + AT + "git.example.com/team/repo";
const URL_USER_ONLY = "https:" + "//alice" + AT + "git.example.com/team/repo";
const SSH_TARGET = "deploy" + AT + "buildhost";
const IPV4 = ["10", "20", "30", "40"].join(".");
const IPV4_SINGLE_DIGIT = ["8", "8", "8", "8"].join(".");
const AUTH_WORD = chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110); // Authorization
const BEARER_WORD = chars(66, 101, 97, 114, 101, 114); // Bearer
const BASIC_WORD = chars(66, 97, 115, 105, 99); // Basic
const STRONG = "AbcDef1234" + "567890xyzW"; // twenty letters and digits, digits inside
const SHORT_BASIC = "dXNlcjpw" + "YXNz"; // user:pass
const KEY_WORD = chars(97, 112, 105, 95, 107, 101, 121); // api_key
const PASS_WORD = chars(112, 97, 115, 115, 119, 111, 114, 100); // password
const BOT_TAIL = chars(47, 46, 111, 114, 99, 97, 47, 98, 111, 116, 115, 47); // the bot folder, slash form
const WIN_BOT_TAIL = chars(92, 46, 111, 114, 99, 97, 92, 98, 111, 116, 115, 92); // the bot folder, backslash form
const ORCA_DOT = chars(46, 111, 114, 99, 97); // the Orca root folder's own name

const PROBE_OTHER_UNIX = `${UNIX_HOME}/tnolan/notes`;
const PROBE_MAC = `${MAC_HOME}/jamie/projects`;
const PROBE_WIN = `${WIN_HOME}\\jamie\\projects`;
const PROBE_MAC_BOT = `${MAC_HOME}/jamie${BOT_TAIL}ops/x.json`;
const PROBE_WIN_BOT = `${WIN_HOME}\\jamie${WIN_BOT_TAIL}ops`;
const PROBE_SERVICE_BOT = `${chars(47, 111, 112, 116, 47, 115, 118, 99)}${BOT_TAIL}ops/x.json`;

/** `tier:class` for each finding a report made for one value, in report order. */
function found(text: string): string[] {
  return scrubValue("lead.instructions", text, host).findings.map((finding) => `${finding.tier}:${finding.rule}`);
}

/** The classes the gate found for one text, deduplicated, in rule order. */
function gateClasses(text: string): string[] {
  const hits = new Set(scanText("x", text, gateRules(FACTS)).map((finding) => finding.rule));
  return gateRules(FACTS)
    .map((rule) => rule.name)
    .filter((name, at, all) => hits.has(name) && all.indexOf(name) === at);
}

// ------------------------------------------------------------------ the fourteen cases

test("the fourteen cases that fixed the contract behave as amendments 62 and 63 rule", () => {
  // Blocked by the rules this contract replaced, though nothing in them is secret.
  const innocent: [string, string[]][] = [
    ["Authorization: Required on every call.", []],
    ["Password: Required for production deploys.", []],
    ["The secret: TypeScript enforces every schema rule.", []],
    ["Run the sk-build-phase-2-runner verification step.", []],
    [`Version: ${["1", "4", "28", "0"].join(".")} is the minimum supported.`, ["possible:ipv4 address"]],
    [`Navigate to ${UNIX_HOME}/dashboard or ${UNIX_HOME}/settings in the UI.`, ["possible:unix home path"]],
  ];
  for (const [text, expected] of innocent) {
    const report = scrubValue("members.2.instructions", text, host);
    assert.deepEqual(report.findings.map((finding) => `${finding.tier}:${finding.rule}`), expected, JSON.stringify(text));
    // None of them blocks once the owner takes the one possible-tier action.
    assert.equal(exportAllowed(report, acceptPossible(report)), true, `${JSON.stringify(text)} is cleared by acceptPossible`);
  }
  assert.deepEqual(scrubValue("members.2.instructions", innocent[5]![0], host).summary(), ["members.2.instructions: 2 possible unix home paths"]);

  // Missed by the rules this contract replaced, though every one is a credential.
  const credentials: [string, string][] = [
    [`${PASS_WORD} = "correct.horse.123"`, "credential pair"],
    [`${KEY_WORD} = "my secret passphrase"`, "credential pair"],
    ["-----BEGIN PGP PRIV" + "ATE KEY BLOCK-----", "private key"],
    ["-----BEGIN PKCS8 PRIV" + "ATE KEY-----", "private key"],
    ["ASIA" + "QYH7EXAMPLEA1B2C", "api token"],
    ["glpat-" + "AbCdEf1234567890xyzw", "api token"],
    ["ghp_" + "ABCDEFGHIJK1LMNOPQRSTU", "api token"],
    [`${BEARER_WORD} ${"AbCd+EfGh/IjKl" + "MnOpQrStUvWx=="}`, "authorization header"],
  ];
  for (const [text, expected] of credentials) {
    const report = scrubValue("members.2.instructions", text, host);
    assert.deepEqual(report.findings.map((finding) => `${finding.tier}:${finding.rule}`), [`definite:${expected}`], JSON.stringify(text));
    // The possible-tier action never clears a definite finding.
    assert.equal(exportAllowed(report, acceptPossible(report)), false, `${JSON.stringify(text)} still blocks after acceptPossible`);
    // And the gate, which shares the format, blocks it too.
    assert.deepEqual(gateClasses(text), [expected], `the gate on ${JSON.stringify(text)}`);
  }
  // The control the round-4 review measured beside them is still caught.
  assert.deepEqual(found("sk-" + "AbCdEf12345678901234567890"), ["definite:api token"]);
});

test("the consultant's own probes are possible findings, and an unquoted short password is too", () => {
  assert.deepEqual(found(`Use the model pi${AT}vllm for drafts.`), ["possible:email or ssh target"]);
  assert.deepEqual(found(`git clone git${AT}github.com:org/repo.git`), ["possible:email or ssh target"]);
  // Amendment 63: a credential key, a colon and a token with a digit is possible, not definite.
  assert.deepEqual(found(`Use ${PASS_WORD}: Hunter2 only in tests.`), ["possible:credential value"]);
});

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

test("findings are reported by class, tier, field and count - never by value", () => {
  const fields = [
    { path: "lead.instructions", text: `paste ${PEM_HEAD} here` },
    { path: "members.0.whenToUse", text: `use ${AKIA} for aws` },
    { path: "members.1.notFor", text: `never commit ${GH_SAMPLE}` },
    { path: "members.1.whenToUse", text: `token ${STRIPE_SAMPLE}` },
    { path: "members.1.instructions", text: `token ${OPENAI_SAMPLE}` },
    { path: "members.2.instructions", text: `hook ${SLACK_SAMPLE} up` },
    { path: "members.2.whenToUse", text: `key ${GOOGLE_SAMPLE}` },
    { path: "members.2.notFor", text: `fetch ${URL_USERPASS}` },
    { path: "members.3.notFor", text: `send ${JWT} along` },
    { path: "members.3.instructions", text: `mail ${SSH_TARGET} first` },
    { path: "members.3.whenToUse", text: `reach ${IPV4} directly` },
  ];
  const report = scrubFields(fields, host);
  assert.deepEqual(
    report.findings.map((finding) => `${finding.path}:${finding.tier}:${finding.rule}:${finding.count}`),
    [
      "lead.instructions:definite:private key:1",
      "members.0.whenToUse:definite:api token:1",
      "members.1.notFor:definite:api token:1",
      "members.1.whenToUse:definite:api token:1",
      "members.1.instructions:definite:api token:1",
      "members.2.instructions:definite:api token:1",
      "members.2.whenToUse:definite:api token:1",
      // The password-bearing URL is url credentials, once: its userinfo is not also
      // url userinfo or an email address, because one span is one class.
      "members.2.notFor:definite:url credentials:1",
      "members.3.notFor:definite:json web token:1",
      "members.3.instructions:possible:email or ssh target:1",
      "members.3.whenToUse:possible:ipv4 address:1",
    ],
  );
  const rendered = JSON.stringify(report) + report.summary().join("\n");
  for (const secret of [PEM_HEAD, AKIA, GH_SAMPLE, STRIPE_SAMPLE, OPENAI_SAMPLE, SLACK_SAMPLE, GOOGLE_SAMPLE, URL_USERPASS, JWT, IPV4]) {
    assert.ok(!rendered.includes(secret.slice(0, 10)), `the report leaked ${secret.slice(0, 6)}...`);
  }
});

test("report.counts sums each class across every field, and only classes that matched", () => {
  const report = scrubFields(
    [
      { path: "lead.instructions", text: `${IPV4} and ${IPV4_SINGLE_DIGIT}, then ${GH_SAMPLE}` },
      { path: "members.0.whenToUse", text: `again ${IPV4}` },
      { path: "members.0.notFor", text: "nothing to see here" },
      { path: "members.1.instructions", text: `${STRIPE_SAMPLE} ${OPENAI_SAMPLE} ${AKIA}` },
    ],
    host,
  );
  assert.deepEqual(report.counts, { "ipv4 address": 3, "api token": 4 });
  const summed: Record<string, number> = {};
  for (const finding of report.findings) summed[finding.rule] = (summed[finding.rule] ?? 0) + finding.count;
  assert.deepEqual(report.counts, summed);
  assert.equal(report.clean, false);
});

test("the summary says path, count, tier and class, pluralised the way English words pluralise", () => {
  const report = scrubValue(
    "lead.instructions",
    `use ${IPV4} then ${IPV4_SINGLE_DIGIT}; fetch ${URL_USERPASS} and ${URL_USERPASS.replace("alice", "bob")}; commit ${AKIA} and ${GH_SAMPLE}; clone ${URL_USER_ONLY}`,
    host,
  );
  const lines = report.summary();
  assert.ok(lines.includes("lead.instructions: 2 possible ipv4 addresses"), lines.join("|"));
  assert.ok(lines.includes("lead.instructions: 2 url credentials"), lines.join("|"));
  assert.ok(lines.includes("lead.instructions: 2 api tokens"), lines.join("|"));
  assert.ok(lines.includes("lead.instructions: 1 possible url userinfo"), lines.join("|"));
  assert.deepEqual(scrubValue("lead.notFor", `reach ${IPV4}`, host).summary(), ["lead.notFor: 1 possible ipv4 address"]);
});

test("scrubValue scans a single string", () => {
  const report = scrubValue("name", AKIA, host);
  assert.deepEqual(report.findings, [{ path: "name", rule: "api token", tier: "definite", count: 1, digest: fieldDigest(AKIA) }]);
});

test("secretRule answers the named shared rule and refuses a name it does not have", () => {
  for (const rule of SECRET_RULES) assert.equal(secretRule(rule.name), rule);
  assert.throws(() => secretRule("no such class"), /no secret rule named "no such class"/);
  // A locator class is not a shared rule: each consumer builds its own.
  assert.throws(() => secretRule("ipv4 address"), /no secret rule named/);
  assert.throws(() => secretRule("home directory"), /no secret rule named/);
});

// --------------------------------------------------------------- tiers and claim order

test("definite claims first: a path, an email or a URL around a credential never hides it", () => {
  // P3 as the ruling states it, on the consultant's own falsifiers.
  assert.deepEqual(found(`${UNIX_HOME}/dashboard/${GH_SAMPLE}`), ["definite:api token"]);
  assert.deepEqual(found(`user${AT}${GH_SAMPLE}.example`), ["definite:api token"]);
  assert.deepEqual(found(`https://example.com/v1/${AKIA}?page=2`), ["definite:api token"]);
  assert.deepEqual(found(`${PASS_WORD}: ${GH_SAMPLE}`), ["definite:api token"], "a possible credential value never absorbs a token");
  // Reordering the scrubber's rules so a possible rule claims first would hide it.
  const possibleFirst = [...possibleRules(), ...SECRET_RULES];
  assert.deepEqual(
    matchRules(`${UNIX_HOME}/dashboard/${GH_SAMPLE}`, possibleFirst).map((match) => match.rule),
    ["issuer prefix"],
    "the order is what protects the token, so it is asserted, not assumed",
  );
  assert.deepEqual(
    matchRules(`${UNIX_HOME}/dashboard/${JWT}`, possibleFirst).map((match) => match.rule),
    ["unix home path"],
    "a path rule before SECRET_RULES would also hide a JWT",
  );
  assert.deepEqual(
    scrubRules(host).map((rule) => rule.tier),
    [...scrubRules(host).filter((rule) => rule.tier === "definite"), ...scrubRules(host).filter((rule) => rule.tier === "possible")].map((rule) => rule.tier),
    "every definite rule precedes every possible rule",
  );
});

test("the exact host facts are definite, and a short or generic name is not a fact", () => {
  const full = { home: host.home, hostName: "zz-buildbox-9", userName: "zedwalker" };
  assert.deepEqual(scrubValue("f", `${host.home}/projects/team`, full).findings.map((f) => `${f.tier}:${f.rule}`), ["definite:home directory"]);
  assert.deepEqual(scrubValue("f", "run it on zz-buildbox-9 tonight", full).findings.map((f) => `${f.tier}:${f.rule}`), ["definite:host name"]);
  assert.deepEqual(scrubValue("f", "ask Zedwalker first", full).findings.map((f) => `${f.tier}:${f.rule}`), ["definite:user name"]);
  assert.deepEqual(scrubValue("f", "the zedwalkers club", full).findings, [], "a name is matched whole");
  assert.deepEqual(hostFactRules({ home: "", hostName: "localhost", userName: "ab" }).map((rule) => rule.name), ["bot folder path"]);
  // A bot's own folder under any root is definite; the folder named alone is prose about the plugin.
  assert.deepEqual(found(PROBE_SERVICE_BOT), ["definite:bot folder path"]);
  assert.deepEqual(found(`${botFolderLiteral()}/someone-else`), ["definite:bot folder path"]);
  assert.deepEqual(found(`Install copies into ${botFolderLiteral()} for you.`), []);
});

test("one path is one class: a windows path is never also a macOS path, and an owner sees one line", () => {
  assert.deepEqual(found(PROBE_WIN), ["possible:windows home path"]);
  assert.deepEqual(found(PROBE_WIN.replace(/\\/g, "/")), ["possible:windows home path"], "the slash spelling too");
  assert.deepEqual(found(`${"D"}:${MAC_HOME}/jamie`), ["possible:windows home path"], "on any drive letter");
  assert.deepEqual(found(PROBE_MAC), ["possible:macOS home path"]);
  assert.deepEqual(found(PROBE_OTHER_UNIX), ["possible:unix home path"]);
  // The owner's home under the unix root is the owner's home, not also a unix path.
  assert.deepEqual(found(`${host.home}/projects/team`), ["definite:home directory"]);
  // A bot folder under any root is the bot folder, once.
  assert.deepEqual(found(`${host.home}${BOT_TAIL}ops`), ["definite:bot folder path"]);
  assert.deepEqual(found(PROBE_MAC_BOT), ["definite:bot folder path"]);
  assert.deepEqual(found(PROBE_WIN_BOT), ["definite:bot folder path"]);
  const report = scrubValue("members.0.instructions", `notes in ${PROBE_WIN}`, host);
  assert.deepEqual(report.summary(), ["members.0.instructions: 1 possible windows home path"]);
  assert.equal(exportAllowed(report, acceptPossible(report)), true);
});

test("the macOS and unix shapes alone never match a drive-rooted path", () => {
  for (const text of [PROBE_WIN, PROBE_WIN.replace(/\\/g, "/"), `${"d"}:${MAC_HOME}/jamie`, `C:${UNIX_HOME}/jamie`]) {
    assert.deepEqual(matchRules(text, [{ name: "mac", pattern: macHomeRe() }]), [], `macOS on ${JSON.stringify(text)}`);
    assert.deepEqual(matchRules(text, [{ name: "unix", pattern: unixHomeRe() }]), [], `unix on ${JSON.stringify(text)}`);
  }
  assert.equal(matchRules(`buildhost:${UNIX_HOME}/jamie/x`, [{ name: "unix", pattern: unixHomeRe() }]).length, 1);
});

// ------------------------------------------------- possible tier: recall only (amendment 67)

test("each possible rule reports its shape (recall only: no test asserts prose is silent under one)", () => {
  const samples: Record<string, string> = {
    "issuer prefix": "rk_live_internationalization",
    "credential value": `${KEY_WORD}: aK9f2Lm4p7Qr8s`,
    "url userinfo": URL_USER_ONLY,
    "email or ssh target": SSH_TARGET,
    "ipv4 address": IPV4,
    "windows home path": PROBE_WIN,
    "macOS home path": PROBE_MAC,
    "unix home path": PROBE_OTHER_UNIX,
  };
  assert.deepEqual(possibleRules().map((rule) => rule.name).sort(), Object.keys(samples).sort(), "a sample per possible rule");
  for (const [name, sample] of Object.entries(samples)) assert.deepEqual(found(sample), [`possible:${name}`], name);
  assert.ok(possibleRules().every((rule) => rule.tier === "possible"));
});

// -------------------------------------------- P3: one shared set, checked both directions

test("P3: the definite credential set and the shared set are one set, in the scrubber and in the gate", () => {
  // From the shared side: every shared rule object runs in both consumers, in order.
  const scrubberCredentials = scrubRules(host).filter((rule) => SECRET_RULES.includes(rule));
  assert.deepEqual(scrubberCredentials, [...SECRET_RULES], "the scrubber runs every shared rule object");
  assert.deepEqual(
    credentialRules().map((rule) => [rule.name, rule.pattern, rule.confirm]),
    SECRET_RULES.map((rule) => [rule.name, rule.pattern, rule.confirm]),
    "the gate's credential rules are the shared rule objects, one for one",
  );
  assert.deepEqual(
    gateRules(FACTS).filter((rule) => rule.kind === "credential").map((rule) => rule.pattern),
    SECRET_RULES.map((rule) => rule.pattern),
    "the gate runs every shared rule",
  );
  assert.ok(SECRET_RULES.every((rule) => rule.tier === "definite"), "every shared rule is definite");

  // From each consumer's side: every rule is a shared rule or one of that consumer's own,
  // named here. A credential added to one consumer only lands in neither list and fails.
  const scrubberOwn = ["bot folder path", "home directory", "host name", "user name", ...possibleRules().map((rule) => rule.name)];
  for (const rule of scrubRules({ ...host, hostName: "zz-buildbox-9", userName: "zedwalker" })) {
    assert.ok(SECRET_RULES.includes(rule) || scrubberOwn.includes(rule.name), `the scrubber runs "${rule.name}", which is neither shared nor its own`);
  }
  for (const rule of scrubRules(host).filter((each) => each.tier === "definite" && !SECRET_RULES.includes(each))) {
    assert.ok(["bot folder path", "home directory", "host name", "user name"].includes(rule.name), `"${rule.name}" blocks in the scrubber alone`);
  }
  const gateOwn = [...wordRules(FACTS), ...locatorRules(FACTS.home)];
  for (const rule of gateRules(FACTS)) {
    if (rule.kind === "credential") {
      assert.ok(SECRET_RULES.some((shared) => shared.pattern === rule.pattern), `the gate runs a credential "${rule.name}" that is not shared`);
    } else {
      assert.ok(gateOwn.some((own) => own.name === rule.name && own.pattern.source === rule.pattern.source), `the gate runs "${rule.name}", which is neither shared nor its own`);
    }
  }
  assert.deepEqual(
    locatorRules(FACTS.home).map((rule) => rule.name),
    ["bot folder path", "home directory", "windows home path", "macOS home path", "unix home path", "url userinfo", "email or ssh target", "ipv4 address"],
    "the gate's own locator set, named so a credential cannot hide in it",
  );
  assert.deepEqual(wordRules(FACTS).map((rule) => rule.name), ["bot name", "account name", "host name", "model id"]);
});

// ------------------------------------------------------- P4: acceptance, in one session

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
  // The possible-tier action clears the address and leaves the key.
  assert.deepEqual(unresolved(report, acceptPossible(report)), [key]);
});

test("acceptPossible accepts every possible finding, or one possible class, and never a definite one", () => {
  const report = scrubFields(
    [
      { path: "members.0.instructions", text: `reach ${IPV4} or ${SSH_TARGET}; commit ${GH_SAMPLE}` },
      { path: "members.1.instructions", text: `notes in ${PROBE_MAC}` },
    ],
    host,
  );
  const all = acceptPossible(report);
  assert.deepEqual(all.map((each) => `${each.path}:${each.rule}`), [
    "members.0.instructions:email or ssh target",
    "members.0.instructions:ipv4 address",
    "members.1.instructions:macOS home path",
  ]);
  assert.deepEqual(unresolved(report, all).map((f) => `${f.path}:${f.rule}`), ["members.0.instructions:api token"]);
  assert.deepEqual(acceptPossible(report, "ipv4 address").map((each) => each.rule), ["ipv4 address"]);
  assert.deepEqual(acceptPossible(report, "api token"), [], "a class filter cannot reach a definite finding");
});

test("an acceptance matches its field, its class and its text exactly, and nothing else", () => {
  const report = scrubFields(
    [
      { path: "lead.instructions", text: `reach ${IPV4} with ${GH_SAMPLE}` },
      { path: "members.0.whenToUse", text: `token ${STRIPE_SAMPLE}` },
      { path: "members.1.whenToUse", text: `token ${OPENAI_SAMPLE}` },
    ],
    host,
  );
  assert.equal(report.findings.length, 4);
  const at = (path: string, rule: string) => report.findings.find((f) => f.path === path && f.rule === rule)!;
  const left = (accepted: ScrubAcceptance[]) => unresolved(report, accepted).map((f) => `${f.path}:${f.rule}`);

  // Each acceptance below is granted by this session, so only its fields decide.
  const leadToken = at("lead.instructions", "api token");
  assert.equal(left([acceptFinding({ ...leadToken, rule: "email or ssh target" })]).length, 4, "the wrong class");
  assert.deepEqual(left([acceptFinding(leadToken)]), ["lead.instructions:ipv4 address", "members.0.whenToUse:api token", "members.1.whenToUse:api token"]);
  // P4: an acceptance replayed onto a different field carries the old field's digest.
  assert.equal(left([acceptFinding({ ...at("members.0.whenToUse", "api token"), path: "members.1.whenToUse" })]).length, 4, "replayed onto another field");
  assert.equal(left([acceptFinding({ ...leadToken, digest: "" })]).length, 4, "no text bound");
  assert.equal(exportAllowed(report, acceptAll(report)), true);
});

test("P4: editing a field after accepting it invalidates the acceptance, in both tiers", () => {
  const original = `use ${GH_SAMPLE} in the fixture, from ${IPV4}`;
  const accepted = acceptAll(scrubValue("lead.instructions", original, host));
  assert.equal(exportAllowed(scrubValue("lead.instructions", original, host), accepted), true);

  const pasted = scrubValue("lead.instructions", `${original}, and ${STRIPE_SAMPLE} for prod`, host);
  assert.deepEqual(pasted.summary(), ["lead.instructions: 2 api tokens", "lead.instructions: 1 possible ipv4 address"]);
  assert.equal(exportAllowed(pasted, accepted), false, "an acceptance cannot cover a secret added after it");
  assert.equal(unresolved(pasted, accepted).length, 2, "the possible acceptance went stale with the edit too");

  const swapped = scrubValue("lead.instructions", original.replace(GH_SAMPLE, STRIPE_SAMPLE), host);
  assert.equal(exportAllowed(swapped, accepted), false, "an acceptance is about the text accepted, not the class");
  assert.equal(exportAllowed(scrubValue("lead.instructions", `${original}.`, host), accepted), false, "a one-character edit asks again");
  // And acceptPossible on the stale report does not bring the definite one back.
  assert.equal(exportAllowed(pasted, [...accepted, ...acceptPossible(pasted)]), false);
});

test("P4: reordering members cannot move an acceptance from one member's field to another's", () => {
  const first = { instructions: `use ${GH_SAMPLE} for the demo` };
  const second = { instructions: `use ${STRIPE_SAMPLE} in prod` };
  const before = scrubFields(scrubFieldsOf({ members: [first, second] }), host);
  const accepted = [acceptFinding(before.findings[0]!)];
  assert.equal(before.findings[0]!.path, "members.0.instructions");
  assert.deepEqual(unresolved(before, accepted).map((f) => f.path), ["members.1.instructions"]);
  const after = scrubFields(scrubFieldsOf({ members: [second, first] }), host);
  assert.deepEqual(unresolved(after, accepted).map((f) => f.path), ["members.0.instructions", "members.1.instructions"]);
});

test("P4: an acceptance is re-derivable across contexts via structuredClone or JSON (amendment 74)", () => {
  const report = scrubValue("lead.instructions", `commit ${GH_SAMPLE} from ${IPV4}`, host);
  const granted = [...acceptAll(report), ...acceptPossible(report)];
  assert.equal(exportAllowed(report, granted), true, "the direct acceptances resolve the report");
  assert.ok(Object.isFrozen(granted[0]), "a granted acceptance cannot be edited onto another field");

  // Amendment 74: acceptances crossed from the panel to the worker over RPC must still resolve.
  const cloned = structuredClone(granted);
  assert.equal(exportAllowed(report, cloned), true, "a structuredClone round trip still resolves every finding");
  const jsonRoundTrip = JSON.parse(JSON.stringify(granted)) as ScrubAcceptance[];
  assert.deepEqual(jsonRoundTrip, granted.map((each) => ({ ...each })));
  assert.equal(exportAllowed(report, jsonRoundTrip), true, "a JSON round trip still resolves every finding");
  assert.equal(
    exportAllowed(report, report.findings.map((f) => ({ path: f.path, rule: f.rule, digest: f.digest }))),
    true,
    "a plain re-derived (path, rule, digest) tuple resolves the exact finding",
  );

  // Malformed acceptances (bad digest shape, wrong digest) resolve nothing.
  assert.equal(
    unresolved(report, report.findings.map((f) => ({ path: f.path, rule: f.rule, digest: "not-a-sha256" }))).length,
    2,
  );
  assert.equal(
    unresolved(report, report.findings.map((f) => ({ path: f.path, rule: f.rule, digest: "0".repeat(64) }))).length,
    2,
  );
});

test("the digest identifies the text without carrying it", () => {
  const text = `deploy with ${STRIPE_SAMPLE}`;
  const report = scrubValue("lead.instructions", text, host);
  const digest = report.findings[0]!.digest;
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, fieldDigest(text));
  assert.notEqual(fieldDigest(text), fieldDigest(`${text} `));
  const rendered = JSON.stringify(report) + JSON.stringify(acceptAll(report));
  for (let at = 0; at + 8 <= STRIPE_SAMPLE.length; at += 4) {
    assert.ok(!rendered.includes(STRIPE_SAMPLE.slice(at, at + 8)), "the report carries part of the secret");
  }
});

test("the digest is SHA-256 of the domain-separated field text, at every padding boundary", () => {
  assert.equal(fieldDigest("abc"), "67fc73cfa3436ede55c370c5b1d4e3df15f21f4add9f122f62733d6271afec95");
  const prefix = "agent-profiles scrub field v1\0";
  for (const length of [0, 1, 25, 26, 27, 34, 35, 90, 91, 200]) {
    const text = "e\u00e9\u2713".repeat(length).slice(0, length);
    assert.equal(fieldDigest(text), createHash("sha256").update(prefix + text, "utf8").digest("hex"), `length ${length}`);
  }
});

// -------------------------------------------- P4: every travelling field is scanned

test("scrubFieldsOf carries exactly the travelling fields of a real validated team, untrimmed", () => {
  const team = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    team: { name: "Scrub team", description: "A team built to be scrubbed." },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi", instructions: `  Plan, then dispatch; ${IPV4} is the staging box.  ` },
    members: [
      {
        name: "Builder",
        whenToUse: `  Writes the change and reports what it touched, using ${GH_SAMPLE}.  `,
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
  const fields = scrubFieldsOf(result.data);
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
  const report = scrubFields(fields, host);
  assert.deepEqual(
    report.findings.map((finding) => `${finding.path}:${finding.rule}`),
    ["lead.instructions:ipv4 address", "members.0.whenToUse:api token", "members.0.instructions:macOS home path"],
  );
  assert.equal(report.findings[0]!.digest, fieldDigest(team.lead.instructions));
  assert.notEqual(report.findings[0]!.digest, fieldDigest(team.lead.instructions.trim()));
});

test("scrubFieldsOf skips absent fields, carries nothing else, and walks a cycle once", () => {
  assert.deepEqual(scrubFieldsOf({}), []);
  assert.deepEqual(scrubFieldsOf({ lead: {}, members: [{}] }), []);
  assert.deepEqual(scrubFieldsOf({ lead: { instructions: "" } }), [{ path: "lead.instructions", text: "" }]);
  // An in-memory object that contains itself must not recurse without end, and its
  // strings are still carried once along each path that reaches them.
  const lead: Record<string, unknown> = { instructions: `commit ${GH_SAMPLE}` };
  lead["self"] = lead;
  const team = { lead, members: [lead] };
  const fields = scrubFieldsOf(team);
  assert.deepEqual(fields.map((field) => field.path), ["lead.instructions", "members.0.instructions"]);
  // A shared, acyclic object reached twice is carried at both paths.
  const shared = { when: "always" };
  assert.deepEqual(scrubFieldsOf({ a: shared, b: shared }).map((field) => field.path), ["a.when", "b.when"]);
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

test("P4: a secret planted in any string field the team schema allows is reported at that field", () => {
  // Amendment 59: every travelling field is scrubbed. The fields come from the schema,
  // so a field added to the team shape is planted here too.
  const words: string[] = [];
  const leaves = stringLeaves(teamFileSchema as unknown as SchemaNode, "", [], words);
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
    setAt(team, leaf, `see ${GH_SAMPLE} here`);
    const findings = scrubFields(scrubFieldsOf(team), host).findings.map((finding) => `${finding.path}:${finding.rule}`);
    assert.deepEqual(findings, [`${leaf}:api token`], `a secret in ${leaf} must be reported there, and only there`);
  }
});

test("the shipped teams export with no definite finding, names, ids and all", () => {
  for (const preset of PRESETS) {
    const fields = scrubFieldsOf(preset.team);
    assert.ok(fields.length > 20, `${preset.id} carries its strings`);
    assert.deepEqual(scrubFields(fields, host).summary(), [], `${preset.id} must export clean`);
  }
});

// ------------------------------------------------- both consumers, same credential text

test("credentials split from their key or scheme by a line break are caught by both consumers", () => {
  const cases: [string, string][] = [
    [`${AUTH_WORD}: ${BASIC_WORD} ${SHORT_BASIC}`, "authorization header"],
    [`send ${BASIC_WORD} ${SHORT_BASIC} upstream`, "authorization header"],
    [`${AUTH_WORD}:\n  ${BEARER_WORD} ${STRONG}`, "authorization header"],
    [`${BEARER_WORD}\n${STRONG}`, "authorization header"],
    [`${AUTH_WORD}: ${BASIC_WORD}\n${SHORT_BASIC}`, "authorization header"],
    [`${AUTH_WORD}: ${STRONG}`, "authorization header"],
    [`${KEY_WORD} =\n"correct-horse-battery"`, "credential pair"],
    [`the ${PASS_WORD}="correct horse battery"`, "credential pair"],
    [`${KEY_WORD}=aK9f2Lm4p7Qr8s`, "credential pair"],
    // A refused candidate must not swallow a real one that starts inside it.
    [`${BEARER_WORD} ${BEARER_WORD.toLowerCase()} ${STRONG}`, "authorization header"],
  ];
  for (const [text, expected] of cases) {
    assert.deepEqual(found(text), [`definite:${expected}`], `scrubber on ${JSON.stringify(text)}`);
    assert.deepEqual(gateClasses(text), [expected], `gate on ${JSON.stringify(text)}`);
  }
});

test("placeholders, empty values and words after a scheme are never definite", () => {
  for (const text of [
    `${KEY_WORD} = "YOUR_API_KEY"`,
    `${KEY_WORD} = "$API_KEY"`,
    `${KEY_WORD} = "\${API_KEY}"`,
    `${KEY_WORD} = "<your key>"`,
    `${KEY_WORD} = "***"`,
    `${KEY_WORD} = ""`,
    `${KEY_WORD}=12345`,
    `${KEY_WORD}=true`,
    `${KEY_WORD}=\${TOKEN}`,
    `https:${"//"}alice:\${PASSWORD}${AT}git.example.com`,
    `${BEARER_WORD} token`,
    `${BASIC_WORD} TypeScriptCompiler`,
    `${BASIC_WORD} Only`,
    `${BASIC_WORD} azov`,
    `${BASIC_WORD} dXNlcjo=`,
    `${BASIC_WORD} OnBhc3N3b3Jk`,
    // Amendment 72: placeholder prose stays clean of definite findings, while remaining visible as possible.
    `Reject configs that still say ${PASS_WORD}: "changeme" or ${KEY_WORD}: "default".`,
    `Pass --${chars(97, 112, 105, 45, 107, 101, 121)}=env or --${chars(116, 111, 107, 101, 110)}=optional when running the offline suite.`,
    `Migration note: replace https:${"//"}user:changeme${AT}registry.example.com with SSH`,
    `See ${PASS_WORD}=12345.`,
    // Amendment 73: issuer prefixes before English words or masks are not definite.
    "Use rk_live_internationalization only as a naming convention test.",
    "Use ghs_internationalization for testing.",
    "Use github_pat_counterrevolutionaries in prose.",
    "Use sk-ant-internationalization in prose.",
    "ghp_ABCDEFGHIJKLMNOPQRSTUV",
    // Non-JSON JWT-shaped fragments stay clean.
    "Inspect eyJa.eyJb.sig in the fixture.",
    // URL /?# stop: an @ after path, query or fragment is not authority userinfo.
    `https://example.com:8443/${AT}acme/pkg`,
  ]) {
    assert.deepEqual(found(text).filter((each) => each.startsWith("definite")), [], `definite on ${JSON.stringify(text)}`);
  }
});

test("spaced = in possibleRules, placeholders demoted to possible, and contract credential gaps (amendments 71-73)", () => {
  // Spaced = with a non-letter token fires possible:credential value; letters-only stays clean.
  assert.deepEqual(found(`${PASS_WORD} = Hunter2`), ["possible:credential value"]);
  assert.deepEqual(found(`${PASS_WORD} = correcthorse`), []);
  // Demoted placeholders remain visible in possible (never silently whitelisted).
  assert.deepEqual(found(`Reject configs that still say ${PASS_WORD}: "changeme" or ${KEY_WORD}: "default".`), ["possible:credential value"]);
  assert.deepEqual(found(`Pass --${chars(97, 112, 105, 45, 107, 101, 121)}=env or --${chars(116, 111, 107, 101, 110)}=optional when running the offline suite.`), ["possible:credential value"]);
  assert.deepEqual(found(`Migration note: replace https:${"//"}user:changeme${AT}registry.example.com with SSH`), ["possible:url userinfo"]);
  assert.deepEqual(found(`See ${PASS_WORD}=12345.`), ["possible:credential value"]);
  assert.deepEqual(found("Use rk_live_internationalization only as a naming convention test."), ["possible:issuer prefix"]);
  assert.deepEqual(found("Use ghs_internationalization for testing."), ["possible:issuer prefix"]);
  assert.deepEqual(found("Inspect eyJa.eyJb.sig in the fixture."), []);
  assert.deepEqual(found(`https://example.com:8443/${AT}acme/pkg`), []);

  // The newly closed credential gaps all block as definite.
  const gaps: [string, string][] = [
    [`ya29.c.${"b0AXv0zTP1234567890abcdef"}`, "api token"],
    [`ghs_12345_${"eyJhbGciOiJFUzI1NiJ9"}.${"eyJzdWIiOiIxIn0"}.aaaa`, "api token"],
    ["xapp-1-A0123456789-" + "1234567890123-abcdef1234567890", "api token"],
    ["xwfp-1-" + "AbCdEf1234567890abcd", "api token"],
    ["xoxe.xapp-1-A0123456789-" + "1234567890123-abcdef1234567890", "api token"],
    ["xoxe-1-" + "AbCdEf1234567890abcd", "api token"],
    ["sk_org_live_" + "AbCdEf1234567890AbCdEf12", "api token"],
    ["glrt-" + "AbCdEf1234567890xyzw", "api token"],
    ["gldt-" + "AbCdEf1234567890xyzw", "api token"],
    ["glcbt-123_" + "AbCdEf1234567890xyzw", "api token"],
    ["gljsrt-" + "AbCdEf1234567890xyzw", "api token"],
    ["ABIA" + "QYH7EXAMPLEA1B2C", "api token"],
    ["ACCA" + "QYH7EXAMPLEA1B2C", "api token"],
    ["AKIA" + "QYH7EXAMPLE1", "api token"],
    ["AKIA" + "QYH7EXAMPLEA1B2C3D4E5F6", "api token"],
    ["ghp-" + "7x2mQ9vL4nR8tY3wE6uI1oP5aS9dF2gH4jK", "api token"],
    ["glpat_" + "AbCdEf1234567890xyzw", "api token"],
    ["sk_proj_" + "AbCdEf1234567890AbCdEf12", "api token"],
    ["github-pat-" + "AbCdEf1234567890AbCdEf12", "api token"],
    ["-----begin rsa pr" + "ivate key-----", "private key"],
  ];
  for (const [sample, rule] of gaps) {
    assert.deepEqual(found(sample), [`definite:${rule}`], `scrubber on ${sample}`);
    assert.deepEqual(gateClasses(sample), [rule], `gate on ${sample}`);
  }
});

test("different rule kinds report together without hiding each other (amendments 78 and 78a)", () => {
  const withUser = { home: host.home, userName: "traveller", hostName: "zz-buildbox-9" };
  const gh = "ghp_" + "Ab1cDe2fGh3iJk4lMn5o";

  // Without userName in host facts, path + token findings match the path/credential cases.
  const homeOnlyProbes: readonly [string, readonly string[]][] = [
    [`logs live at ${host.home}/keys/today`, ["definite:home directory"]],
    [`logs live at ${host.home}/keys/${gh} today`, ["definite:api token", "definite:home directory"]],
    [`copy ${botFolderLiteral()}/ops/config out`, ["definite:bot folder path"]],
    [`copy ${botFolderLiteral()}/ops/${gh} out`, ["definite:api token", "definite:bot folder path"]],
    [`copy ${host.home}${BOT_TAIL}ops/${gh} out`, ["definite:api token", "definite:bot folder path"]],
  ];
  for (const [text, expected] of homeOnlyProbes) {
    const report = scrubValue("members.0.instructions", text, host);
    assert.deepEqual(report.findings.map((f) => `${f.tier}:${f.rule}`), expected, JSON.stringify(text));
    const tokenOnly = report.findings.filter((f) => f.rule === "api token").map(acceptFinding);
    assert.equal(exportAllowed(report, tokenOnly), false, `accepting only token leaves path finding unresolved on ${JSON.stringify(text)}`);
    assert.ok(unresolved(report, tokenOnly).some((f) => f.rule === "home directory" || f.rule === "bot folder path"));
  }

  // With userName inside the anchored root of home directory or bot folder path, all
  // distinct rule kinds (credential, locator, host-fact) report and must be accepted.
  const fullHostProbes: readonly [string, readonly string[]][] = [
    [`logs live at ${host.home}/keys/today`, ["definite:home directory", "definite:user name"]],
    [`logs live at ${host.home}/keys/${gh} today`, ["definite:api token", "definite:home directory", "definite:user name"]],
    [`copy ${botFolderLiteral()}/traveller/x out`, ["definite:bot folder path", "definite:user name"]],
    [`copy ${botFolderLiteral()}/ops/${gh} out`, ["definite:api token", "definite:bot folder path"]],
    [`copy ${host.home}${BOT_TAIL}ops/${gh} out`, ["definite:api token", "definite:bot folder path", "definite:user name"]],
  ];
  for (const [text, expected] of fullHostProbes) {
    const report = scrubValue("members.0.instructions", text, withUser);
    assert.deepEqual(report.findings.map((f) => `${f.tier}:${f.rule}`), expected, JSON.stringify(text));
    if (expected.includes("definite:user name")) {
      const withoutUser = report.findings.filter((f) => f.rule !== "user name").map(acceptFinding);
      assert.equal(exportAllowed(report, withoutUser), false, `leaving user name unaccepted blocks export on ${JSON.stringify(text)}`);
      assert.deepEqual(unresolved(report, withoutUser).map((f) => f.rule), ["user name"]);
    }
    assert.equal(exportAllowed(report, acceptAll(report)), true);
  }

  // host name inside an anchored home root is preserved beside home directory and api token.
  const hostInRoot = { home: `${UNIX_HOME}/zz-buildbox-9`, hostName: "zz-buildbox-9" };
  assert.deepEqual(
    scrubValue("f", `${UNIX_HOME}/zz-buildbox-9/keys/${gh}`, hostInRoot).findings.map((f) => `${f.tier}:${f.rule}`),
    ["definite:api token", "definite:home directory", "definite:host name"],
  );

  // Path tail containment never suppresses a distinct host fact, possible token prefix,
  // or a host fact embedded inside a credential frame, and host-fact words stay visible
  // alongside possible credential values and possible locators.
  assert.deepEqual(
    scrubValue("f", `${host.home}/keys/zz-buildbox-9`, withUser).findings.map((f) => `${f.tier}:${f.rule}`),
    ["definite:home directory", "definite:host name", "definite:user name"],
  );
  assert.deepEqual(
    scrubValue("f", `${host.home}/keys/rk_live_internationalization`, withUser).findings.map((f) => `${f.tier}:${f.rule}`),
    ["definite:home directory", "definite:user name", "possible:issuer prefix"],
  );
  assert.deepEqual(
    scrubValue("f", `https:${"//"}traveller:s3cretPass${AT}git.example.com/repo`, withUser).findings.map((f) => `${f.tier}:${f.rule}`),
    ["definite:url credentials", "definite:user name"],
  );
  assert.deepEqual(
    scrubValue("f", `${KEY_WORD}="${host.home}/secret.txt"`, withUser).findings.map((f) => `${f.tier}:${f.rule}`),
    ["definite:credential pair", "definite:home directory", "definite:user name"],
  );
  assert.deepEqual(
    scrubValue("f", `${KEY_WORD}: traveller1`, { home: host.home, userName: "traveller1" }).findings.map((f) => `${f.tier}:${f.rule}`),
    ["definite:user name", "possible:credential value"],
  );
  assert.deepEqual(
    scrubValue("f", `write to traveller${AT}corp.example.com`, withUser).findings.map((f) => `${f.tier}:${f.rule}`),
    ["definite:user name", "possible:email or ssh target"],
  );
});

test("PLACEHOLDER_WORDS matches D50, tightened placeholders stay definite when token-like, and surviving boundaries hold", () => {
  const doc = readFileSync(new URL("../dev-docs/decisions.md", import.meta.url), "utf8");
  const d50 = doc.slice(doc.indexOf("**D50"), doc.indexOf("**D20"));
  const listMatch = /or one of ([^.]+)\./.exec(d50);
  assert.ok(listMatch !== null, "D50 enumerates PLACEHOLDER_WORDS");
  const d50Words = [...listMatch[1]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
  assert.deepEqual([...PLACEHOLDER_WORDS].sort(), [...d50Words].sort(), "PLACEHOLDER_WORDS is pinned to D50");

  for (const word of PLACEHOLDER_WORDS) {
    assert.deepEqual(found(`${KEY_WORD} = "${word}"`), ["possible:credential value"], `listed placeholder ${word} demotes`);
  }
  // A non-listed 20-character value stays definite, catching unauthorized additions to PLACEHOLDER_WORDS.
  assert.deepEqual(found(`${KEY_WORD} = "correcthorsebattery9"`), ["definite:credential pair"]);
  assert.deepEqual(found(`${KEY_WORD} = "swordfish"`), ["definite:credential pair"]);

  // Tightened placeholder heuristics keep doc placeholders demoted while blocking numeric,
  // uppercase, and `your`-prefixed credentials.
  for (const demoted of [
    `${KEY_WORD} = "12345"`,
    `${KEY_WORD} = "1.4.286.0"`,
    `${KEY_WORD} = "TOKEN"`,
    `${KEY_WORD} = "API_KEY_2"`,
    `${KEY_WORD} = "your_api_key"`,
    `${KEY_WORD} = "Your-Token"`,
    `${KEY_WORD} = "yourToken"`,
  ]) {
    assert.deepEqual(found(demoted), ["possible:credential value"], `demoted placeholder ${JSON.stringify(demoted)}`);
  }
  for (const [text, expected] of [
    [`${KEY_WORD} = "12345678901234567890"`, "credential pair"],
    [`https:${"//"}ci:12345678901234567890${AT}host.example.com`, "url credentials"],
    [`${BEARER_WORD} 12345678901234567890`, "authorization header"],
    [`${KEY_WORD} = "SUPERSECRETTOKENVALUE"`, "credential pair"],
    [`${KEY_WORD} = "JBSWYDPEHPKPXP"`, "credential pair"],
    [`${KEY_WORD} = "PROD_KEY_A1B2C3D4"`, "credential pair"],
    [`${KEY_WORD} = "yOur7Qm3Zt7Lp5Vb8Nc1"`, "credential pair"],
    [`${BEARER_WORD} yOur7Qm3Zt7Lp5Vb8Nc1`, "authorization header"],
    [`${KEY_WORD} = "your-7Qm3Zt7Lp5Vb8Nc1"`, "credential pair"],
    [`${KEY_WORD} = "youra1b2c3d4e5f6g7h8"`, "credential pair"],
  ] as const) {
    assert.deepEqual(found(text), [`definite:${expected}`], `scrubber definite on ${JSON.stringify(text)}`);
    assert.deepEqual(gateClasses(text), [expected], `gate definite on ${JSON.stringify(text)}`);
  }

  // isJwt negative fixtures: missing `alg`, non-string `alg`, and JSON array header or claims.
  const b64u = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  const jwtNoAlg = `${b64u({ typ: "JWT" })}.${b64u({ sub: "1" })}.c2ln`;
  const jwtNumAlg = `${b64u({ alg: 123 })}.${b64u({ sub: "1" })}.c2ln`;
  const jwtArrayClaims = `${b64u({ alg: "HS256" })}.${b64u([1, 2])}.c2ln`;
  const jwtArrayHeader = `${b64u([{ alg: "HS256" }])}.${b64u({ sub: "1" })}.c2ln`;
  for (const invalid of [jwtNoAlg, jwtNumAlg, jwtArrayClaims, jwtArrayHeader]) {
    assert.equal(isJwt(invalid), false, `isJwt must reject ${invalid}`);
    assert.deepEqual(found(invalid), [], `scrubber clean on invalid JWT ${invalid}`);
    assert.deepEqual(gateClasses(invalid), [], `gate clean on invalid JWT ${invalid}`);
  }

  // Mask-run floor (8 repeated chars demoted, 7 repeated chars definite).
  assert.deepEqual(found("ghp_" + "xxxxxxxx1234567890ab"), ["possible:issuer prefix"]);
  assert.deepEqual(gateClasses("ghp_" + "xxxxxxxx1234567890ab"), []);
  assert.deepEqual(found("ghp_" + "xxxxxxx1234567890abc"), ["definite:api token"]);
  assert.deepEqual(gateClasses("ghp_" + "xxxxxxx1234567890abc"), ["api token"]);

  // Base64 Bearer floor (16-char canonical Base64 clean, 20-char canonical Base64 definite).
  const b64_16 = Buffer.from("ABCDEFGHIJK", "ascii").toString("base64");
  const b64_20 = Buffer.from("ABCDEFGHIJKLMN", "ascii").toString("base64");
  assert.equal(b64_16.length, 16);
  assert.equal(b64_20.length, 20);
  assert.deepEqual(found(`${BEARER_WORD} ${b64_16}`), []);
  assert.deepEqual(gateClasses(`${BEARER_WORD} ${b64_16}`), []);
  assert.deepEqual(found(`${BEARER_WORD} ${b64_20}`), ["definite:authorization header"]);
  assert.deepEqual(gateClasses(`${BEARER_WORD} ${b64_20}`), ["authorization header"]);

  // Empty-value guard in possible credential-value confirm when trailing punctuation strips to "".
  for (const empty of [`the ${PASS_WORD}: .`, `see ${KEY_WORD}: )`, `${KEY_WORD}=.`]) {
    assert.deepEqual(found(empty), [], `possible credential value must skip empty body on ${JSON.stringify(empty)}`);
  }
});

test("numeric placeholder ceiling holds at 8 digits vs 9, 12, and 20 digits in both consumers", () => {
  const eight = "12345678";
  const nine = "123456789";
  const twelve = "123456789012";
  const twenty = "12345678901234567890";

  // 8 digits (and dotted versions) stay placeholders across isPlaceholder, scrubber, and gate.
  assert.equal(isPlaceholder(eight), true);
  assert.equal(isPlaceholder("12345678901234.1"), true);
  assert.deepEqual(found(`${KEY_WORD} = "${eight}"`), ["possible:credential value"]);
  assert.deepEqual(gateClasses(`${KEY_WORD} = "${eight}"`), []);
  assert.deepEqual(found(`${KEY_WORD} = "12345678901234.1"`), ["possible:credential value"]);
  assert.deepEqual(gateClasses(`${KEY_WORD} = "12345678901234.1"`), []);
  assert.deepEqual(found(`https:${"//"}ci:${eight}${AT}host.example.com`), ["possible:url userinfo"]);
  assert.deepEqual(gateClasses(`https:${"//"}ci:${eight}${AT}host.example.com`), ["url userinfo"]);
  assert.deepEqual(found(`${BEARER_WORD} ${eight}`), []);
  assert.deepEqual(gateClasses(`${BEARER_WORD} ${eight}`), []);

  // 9, 12, and 20 digits stay definite (Bearer requires 20-char strong run, so 20 pins it).
  assert.equal(isPlaceholder(nine), false);
  assert.equal(isPlaceholder(twelve), false);
  assert.equal(isPlaceholder(twenty), false);
  for (const [text, expected] of [
    [`${KEY_WORD} = "${nine}"`, "credential pair"],
    [`${KEY_WORD} = "${twelve}"`, "credential pair"],
    [`${KEY_WORD} = "${twenty}"`, "credential pair"],
    [`https:${"//"}ci:${nine}${AT}host.example.com`, "url credentials"],
    [`https:${"//"}ci:${twenty}${AT}host.example.com`, "url credentials"],
    [`${BEARER_WORD} ${twenty}`, "authorization header"],
  ] as const) {
    assert.deepEqual(found(text), [`definite:${expected}`], `scrubber definite on ${JSON.stringify(text)}`);
    assert.deepEqual(gateClasses(text), [expected], `gate definite on ${JSON.stringify(text)}`);
  }
});

// ------------------------------------------------------------------- protected roots

test("scrubbing and exporting never touch a real home, a bot folder or ~/.orca (S4 merge condition)", () => {
  const report = scrubFields([{ path: "lead", text: `commit ${GH_SAMPLE}` }], host);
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
