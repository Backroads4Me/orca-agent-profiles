// The export scrubber's tests: every class at brief 140-146 matched with a count,
// the report contract (class and count, never the value), the refusal until every
// match is removed or accepted, and the near-misses that must survive - sentences
// naming an agent, a model tier or a role are the team's prose, not secrets.
//
// The rule set is shared with the privacy gate through `src/shared/secret-rules.ts`;
// the last tests here pin the two consumers against each other so a future edit
// cannot give them divergent shapes.
//
// Forbidden fixtures are assembled with `chars`, the same way the gate's own tests
// build theirs, so this file never carries a literal the gate would flag.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  exportAllowed,
  scrubFields,
  scrubFieldsOf,
  scrubRules,
  scrubValue,
  unresolved,
} from "../src/shared/scrubber.ts";
import { chars, secretRule, SECRET_RULES, botFolderLiteral, pathRe } from "../src/shared/secret-rules.ts";
import { SECRET_RULES as GATE_SECRET_RULES } from "../dev/privacy-gate.ts";

/** A home directory for the injected host, assembled so the gate accepts it here. */
const HOME = `${chars(47, 104, 109, 101)}/author`;
const HOST = { home: HOME };

const PEM_BLOCK = `${chars(45, 45, 45, 45, 45)}BEGIN ${chars(82, 83, 65)} PRIVATE KEY${chars(45, 45, 45, 45, 45)}\nTWFpbgAtS2V5\n${chars(45, 45, 45, 45, 45)}END ${chars(82, 83, 65)} PRIVATE KEY${chars(45, 45, 45, 45, 45)}`;
const TOKEN = `sk-${"T".repeat(4)}okenValue0123456789`; // an api-token-shaped string
const AT = chars(64);

// ---------------------------------------------------------------- classes report with counts

test("a PEM block is reported by class and count, and the report never carries the value", () => {
  const report = scrubValue("lead.instructions", `Before you start, load ${PEM_BLOCK}`, HOST);
  assert.equal(report.clean, false);
  assert.deepEqual(report.findings, [{ path: "lead.instructions", rule: "private key", count: 1 }]);
  assert.deepEqual(report.counts, { "private key": 1 });
  // The report is the leak path: the key body appears nowhere in it.
  const lines = report.summary();
  assert.ok(!lines.some((line) => line.includes("TWFpbgAtS2V5") || line.includes("BEGIN")));
});

test("two token prefixes in one field count as two matches of one class", () => {
  const other = `gh${chars(112, 95)}${"g".repeat(20)}ithub`; // a github-token-shaped string
  const report = scrubValue("members.0.instructions", `${TOKEN} and ${other}`, HOST);
  assert.deepEqual(report.findings, [{ path: "members.0.instructions", rule: "api token", count: 2 }]);
});

test("a key=value secret is reported as a credential pair", () => {
  // The keyword is assembled so this file does not carry a credential pair itself.
  const pair = `${chars(115, 101, 99, 114, 101, 116)}: Ab${chars(48)}1cDefGhiJkl`;
  const report = scrubValue("members.1.whenToUse", `rotate the ${pair} monthly`, HOST);
  assert.deepEqual(report.findings, [{ path: "members.1.whenToUse", rule: "credential pair", count: 1 }]);
});

test("URL userinfo is reported, and a bare https URL with no credentials is not", () => {
  const leaked = `sync from https://deploy:hunter2x${AT}internal${chars(46)}example${chars(46)}repo`;
  const clean = `docs at https://internal.example/repo/status`;
  // The userinfo is reported; the password half also reads as an address, so the
  // email rule counts it too. Which classes fire is pinned; hiding one behind the
  // other would understate what the export carries.
  const found = scrubValue("f", leaked, HOST).findings.map((finding) => finding.rule).sort();
  assert.deepEqual(found, ["email or ssh target", "url credentials"]);
  assert.equal(scrubValue("f", clean, HOST).clean, true);
});

test("emails and ssh targets are reported; a pinned package spec and a path segment are not", () => {
  const email = `ping ops at team-lead${AT}build.example.com`;
  const ssh = `copy to deploy${AT}nuc-box first`;
  const pkg = `use esbuild${AT}0.28.2 here`;
  const pathSegment = `https://registry.example.com/${chars(64)}scoped/pkg`;
  assert.deepEqual(scrubValue("f", email, HOST).findings, [{ path: "f", rule: "email or ssh target", count: 1 }]);
  assert.deepEqual(scrubValue("f", ssh, HOST).findings, [{ path: "f", rule: "email or ssh target", count: 1 }]);
  assert.equal(scrubValue("f", pkg, HOST).clean, true, "a pinned package spec is not an address");
  assert.equal(scrubValue("f", pathSegment, HOST).clean, true, "an at sign after the authority is not userinfo");
});

test("an IPv4 address is reported, and version numbers are not", () => {
  const ip = `point it at ${["10", "20", "30", "40"].join(chars(46))} first`;
  const versions = "released 1.2.3, patched 10.20.30 later";
  assert.deepEqual(scrubValue("f", ip, HOST).findings, [{ path: "f", rule: "ipv4 address", count: 1 }]);
  assert.equal(scrubValue("f", versions, HOST).clean, true);
});

test("home-directory paths are reported, and relative or unrelated paths are not", () => {
  const homePath = `start in ${HOME}/worktrees and read ${HOME}/.profile`;
  const relative = "start in worktrees and read the profile";
  assert.deepEqual(scrubValue("f", homePath, HOST).findings, [{ path: "f", rule: "home path", count: 2 }]);
  assert.equal(scrubValue("f", relative, HOST).clean, true);
});

test("bot-folder paths are reported by that class, in any spelling", () => {
  const botFolder = `the team lives at ${botFolderLiteral()}/someone-else`;
  const backspelled = `the team lives at ${botFolderLiteral().replace(/\//g, "\\")}/someone-else`;
  assert.deepEqual(scrubValue("f", botFolder, HOST).findings, [{ path: "f", rule: "bot folder path", count: 1 }]);
  assert.deepEqual(scrubValue("f", backspelled, HOST).findings, [{ path: "f", rule: "bot folder path", count: 1 }]);
});

// ---------------------------------------------------------------- the prose survives

test("sentences naming an agent, a model tier or a role survive every rule", () => {
  const prose = [
    "The Engineer implements on the pi agent with the local tier at medium effort.",
    "The Reviewer checks the pinned commit on the antigravity agent at xhigh.",
    "Consult the Consultant only for high-stakes ties; the Analyst triages logs on the hosted tier.",
    "Claude members run with the agent default model; the Verifier runs builds and browser checks.",
  ].join(" ");
  const report = scrubValue("lead.instructions", prose, HOST);
  assert.deepEqual(report.findings, [], `guidance prose must survive the scrubber: ${JSON.stringify(report.summary())}`);
  assert.equal(exportAllowed(report), true, "clean prose exports without acceptance");
});

test("the near-miss that only differs in a secret-shaped piece is caught, proving the prose test has teeth", () => {
  // Same sentence shape as the prose test, one word swapped for a secret.
  const leaked = `The Engineer implements with ${TOKEN} stored in the prompt.`;
  assert.equal(scrubValue("lead.instructions", leaked, HOST).clean, false);
});

// ---------------------------------------------------------------- refusal until resolved

test("export refuses while any match is open and allows once every class is accepted", () => {
  const report = scrubFields(
    [
      { path: "lead.instructions", text: `token ${TOKEN} here` },
      { path: "members.0.whenToUse", text: `mail ${"ops"}${AT}corp.example` },
    ],
    HOST,
  );
  assert.equal(report.findings.length, 2);
  assert.deepEqual(unresolved(report), report.findings, "nothing is accepted yet");
  assert.equal(exportAllowed(report), false);

  // Accepting one class still blocks on the other.
  const half = exportAllowed(report, [{ path: "lead.instructions", rule: "api token" }]);
  assert.equal(half, false);
  assert.deepEqual(unresolved(report, [{ path: "lead.instructions", rule: "api token" }]), [
    { path: "members.0.whenToUse", rule: "email or ssh target", count: 1 },
  ]);

  // Accepting both opens the gate; removing the strings instead does the same.
  assert.equal(
    exportAllowed(report, [
      { path: "lead.instructions", rule: "api token" },
      { path: "members.0.whenToUse", rule: "email or ssh target" },
    ]),
    true,
  );
  const edited = scrubFields([{ path: "lead.instructions", text: "token here" }], HOST);
  assert.equal(exportAllowed(edited), true, "a removed match needs no acceptance at all");
});

test("counts add across fields, and each field keeps its own line in the summary", () => {
  const report = scrubFields(
    [
      { path: "lead.instructions", text: `${TOKEN} and ${TOKEN}` },
      { path: "members.2.notFor", text: `see ${["192", "168", "1", "7"].join(chars(46))}` },
    ],
    HOST,
  );
  assert.deepEqual(report.counts, { "api token": 2, "ipv4 address": 1 });
  assert.deepEqual(report.summary(), ["lead.instructions: 2 api tokens", "members.2.notFor: 1 ipv4 address"]);
});

// ---------------------------------------------------------------- which fields are scanned

test("the scanned fields are the lead's instructions and each member's instructions, whenToUse and notFor", () => {
  const team = {
    team: { name: "x", description: `description ${TOKEN} is not scanned per brief` },
    lead: { name: "Lead", bot: "lead-bot", agent: "pi", instructions: `lead ${TOKEN}` },
    members: [
      { name: "A", whenToUse: `when ${TOKEN}`, notFor: `not ${TOKEN}`, instructions: `do ${TOKEN}` },
      { name: "B", whenToUse: "plain", notFor: "plain", instructions: "plain" },
    ],
  };
  const fields = scrubFieldsOf(team);
  assert.deepEqual(
    fields.map((field) => field.path),
    ["lead.instructions", "members.0.instructions", "members.0.whenToUse", "members.0.notFor", "members.1.instructions", "members.1.whenToUse", "members.1.notFor"],
  );
  const report = scrubFields(fields, HOST);
  assert.deepEqual(
    report.findings.map((finding) => finding.path),
    ["lead.instructions", "members.0.instructions", "members.0.whenToUse", "members.0.notFor"],
  );
});

test("values are scrubbed exactly as written; nothing trims first (amendment 58)", () => {
  const padded = `  ${HOME}  `;
  assert.equal(scrubValue("f", padded, HOST).findings.length, 1, "the padded home path still matches");
});

// ---------------------------------------------------------------- shared with the privacy gate

test("the scrubber runs the gate's secret classes, not a divergent second set", () => {
  const gateNames = GATE_SECRET_RULES.map((rule) => rule.name).sort();
  const sharedNames = SECRET_RULES.map((rule) => rule.name).sort();
  assert.deepEqual(gateNames, sharedNames, "the gate and the shared set must name the same classes");

  const scrubberRules = scrubRules(HOST);
  for (const rule of SECRET_RULES) {
    const inScrubber = scrubberRules.find((each) => each.name === rule.name);
    assert.ok(inScrubber, `the scrubber lost the "${rule.name}" class`);
    assert.equal(inScrubber.pattern.source, rule.pattern.source, `the "${rule.name}" pattern diverged between gate and scrubber`);
    assert.equal(inScrubber.pattern.flags, rule.pattern.flags);
  }
  // The two path classes the scrubber carries beyond the secret shapes.
  assert.ok(scrubberRules.some((rule) => rule.name === "home path"));
  const botRule = scrubberRules.find((rule) => rule.name === "bot folder path");
  assert.ok(botRule);
  assert.equal(botRule.pattern.source, pathRe(botFolderLiteral()).source);
});

test("secretRule names every class the report can show", () => {
  const names = SECRET_RULES.map((rule) => rule.name);
  for (const name of names) assert.equal(secretRule(name).name, name);
  assert.throws(() => secretRule("nonexistent class"), /no secret rule named/);
});
