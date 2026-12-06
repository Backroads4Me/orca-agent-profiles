// The privacy gate. It runs over `git ls-files`, so it covers exactly what the
// repository ships and skips `dist/`, `node_modules/`, `.orca/` and `local/` by
// construction: those are gitignored.
//
// Two halves:
//
//   - A committed list of generic shapes: a bot's name, absolute home-directory
//     paths, a bot folder under the Orca data directory, and secret shapes.
//   - Strings derived at run time from this host and from the generated team files
//     in `local/`: the account name, the host name, the home directory, and every
//     model value a team file carries. Deriving them keeps this file from being the
//     one committed file that names a host, a home path or a model id.
//
// The plugin ships to anyone, so a committed file must not identify this machine,
// its owner, or the model behind their lead bot.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Text files the gate reads. Everything else is binary or generated. */
const SCANNED = new Set([
  ".json",
  ".md",
  ".mjs",
  ".ts",
  ".tsx",
  ".gitignore",
  ".txt",
  ".yml",
  ".yaml",
]);

/** `local/` holds the team generated from this host: read for its model values, never scanned. */
const DERIVED_TEAM_GLOB = ".team.json";

type Finding = { file: string; line: number; rule: string };

/** Built by joining so this file does not contain the words and shapes it refuses. */
function join2(...pieces: string[]): string {
  return pieces.join("");
}

const BOT_NAME = join2("ru", "sty");

const HOME_UNIX = join2("/", "home", "/");
const HOME_MAC = join2("/", "Users", "/");
const HOME_WINDOWS = join2("C:", "\\", "Users");
const BOT_FOLDER = join2("~", "/", ".", "orca", "/", "bots", "/");

type Rule = { name: string; pattern: RegExp };

/** Who this machine and its owner are. The repository's own rules file names these
 *  words in order to forbid them, so it is the one path the identity rules skip; the
 *  test below pins the exemption to that single entry so it cannot widen. */
const IDENTITY_EXEMPT = ["AGENTS.md"];

/** Shapes that are the same on every host, so they are committed. */
const IDENTITY_RULES: Rule[] = [
  { name: "bot name", pattern: new RegExp(BOT_NAME, "i") },
  { name: "unix home path", pattern: new RegExp(HOME_UNIX) },
  { name: "macOS home path", pattern: new RegExp(HOME_MAC) },
  { name: "windows home path", pattern: new RegExp(HOME_WINDOWS) },
  { name: "bot folder path", pattern: new RegExp(BOT_FOLDER.split("/").map(escapeRe).join("/")) },
];

/** A leaked secret is a leak on every host, so no tracked file is exempt from these. */
const SECRET_RULES: Rule[] = [
  {
    name: "private key",
    pattern: new RegExp(join2("-", "----BEGIN") + " [A-Z ]*" + join2("PRIV", "ATE KEY")),
  },
  {
    name: "api token",
    pattern: new RegExp(
      String.raw`\b(sk|ghp|gho|ghu|ghs|ghr|github_pat|xox[abprs]|AKIA|AIza|ya29)[-_][A-Za-z0-9_-]{16,}\b`,
    ),
  },
  {
    name: "credential pair",
    pattern: new RegExp(
      String.raw`\b(password|passwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|bearer)\b["']?\s*[:=]\s*["']?[A-Za-z0-9+/_=-]{12,}`,
      "i",
    ),
  },
  { name: "ipv4 address", pattern: new RegExp(String.raw`\b(\d{1,3}\.){3}\d{1,3}\b`) },
  {
    name: "email or ssh target",
    pattern: new RegExp(String.raw`\b[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+\b`),
  },
];

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** The same host, said by different names: an account, a machine and a home directory. */
function hostIdentities(): Rule[] {
  const account = process.env["USER"] ?? userInfo().username;
  const rules: Rule[] = [{ name: "home directory", pattern: new RegExp(escapeRe(homedir())) }];
  if (account.length >= 3) {
    // Bounded and case-insensitive, per amendment 41: an unbounded account name also
    // matches the tail of ordinary words like `tested` and `listed`, which would fail
    // every slice until the gate got loosened. The bounds still catch the name written
    // in prose, which is the case that matters.
    rules.push({ name: "account name", pattern: new RegExp(String.raw`\b${escapeRe(account)}\b`, "i") });
  }
  const host = hostname();
  if (host.length >= 3 && host.toLowerCase() !== "localhost") {
    rules.push({ name: "host name", pattern: new RegExp(String.raw`\b${escapeRe(host)}\b`, "i") });
  }
  return rules;
}

/** Every model value the generated team files carry. A committed file may not repeat one. */
function modelIdentities(tracked: string[]): Rule[] {
  const rules: Rule[] = [];
  const seen = new Set<string>();
  for (const file of tracked) {
    if (!file.endsWith(DERIVED_TEAM_GLOB)) continue;
    let text: string;
    try {
      text = readFileSync(join(repoRoot, file), "utf8");
    } catch {
      continue;
    }
    for (const value of modelValues(JSON.parse(text) as unknown)) {
      if (value.length < 3 || seen.has(value.toLowerCase())) continue;
      seen.add(value.toLowerCase());
      rules.push({ name: `model id from ${file}`, pattern: new RegExp(escapeRe(value), "i") });
    }
  }
  return rules;
}

/** Every `model` string anywhere in a team file, including a fallback's and a lead's. */
function modelValues(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const entry of node) modelValues(entry, found);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "model" && typeof value === "string") found.push(value);
      else modelValues(value, found);
    }
  }
  return found;
}

function trackedFiles(): string[] {
  const raw = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" });
  return raw.split("\0").filter((file) => file.length > 0);
}

function isScanned(file: string): boolean {
  const extension = extname(file);
  return extension === "" || SCANNED.has(extension) || SCANNED.has(file);
}

function scan(file: string, rules: Rule[]): Finding[] {
  const findings: Finding[] = [];
  const text = readFileSync(join(repoRoot, file), "utf8");
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    for (const rule of rules) {
      if (rule.pattern.test(line)) findings.push({ file, line: index + 1, rule: rule.name });
    }
  }
  return findings;
}

test("no tracked file names a bot, a home path, a host, a model id or a secret", () => {
  const tracked = trackedFiles().filter(isScanned);
  const identities = [...IDENTITY_RULES, ...hostIdentities(), ...modelIdentities(trackedFiles())];

  const findings = tracked.flatMap((file) =>
    scan(file, IDENTITY_EXEMPT.includes(file) ? SECRET_RULES : [...identities, ...SECRET_RULES]),
  );

  assert.deepEqual(
    findings.map((finding) => `${finding.file}:${finding.line} ${finding.rule}`),
    [],
    "tracked files must not name a bot, a home directory, this host, a model id or a secret",
  );
});

test("only the repository's own rules file is exempt from the identity rules", () => {
  // The rules file quotes the words the gate forbids in order to forbid them. Nothing
  // else is, so this list stays one path long and no file is exempt from the secrets.
  assert.deepEqual(IDENTITY_EXEMPT, ["AGENTS.md"]);
});

test("every source the plugin ships is tracked, so the gate cannot miss one", () => {
  // `git ls-files` is what the gate reads, so a shipped file left untracked would slip
  // past it. Nothing but the ignored output may be absent from the list.
  const tracked = new Set(trackedFiles());
  const shipped = [
    "orca-plugin.json",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "build.mjs",
    "LICENSE",
    "README.md",
    "docs/decisions.md",
    "dev/fake-cli.ts",
    "tests/privacy.test.ts",
    "src/worker/main.ts",
    "src/panel/panel.tsx",
    "src/editor/team-editor.tsx",
    "src/editor/team-editor.css",
    "src/mcp-server/server.ts",
  ];
  for (const file of shipped) {
    assert.ok(tracked.has(file), `${file} is shipped and must be tracked`);
  }
});

test("the fake-CLI harness writes only inside its temp directory", async () => {
  // A test may reach a fresh temp directory and the fake executables inside it. It may
  // not touch a bot folder, `~/.orca` or the Orca install, and this is how that holds.
  await harnessTouchesOnlyItsTempDirectory();
});

async function harnessTouchesOnlyItsTempDirectory(): Promise<void> {
  const { fakeCli, listFiles } = await import("../dev/fake-cli.ts");
  const { execFileSync } = await import("node:child_process");
  const cli = fakeCli({ "orca-ide": { "agent installed --json": { stdout: '{"agents":[]}\n' } } });
  try {
    const out = execFileSync(join(cli.dir, "orca-ide"), ["agent", "installed", "--json"], {
      env: cli.env,
      encoding: "utf8",
    });
    assert.equal(out.trim(), '{"agents":[]}');
    assert.deepEqual(cli.calls(), [{ command: "orca-ide", args: ["agent", "installed", "--json"] }]);

    // Everything the harness created is under the temp directory, and the temp
    // directory is outside the real home, so no fake call can resolve into `~/.orca`.
    for (const path of listFiles(cli.dir)) {
      assert.ok(path.startsWith(cli.dir + "/"), `${path} is outside the harness directory`);
    }
    assert.ok(!cli.dir.startsWith(homedir()), `${cli.dir} is inside the real home directory`);
    assert.ok(!cli.home.startsWith(join(homedir(), ".orca")), `${cli.home} is inside the real Orca folder`);
    assert.equal(cli.env["HOME"], cli.home);
    for (const key of Object.keys(cli.env)) {
      assert.ok(!key.startsWith("ORCA_"), `the harness handed the child ${key}`);
    }
  } finally {
    cli.dispose();
  }
}
