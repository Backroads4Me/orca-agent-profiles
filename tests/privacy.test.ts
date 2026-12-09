// The privacy gate's own tests.
//
// Two jobs. The first is the gate running over this repository: no tracked file and no
// non-ignored working-tree file may name a bot, this host, its owner, a home path, a
// model id or a secret. The second is proving the gate can fail. A rule nobody has
// seen fire is not a rule, so every identity and secret class here carries a case that
// must fire and a near miss that must not, and the file list, the git-ignored generated
// team files, and the binary and untracked cases each get their own test.
//
// Forbidden literals are assembled with chars() rather than written out, so the file
// that enforces the rule does not break it, and so the folds cannot rebuild one from
// the fixture's own fragments.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { fakeCli, listFiles } from "../dev/fake-cli.ts";
import { tempTree } from "../dev/fixtures.ts";
import {
  chars,
  collectFiles,
  describe as describeFinding,
  IDENTITY_EXEMPT,
  readHostFacts,
  scanRepo,
  scanText,
  credentialRules,
  gateRules,
  locatorRules,
  type Rule,
} from "../dev/privacy-gate.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const BOT = chars(114, 117, 115, 116, 121); // a bot's name
const HOME_UNIX = chars(47, 104, 111, 109, 101); // the unix home root
const HOME_MAC = chars(47, 85, 115, 101, 114, 115); // the macOS home root
const DRIVE = chars(67, 58, 47); // a drive root, spelled with a slash
const BACKSLASH = chars(92);
const BOT_FOLDER = chars(126, 47, 46, 111, 114, 99, 97, 47, 98, 111, 116, 115); // a bot folder
const DASHES = chars(45, 45, 45, 45, 45);
const AT = chars(64);

/**
 * Ordinary camelCase identifiers that begin with a token issuer's letters. The plugin's
 * own schema is written in names like these, so no secret rule may fire on them.
 */
const CAMEL_CASE_IDENTIFIERS = [
  "skipEmptyWhenToUse",
  "whenToUse",
  "skeletonPlaceholderValue",
  "skillsDispatchFolderPath",
  "ghostlyComponentRenderer",
  "ghpagesDeploymentTarget",
  "AKIAlikeIdentifierName",
  "AIzaLookalikeButShort",
  "ya29SomethingWithoutDot",
  "xoxbWithoutSeparatorHere",
];

/**
 * Facts that look like a host but are not this one, so a test can assert what a rule
 * does without depending on the machine running it.
 */
const FACTS = {
  account: "zeddemo",
  host: "zzhostnine",
  home: `${HOME_UNIX}/zeddemo`,
  models: ["zzqmodel7"],
};

const RULES: Rule[] = gateRules(FACTS);

// The gate over this repository, with the real host facts.
test("no tracked or working-tree file names a bot, a home path, a host, a model id or a secret", () => {
  assert.deepEqual(scanRepo({ repoRoot }).map(describeFinding), []);
});

test("the gate reads every shipped text file, not the ones with a known extension", () => {
  const files = new Set(collectFiles(repoRoot));
  for (const shipped of [
    "src/editor/team-editor.css",
    "src/editor/team-editor.ts",
    "LICENSE",
    "README.md",
    "dev-docs/decisions.md",
    "orca-plugin.json",
    "package-lock.json",
    ".gitignore",
    "dev/privacy-gate.ts",
    // The shipped skill is guidance an agent session reads verbatim, so a name in it ships to
    // every host the plugin installs on. The CLI is the program that skill tells people to run.
    "skills/agent-profiles-team/SKILL.md",
    // The dispatch skill is committed and will be read verbatim by the lead once the installer
    // carries it, so it carries the authoring skill's exposure now: a name in it ships in the
    // repository, and the plugin's own text already points at this path.
    "skills/agent-profiles-dispatch/SKILL.md",
    "src/cli/team-cli.ts",
    "dev/team-cli-build.ts",
  ]) {
    assert.ok(files.has(shipped), `${shipped} is committed and must be scanned`);
  }
  assert.ok(![...files].some((file) => file.startsWith("dist/")), "generated output stays out of the gate");
  assert.ok(![...files].some((file) => file.startsWith("node_modules/")), "dependencies stay out of the gate");
  assert.ok(![...files].some((file) => file.startsWith("local/")), "the generated local folder stays out of the gate");
});

test("only the repository's own rules file is exempt from the identity rules", () => {
  // That file quotes the forbidden words in order to forbid them. Nothing else is, and
  // no file at all is exempt from the secret shapes.
  assert.deepEqual(IDENTITY_EXEMPT, ["AGENTS.md"]);
  assert.ok(scanRepo({ repoRoot, files: ["AGENTS.md"] }).length === 0, "the exempt file is still scanned for secrets");

  // The exemption says only that the rules file may quote the forbidden identity words. A
  // key planted in it is still found, and the same words in an ordinary file are still
  // found, so neither half of the rule can be switched off without a test failing.
  const tree = tempTree("agent-profiles-exempt-");
  try {
    const planted = `# Rules\n\nThe ${BOT} bot belongs to ${FACTS.account}.\n${DASHES}BEGIN RSA PRIVATE KEY${DASHES}\n`;
    tree.write("AGENTS.md", planted);
    tree.write("guide.md", planted);

    const exempt = scanRepo({ repoRoot: tree.dir, files: ["AGENTS.md"], facts: FACTS }).map((finding) => finding.rule);
    assert.deepEqual(exempt, ["private key"], "the exemption stops the identity words and nothing else");

    const both = scanRepo({ repoRoot: tree.dir, files: ["AGENTS.md", "guide.md"], facts: FACTS }).map((finding) => `${finding.file}:${finding.rule}`);
    assert.ok(both.includes("guide.md:bot name"), `the bot's name outside the exempt file is found: ${JSON.stringify(both)}`);
    assert.ok(both.includes("guide.md:account name"), `the owner's name outside the exempt file is found: ${JSON.stringify(both)}`);
    assert.ok(
      both.filter((entry) => entry.startsWith("AGENTS.md:")).every((entry) => entry.endsWith(":private key")),
      `the exempt file reports secrets and no identity: ${JSON.stringify(both)}`,
    );
  } finally {
    tree.remove();
  }
});

test("the exempt file is still checked for a home path, which no rules file has reason to carry", () => {
  // The exemption says the repository's own rules file may quote the forbidden identity
  // words, because it names them in order to forbid them. A path into one person's home
  // directory is not such a word: it is a locator, and a committed file that carries one
  // tells every reader whose machine this is. So the four account-root classes run in
  // every file the gate walks, exemption included.
  const tree = tempTree("agent-profiles-exempt-home-");
  try {
    const planted = `# Rules\n\nThe specification is \`${FACTS.home}/notes/plugin-brief.md\`.\n`;
    tree.write("AGENTS.md", planted);
    tree.write("guide.md", planted);

    const exempt = scanRepo({ repoRoot: tree.dir, files: ["AGENTS.md"], facts: FACTS }).map((finding) => finding.rule);
    assert.ok(exempt.includes("home directory"), `the exempt file was never checked for a home path: ${JSON.stringify(exempt)}`);

    const both = scanRepo({ repoRoot: tree.dir, files: ["AGENTS.md", "guide.md"], facts: FACTS }).map((finding) => `${finding.file}:${finding.rule}`);
    assert.ok(both.includes("guide.md:home directory"), `an ordinary file was not checked either: ${JSON.stringify(both)}`);

    // The widened set is exactly the four account-root classes. `bot folder path` and the
    // identity words stay exempt, or the file that forbids them could not be committed.
    assert.deepEqual(
      locatorRules(FACTS.home)
        .filter((rule) => rule.kind === "locator" && rule.scope === "everywhere" && rule.folds.includes("spelling"))
        .map((rule) => rule.name),
      ["home directory", "windows home path", "macOS home path", "unix home path"],
      "the rules checked in the exempt file are exactly the four account-root classes",
    );
  } finally {
    tree.remove();
  }
});

// A violation must not survive in a file type the gate has never heard of, nor in a
// file nobody has committed yet.
test("a violation is caught in a css, html, sh and patch file and in an untracked file", () => {
  const tree = tempTree("agent-profiles-formats-");
  try {
    tree.write(".gitignore", "ignored/\n");
    tree.write("theme.css", `/* the ${BOT} bot */\n:root { color: red; }\n`);
    tree.write("page.html", `<p>the ${BOT} bot</p>\n`);
    tree.write("run.sh", `#!/bin/sh\n# the ${BOT} bot\nexit 0\n`);
    tree.write("change.patch", `--- a/x\n+++ b/x\n+the ${BOT} bot\n`);
    tree.write("tracked.txt", `the ${BOT} bot\n`);
    tree.write("ignored/hidden.txt", `the ${BOT} bot\n`);
    // The name sits after the NUL, so only the NUL skip keeps this file quiet.
    tree.write("blob.css", Buffer.concat([Buffer.from([0x2f, 0x2a, 0x00, 0x2a, 0x2f, 0x0a]), Buffer.from(`the ${BOT} bot\n`)]));
    tree.run("git", ["init", "-q"]);
    tree.run("git", ["add", "-A"]);
    // Written after `git add`, so only the scan of untracked files can see it.
    tree.write("untracked.txt", `the ${BOT} bot\n`);
    assert.equal(tree.run("git", ["ls-files", "--", "untracked.txt"]), "", "the fixture must really be untracked");
    assert.equal(tree.run("git", ["ls-files", "--", "blob.css"]), "blob.css\n", "the binary fixture is tracked");

    const files = collectFiles(tree.dir);
    for (const shipped of ["theme.css", "page.html", "run.sh", "change.patch", "tracked.txt", "untracked.txt"]) {
      assert.ok(files.includes(shipped), `${shipped} is in the tree and must be collected`);
    }
    assert.ok(!files.includes("ignored/hidden.txt"), "an ignored file is not collected");
    assert.ok(files.includes("blob.css"), "a binary file is collected, and skipped on its bytes, not its name");

    const found = scanRepo({ repoRoot: tree.dir, facts: FACTS }).map((finding) => finding.file);
    for (const shipped of ["theme.css", "page.html", "run.sh", "change.patch", "tracked.txt", "untracked.txt"]) {
      assert.ok(found.includes(shipped), `the bot's name in ${shipped} must be found`);
    }
    assert.ok(!found.includes("ignored/hidden.txt"), "the gate still does not read an ignored file");
    assert.ok(!found.includes("blob.css"), "binary content yields no name, even one written after the NUL");
  } finally {
    tree.remove();
  }
});

// The generated team file is git-ignored by design, so git cannot be where the model
// list comes from.
test("model ids come from the generated team files on disk, not from git", () => {
  const tree = tempTree("agent-profiles-models-");
  try {
    tree.write(".gitignore", "local/\n");
    tree.write("local/team.team.json", JSON.stringify({ lead: { model: FACTS.models[0] }, members: [{ name: "a", model: FACTS.models[0] }] }));
    tree.write("src/note.md", `pick ${FACTS.models[0]} for this work\n`);
    tree.run("git", ["init", "-q"]);
    tree.run("git", ["add", "-A"]);

    assert.ok(!collectFiles(tree.dir).includes("local/team.team.json"), "git cannot see the generated team file");
    assert.deepEqual(readHostFacts(tree.dir).models, [FACTS.models[0]], "the host facts carry the model the team file names");

    // No facts are injected: the gate reads the model from the ignored team file itself.
    const hit = scanRepo({ repoRoot: tree.dir }).filter((finding) => finding.rule === "model id");
    assert.deepEqual([...new Set(hit.map((finding) => finding.file))], ["src/note.md"], "a committed file repeating a model id must be found");
    assert.deepEqual([...new Set(hit.map((finding) => finding.via))].sort(), ["line", "text"], "both the line scan and the folded scan must see it");

    // And the same tree with no mention of the model id is clean, so the rule is not
    // simply reporting every file.
    tree.write("src/note.md", "pick a model for this work\n");
    assert.deepEqual(scanRepo({ repoRoot: tree.dir }).filter((finding) => finding.rule === "model id"), []);
  } finally {
    tree.remove();
  }
});

// Every rule: one case that must fire, and the near miss that must not. Amendment 41
// asks for the account-name pair to be explicit, so it is stated again below.
const CASES: Record<string, { must: string[]; mustNot: string[] }> = {
  "bot name": {
    must: [`the ${BOT} bot`, `The ${chars(82, 117, 115, 116, 121)} lead`, `"${BOT.slice(0, 2)}" +\n  "${BOT.slice(2)}"`],
    mustNot: ["the bot", "trusted rustic"],
  },
  "unix home path": {
    // An account segment under the root is the signal: the bare root names nobody.
    must: [`${HOME_UNIX}/someone/x`, `${HOME_UNIX}${BACKSLASH}someone`, `see ${HOME_UNIX}/someone.`],
    mustNot: ["/homestead/x", "home/x", HOME_UNIX, `${HOME_UNIX}/<user>/x`, `${HOME_UNIX}/$USER`, "fixtures/home/a.md", "./home/b"],
  },
  "macOS home path": {
    must: [`${HOME_MAC}/Someone`],
    // The macOS root is case-sensitive, as macOS spells it, so an API route is not one,
    // and a drive-rooted windows path is never also a macOS path.
    mustNot: ["/usersguide", "/user-data", "GET /users/42/profile", `${DRIVE}Users/bob`, `C:${BACKSLASH}Users${BACKSLASH}bob`],
  },
  "windows home path": {
    must: [`${DRIVE}Users${BACKSLASH}bob`, `${DRIVE}Users/bob`, `C:${BACKSLASH}${BACKSLASH}Users${BACKSLASH}${BACKSLASH}bob`],
    mustNot: ["C:Users/bob", "C:/Users2/bob", `${DRIVE}Users${BACKSLASH}...`],
  },
  "bot folder path": {
    must: [`${BOT_FOLDER}/lead`, `${BOT_FOLDER}${BACKSLASH}lead`],
    mustNot: ["~/.orca/scripts/agent-profiles"],
  },
  "home directory": {
    must: [`${FACTS.home}/.orca/x`],
    mustNot: [`${FACTS.home}less`],
  },
  "account name": {
    must: [`as ${FACTS.account} wrote`, `${chars(90, 101, 100, 100, 101, 109, 111)} said`, `"${FACTS.account.slice(0, 2)}" +\n "${FACTS.account.slice(2)}"`],
    mustNot: ["tested", "listed", "requested", `zz${FACTS.account}zz`],
  },
  "host name": {
    must: [`on ${FACTS.host} at`, `the ${chars(90, 90, 72, 79, 83, 84, 78, 73, 78, 69)} box`],
    mustNot: [`${FACTS.host}x`, `zz${FACTS.host}`],
  },
  "model id": {
    must: [`"model": "${FACTS.models[0]}"`, FACTS.models[0]!],
    mustNot: [`${FACTS.models[0]}extra`, `zz${FACTS.models[0]}`],
  },
  "private key": {
    must: [
      `${DASHES}BEGIN RSA PRIVATE KEY${DASHES}`,
      `${DASHES}begin rsa private key${DASHES}`,
      `${DASHES}BEGIN PGP SECRET KEY BLOCK${DASHES}`,
    ],
    mustNot: ["BEGIN RSA KEY", "a key marker"],
  },
  "api token": {
    // A prefix no English word spells needs at least 20 characters of its alphabet with a
    // digit or symbol (amendment 73); a prefix words can spell (`sk`, `org`, `live`,
    // `test`, `github`, `pat`, `ant`) needs a strong run of 20 letters and digits with a digit.
    must: [
      `sk-${"Ab3".repeat(7)}`,
      `sk-proj-${"Ab3".repeat(7)}`,
      `sk_proj_${"Ab3".repeat(7)}`,
      `sk_live_${"Ab3".repeat(7)}`,
      `sk_org_live_${"Ab3".repeat(7)}`,
      `sk-org-live-${"Ab3".repeat(7)}`,
      `sk_ant_${"Ab3".repeat(7)}`,
      `ghp_${"Bc4".repeat(8)}`,
      `ghp-${"Bc4".repeat(7)}`,
      `ghs_12345_${"eyJhbGciOiJFUzI1NiJ9"}.${"eyJzdWIiOiIxIn0"}.aaaa`,
      `github_pat_${"Bc4".repeat(8)}`,
      `github-pat-${"Bc4".repeat(8)}`,
      `glpat-${"d9A".repeat(7)}`,
      `glpat_${"d9A".repeat(7)}`,
      `glrt-${"Ab3".repeat(7)}`,
      `gldt-${"Ab3".repeat(7)}`,
      `glcbt-123_${"Ab3".repeat(7)}`,
      `gljsrt-${"Ab3".repeat(7)}`,
      `xoxb-${"1234567890-".repeat(2)}`,
      `xoxb_${"1234567890".repeat(2)}`,
      `xapp-1-A${"0123456789"}-${"1234567890123"}-${"abcdef1234567890"}`,
      `xwfp-1-${"Ab3".repeat(7)}`,
      `xoxe.xapp-1-${"Ab3".repeat(7)}`,
      `xoxe-1-${"Ab3".repeat(7)}`,
      `AKIA${"C7".repeat(8)}`,
      `AKIA${"C7".repeat(6)}`,
      `AKIA${"C7".repeat(12)}`,
      `ASIA${"C7".repeat(8)}`,
      `ABIA${"C7".repeat(8)}`,
      `ACCA${"C7".repeat(8)}`,
      `AIza${"D9".repeat(17)}x`,
      `ya29.${"Ef5".repeat(7)}`,
      `ya29.c.${"Ef5".repeat(7)}`,
      `rk-live-${"Ab3".repeat(7)}`,
    ],
    mustNot: [
      `sk${"A".repeat(20)}`,
      `sk-${"Ab3".repeat(3)}`,
      `sk-${"A".repeat(20)}`,
      "sk-only-lowercase-words-here",
      "sk-build-phase-2-runner",
      `sk_live_${"internationalization"}`,
      `sk-ant-${"internationalization"}`,
      `github_pat_${"counterrevolutionaries"}`,
      `rk_live_${"internationalization"}`,
      `ghs_${"internationalization"}`,
      `ghp_${"b".repeat(24)}`,
      `glpat-${"d".repeat(20)}`,
      `xoxb-${"1".repeat(20)}`,
      `xoxe-1-Your-Refresh-Token`,
      `AKIA${"C".repeat(16)}`,
      `AKIA${"C7".repeat(5)}A`,
      `AIza${"D".repeat(35)}`,
      `ghs_12345_${"eyJa"}.${"eyJb"}.sig`,
      `ghp_${"x".repeat(8)}1234567890ab`,
      `xoxb-${"1".repeat(12)}`,
      "the sk prefix",
      "skiing",
      ...CAMEL_CASE_IDENTIFIERS,
    ],
  },
  "credential pair": {
    // The key name is composed at run time: written out, the fixture would trip the
    // very rule it is exercising. A quoted value or a value glued to `=` is the frame;
    // a colon and a bare token is the scrubber's possible tier, never the gate's.
    must: [
      `${chars(97, 112, 105, 95, 107, 101, 121)} = "abcdefghijklmnop"`,
      `${chars(97, 112, 105, 95, 107, 101, 121)}: "correct horse.battery"`,
      `${chars(97, 112, 105, 95, 107, 101, 121)}=aK9f2Lm4p7Qr8s`,
      `${chars(97, 112, 105, 95, 107, 101, 121)} =\n  "aK9f2Lm4p7Qr8s"`,
      `${chars(97, 112, 105, 95, 107, 101, 121)} = "12345678901234567890"`,
      `${chars(97, 112, 105, 95, 107, 101, 121)} = "SUPERSECRETTOKENVALUE"`,
      `${chars(97, 112, 105, 95, 107, 101, 121)} = "yOur7Qm3Zt7Lp5Vb8Nc1"`,
    ],
    mustNot: [
      'description = "abcdefghijklmnop"',
      `${chars(97, 112, 105, 95, 107, 101, 121)} = ""`,
      `never log ${chars(97, 112, 105, 95, 107, 101, 121)}: environment-variable.`,
      `${chars(97, 112, 105, 95, 107, 101, 121)}: aK9f2Lm4p7Qr8s`,
      `${chars(97, 112, 105, 95, 107, 101, 121)} = "YOUR_API_KEY"`,
      `${chars(97, 112, 105, 95, 107, 101, 121)} = "$API_KEY_2"`,
      `${chars(97, 112, 105, 95, 107, 101, 121)} = aK9f2Lm4p7Qr8s`,
      `${chars(112, 97, 115, 115, 119, 111, 114, 100)}: "changeme"`,
      `--${chars(97, 112, 105, 45, 107, 101, 121)}=env`,
      `See ${chars(112, 97, 115, 115, 119, 111, 114, 100)}=12345.`,
    ],
  },
  "authorization header": {
    // The scheme words are composed at run time, the way the credential-pair
    // fixture composes its key name: written out, the fixture would trip the
    // very rule it is exercising.
    must: [
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}: ${chars(66, 101, 97, 114, 101, 114)} AbCdEf1234567890xyzW`,
      `${chars(66, 101, 97, 114, 101, 114)} AbCdEf1234567890xyzW`,
      `${chars(66, 101, 97, 114, 101, 114)} ${"AbCd+EfGh/IjKl" + "MnOpQrStUvWx=="}`,
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}: ${chars(66, 97, 115, 105, 99)} dXNlcjpwYXNzMTIzNDU2`,
      `${chars(97, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}=${chars(98, 101, 97, 114, 101, 114)} Zm9vYmFyYmF6cXV1eA2025aa`,
      // Short Basic: the twelve-character Base64 of a user:pass pair.
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}: ${chars(66, 97, 115, 105, 99)} ${"dXNlcjpw" + "YXNz"}`,
      `${chars(66, 97, 115, 105, 99)} ${"dXNlcjpw" + "YXNz"}`,
      // The credential on the line after the header name.
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}:\n  ${chars(66, 101, 97, 114, 101, 114)} AbCdEf1234567890xyzW`,
      `${chars(66, 101, 97, 114, 101, 114)} ${Buffer.from("ABCDEFGHIJKLMN", "ascii").toString("base64")}`,
      `${chars(66, 101, 97, 114, 101, 114)} 12345678901234567890`,
      `${chars(66, 101, 97, 114, 101, 114)} yOur7Qm3Zt7Lp5Vb8Nc1`,
    ],
    mustNot: [
      "the bearer of the release notes",
      "a basic setup guide for the team",
      `${chars(66, 101, 97, 114, 101, 114)} token`,
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}: (none)`,
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}: Required on every call.`,
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}: ${chars(66, 101, 97, 114, 101, 114)} Internationalization`,
      "Handles basic implementations.",
      "Checks bearer token-validation rules.",
      `${chars(66, 97, 115, 105, 99)} TypeScriptCompiler`,
      `${chars(66, 97, 115, 105, 99)} Only`,
      `${chars(66, 97, 115, 105, 99)} dXNlcjo=`,
      `${chars(66, 97, 115, 105, 99)} OnBhc3N3b3Jk`,
      `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}: ${chars(66, 101, 97, 114, 101, 114)} changeme`,
      `${chars(66, 101, 97, 114, 101, 114)} AbCdEf1234567890xyz`,
      `${chars(66, 101, 97, 114, 101, 114)} ${Buffer.from("ABCDEFGHIJK", "ascii").toString("base64")}`,
    ],
  },
  "json web token": {
    must: [
      `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: "1" })).toString("base64url")}.c2ln`,
    ],
    mustNot: [
      "eyJa.eyJb.sig",
      `${Buffer.from(JSON.stringify({ typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: "1" })).toString("base64url")}.c2ln`,
      `${Buffer.from(JSON.stringify({ alg: 123 })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: "1" })).toString("base64url")}.c2ln`,
    ],
  },
  "ipv4 address": {
    must: [`server ${["10", "20", "30", "40"].join(chars(46))} up`, `resolvable at ${["8", "8", "8", "8"].join(chars(46))}`, `peer ${["1", "2", "3", "4"].join(chars(46))} seen`],
    // An octet is 0 to 255, and a version is not an address.
    mustNot: ["1.2.3", "255.255.255", "Target Orca version 1.4.286.0 or higher", "version 1.4.28.0", "v10.0.0.1", "1.2.3.4.5", "256.1.1.1"],
  },
  "email or ssh target": {
    must: [
      `user${AT}build${chars(46)}example${chars(46)}com`,
      `ssh user${AT}myhost`,
      `a${AT}b`,
      `git clone bob${AT}myhost:repo`,
    ],
    mustNot: [
      "node_modules/@esbuild/linux-x64",
      "@types/node",
      "email me",
      `esbuild${AT}0${chars(46)}28${chars(46)}2`,
      `node_modules/.pnpm/@esbuild+linux-x64${AT}0${chars(46)}28${chars(46)}2/node_modules`,
      `a${AT}b_c`,
      // Inside a URL's authority the userinfo is url userinfo, and one span is one
      // class: the userinfo rule claims it first.
      `ssh://bob${AT}myhost/repo`,
    ],
  },
  "url credentials": {
    must: [
      `https://alice:hunter2${AT}corp${chars(46)}internal/repo`,
      `redis://:s3cret-pw${AT}cache${chars(46)}internal:6379`,
      `https://ci:12345678901234567890${AT}host${chars(46)}example${chars(46)}com`,
    ],
    mustNot: [
      `ssh://bob${AT}myhost/repo`,
      `https://alice:\${PASSWORD}${AT}corp${chars(46)}internal/repo`,
      `https://user:changeme${AT}registry${chars(46)}example${chars(46)}com`,
      "https://registry.npmjs.org/@esbuild/linux-x64/-/linux-x64-0.28.2.tgz",
      `https://example${chars(46)}com:8443/${AT}acme/pkg`,
      `https://example${chars(46)}com:8443?user=${AT}acme`,
      `https://example${chars(46)}com:8443#user=${AT}acme`,
      `https://example${chars(46)}com:8443/x`,
    ],
  },
  "url userinfo": {
    must: [
      `ssh://bob${AT}myhost/repo`,
      `git+https://token${AT}example${chars(46)}com/x${chars(46)}git`,
    ],
    mustNot: [
      "https://registry.npmjs.org/@esbuild/linux-x64/-/linux-x64-0.28.2.tgz",
      `https://example${chars(46)}com/path?by=a${AT}b`,
      `https://example${chars(46)}com:8443/x`,
      `see https://example${chars(46)}com#a${AT}b`,
    ],
  },
};

for (const [name, cases] of Object.entries(CASES)) {
  test(`the ${name} rule fires on a violation`, () => {
    for (const text of cases.must) {
      assert.ok(
        scanText("x", text, RULES).some((finding) => finding.rule === name),
        `expected the ${name} rule to match ${JSON.stringify(text)}`,
      );
    }
  });

  test(`the ${name} rule stays quiet on a near miss`, () => {
    for (const text of cases.mustNot) {
      assert.ok(
        !scanText("x", text, RULES).some((finding) => finding.rule === name),
        `expected the ${name} rule not to match ${JSON.stringify(text)}`,
      );
    }
  });
}

test("a shared rule's finding names the line its match starts on, also across a line break", () => {
  const key = chars(97, 112, 105, 95, 107, 101, 121);
  const text = ["first line", "second line", `${key}:`, '  "aK9f2Lm4p7Qr8s"', `ip ${["10", "20", "30", "40"].join(chars(46))}`].join("\n");
  const found = scanText("x", text, RULES).map((finding) => `${finding.line}:${finding.rule}`);
  assert.deepEqual(found, ["3:credential pair", "5:ipv4 address"]);

  // Authorization: and Basic ... split across a line break still report line 1 (header line).
  const basicSplit = `${chars(65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110)}:\n  ${chars(66, 97, 115, 105, 99)} ${"dXNlcjpw" + "YXNz"}`;
  assert.deepEqual(
    scanText("x", basicSplit, RULES).map((finding) => `${finding.line}:${finding.rule}`),
    ["1:authorization header"],
  );
});

test("the gate's spelling fold catches paths split across a backslash line continuation or quoted seam", () => {
  const splitPaths: [string, string][] = [
    [`${HOME_UNIX}/${BACKSLASH}\nsomeone/x`, "unix home path"],
    [`${HOME_MAC}/${BACKSLASH}\nSomeone`, "macOS home path"],
    [`${DRIVE}Users/${BACKSLASH}\nbob`, "windows home path"],
    [`${chars(126, 47, 46, 111, 114, 99, 97, 47)}${BACKSLASH}\n${chars(98, 111, 116, 115)}`, "bot folder path"],
    [`${HOME_UNIX.slice(0, 3)}${BACKSLASH}\n${HOME_UNIX.slice(3)}/${FACTS.account.slice(0, 3)}${BACKSLASH}\n${FACTS.account.slice(3)}/.orca/x`, "home directory"],
    [`"${HOME_UNIX.slice(0, 2)}" + "${HOME_UNIX.slice(2)}/someone/x"`, "unix home path"],
    [`"${HOME_UNIX.slice(0, 2)}" +\n  "${HOME_UNIX.slice(2)}/${FACTS.account.slice(0, 3)}" + "${FACTS.account.slice(3)}/.orca/x"`, "home directory"],
    [`"${chars(126, 47, 46, 111, 114, 99, 97)}/" + "${chars(98, 111, 116, 115)}"`, "bot folder path"],
  ];
  const noFolds = RULES.map((rule) => ({ ...rule, folds: [] }));
  for (const [text, expected] of splitPaths) {
    assert.deepEqual(scanText("x.ts", text, noFolds), [], `raw scan alone cannot see split ${expected}`);
    const hits = scanText("x.ts", text, RULES);
    assert.ok(
      hits.some((finding) => finding.rule === expected && finding.via === "text" && finding.line === 1),
      `spelling fold missed ${expected} in ${JSON.stringify(text)}: ${JSON.stringify(hits)}`,
    );
  }
  // Unquoted expressions and bare line breaks stay separate so a route ending at `/` never joins the next line.
  assert.deepEqual(scanText("x.ts", `"${HOME_UNIX}/" + userId\n"The ${HOME_UNIX}\nsomeone"`, RULES), []);
  // A credential inside a host-fact path never drops the host-fact finding on the line pass.
  const lineHits = scanText("x.ts", `logs live at ${FACTS.home}/keys/${"ghp_" + "Ab1cDe2fGh3iJk4lMn5o"}`, RULES).filter((f) => f.via === "line");
  assert.deepEqual(lineHits.map((f) => f.rule), ["home directory", "api token", "account name"]);
});

test("the account rule reads a name in prose and ignores the same letters inside a word", () => {
  // Amendment 41. Unbounded, a short account name matches the tail of ordinary words,
  // which would fail every slice until somebody loosened the gate.
  const quiet = scanText("x", "the value was tested and listed by the checker", RULES);
  assert.deepEqual(quiet.filter((finding) => finding.rule === "account name"), []);

  const loud = scanText("x", `the ${FACTS.account} wrote this note`, RULES);
  assert.ok(loud.some((finding) => finding.rule === "account name"));
});

test("no secret rule fires on camelCase identifiers in ordinary schema code", () => {
  // The plugin's schema names its fields in camelCase, and some of those names begin
  // with a token issuer's letters. A rule that fired here would fail the gate on the
  // plugin's own source.
  const source = [
    "const member = z.object({",
    ...CAMEL_CASE_IDENTIFIERS.map((name) => `  ${name}: z.string().optional(),`),
    "}).strict();",
    "if (options.skipEmptyWhenToUse && member.whenToUse === undefined) return;",
  ].join("\n");
  const secrets = new Set(credentialRules().map((rule) => rule.name));
  assert.deepEqual(scanText("member.ts", source, RULES).filter((finding) => secrets.has(finding.rule)).map(describeFinding), []);
});

// The tests may reach a fresh temp directory and the fake executables inside it, and
// nothing else: no bot folder, no Orca data folder, no Orca install.
test("the fake-CLI harness writes only inside its own temp directory", () => {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(["agent", "installed", "--json"])]: { stdout: '{"agents":[]}\n' } } });
  try {
    const out = spawnSync(join(cli.dir, "orca-ide"), ["agent", "installed", "--json"], { env: cli.env, encoding: "utf8" });
    assert.equal(out.status, 0);
    assert.equal(out.stdout, '{"agents":[]}\n');
    assert.deepEqual(cli.calls(), [{ command: "orca-ide", args: ["agent", "installed", "--json"] }]);

    for (const path of listFiles(cli.dir)) {
      assert.ok(path.startsWith(cli.dir + "/"), `${path} is outside the harness directory`);
    }
    const facts = readHostFacts(repoRoot);
    assert.ok(!cli.dir.startsWith(facts.home), "the harness directory is inside the real home directory");
    assert.ok(!cli.home.startsWith(join(facts.home, ".orca")), "the fake HOME is inside the real Orca folder");
    assert.equal(cli.env["HOME"], cli.home, "a stand-in must not see the real home directory");
    for (const key of Object.keys(cli.env)) {
      assert.ok(!key.startsWith("ORCA_"), `the harness handed the child ${key}`);
      assert.ok(!key.startsWith("FAKE_"), `the harness handed the child ${key}`);
    }
  } finally {
    cli.dispose();
    assert.ok(!existsSync(cli.dir), "dispose must leave nothing behind");
  }
});

test("a call no answer covers exits 127", () => {
  const cli = fakeCli();
  try {
    const out = spawnSync(join(cli.dir, "orca-ide"), ["never", "registered"], { env: cli.env, encoding: "utf8" });
    assert.equal(out.status, 127);
    assert.match(out.stderr, /unexpected arguments/);
  } finally {
    cli.dispose();
  }
});
