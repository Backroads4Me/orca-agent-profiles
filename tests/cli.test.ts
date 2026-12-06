// The CLI layer's tests: the three-step resolution with its loud failure, the D18
// child env proven from inside the child, argv passed through without shell parsing,
// the JSON envelope's failure reasons kept apart with the host's own words, and the
// agreement between this module and `dev/orca-cli.sh` that makes one of them the
// single truth (D40).
//
// Every executable involved is a stand-in in a temp tree with a temp HOME. No test
// reaches the Orca install, a bot folder or `$HOME/.orca`, and the last tests here
// assert exactly that.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  cliCandidates,
  childEnv,
  OrcaCliNotFoundError,
  resolveOrcaCli,
  runCli,
  runOrcaJson,
} from "../src/shared/cli.ts";
import { protectedRoots } from "../src/shared/paths-node.ts";
import { fakeCli } from "../dev/fake-cli.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const RESOLVER = join(repoRoot, "dev", "orca-cli.sh");

/** A stand-in that prints which one it is and the arguments it was given. */
function shim(tree: TempTree, path: string, label: string): string {
  return tree.write(path, `#!/bin/sh\nprintf '${label}'; printf ' %s' "$@"\n`, 0o755);
}

/** A directory at a candidate path: `-x` answers true, `exec` would die. */
function makeDir(tree: TempTree, path: string): void {
  mkdirSync(join(tree.dir, path), { recursive: true });
}

/** The env for a resolution run: only the tree's bin on PATH, the tree's HOME. */
function resolutionEnv(tree: TempTree, extra: Record<string, string> = {}): Record<string, string> {
  return { HOME: join(tree.dir, "home"), PATH: join(tree.dir, "bin"), ...extra };
}

/** Run the shell resolver with this env and return what it printed and exited. */
function shellResolve(env: Record<string, string | undefined>): { stdout: string; exit: number | null } {
  const result = spawnSync("/bin/sh", [RESOLVER], { env, encoding: "utf8" });
  return { stdout: result.stdout ?? "", exit: result.status };
}

/** Run the Node resolver with this env and return the label its choice prints. */
function nodeResolve(env: Record<string, string | undefined>): string {
  const command = resolveOrcaCli(env);
  return runCli(command, [], { env }).stdout.trim();
}

// ---------------------------------------------------------------- resolution order

test("resolution runs $ORCA_CLI_COMMAND ahead of the home binary and PATH", () => {
  const tree = tempTree("aps-cli-env-");
  try {
    const command = shim(tree, "elsewhere/cli", "env");
    shim(tree, "home/.local/bin/orca-ide", "home");
    shim(tree, "bin/orca-ide", "path");
    assert.equal(resolveOrcaCli(resolutionEnv(tree, { ORCA_CLI_COMMAND: command })), command);
  } finally {
    tree.remove();
  }
});

test("an empty $ORCA_CLI_COMMAND is the variable being unset, not a candidate", () => {
  const tree = tempTree("aps-cli-empty-");
  try {
    shim(tree, "home/.local/bin/orca-ide", "home");
    shim(tree, "bin/orca-ide", "path");
    const home = join(tree.dir, "home", ".local", "bin", "orca-ide");
    assert.equal(resolveOrcaCli(resolutionEnv(tree, { ORCA_CLI_COMMAND: "" })), home);
  } finally {
    tree.remove();
  }
});

test("resolution runs ~/.local/bin/orca-ide ahead of PATH", () => {
  const tree = tempTree("aps-cli-home-");
  try {
    shim(tree, "home/.local/bin/orca-ide", "home");
    shim(tree, "bin/orca-ide", "path");
    assert.equal(resolveOrcaCli(resolutionEnv(tree)), join(tree.dir, "home", ".local", "bin", "orca-ide"));
  } finally {
    tree.remove();
  }
});

test("resolution falls back to orca-ide on PATH", () => {
  const tree = tempTree("aps-cli-path-");
  try {
    shim(tree, "bin/orca-ide", "path");
    assert.equal(resolveOrcaCli(resolutionEnv(tree)), join(tree.dir, "bin", "orca-ide"));
  } finally {
    tree.remove();
  }
});

test("a named $ORCA_CLI_COMMAND that cannot run is a loud failure, not a silent fall-through", () => {
  const tree = tempTree("aps-cli-broken-");
  try {
    const command = tree.write("elsewhere/cli", "#!/bin/sh\necho named\n", 0o644);
    shim(tree, "home/.local/bin/orca-ide", "home");
    shim(tree, "bin/orca-ide", "path");
    assert.throws(
      () => resolveOrcaCli(resolutionEnv(tree, { ORCA_CLI_COMMAND: command })),
      OrcaCliNotFoundError,
    );
  } finally {
    tree.remove();
  }
});

test("an executable directory is not an executable file, at any of the three steps", () => {
  const tree = tempTree("aps-cli-dir-");
  try {
    // A directory sits at the home candidate. `X_OK` answers true for a directory,
    // so only an `isFile` test keeps it from "resolving" and dying at exec time
    // with an EACCES nothing can read as a resolution failure.
    makeDir(tree, "home/.local/bin/orca-ide");
    shim(tree, "bin/orca-ide", "path");
    assert.equal(resolveOrcaCli(resolutionEnv(tree)), join(tree.dir, "bin", "orca-ide"));

    // As a named command the directory throws rather than falling through.
    assert.throws(
      () =>
        resolveOrcaCli(
          resolutionEnv(tree, { ORCA_CLI_COMMAND: join(tree.dir, "home", ".local", "bin", "orca-ide") }),
        ),
      OrcaCliNotFoundError,
    );
  } finally {
    tree.remove();
  }

  // A PATH directory does not resolve either.
  const bare = tempTree("aps-cli-dir-path-");
  try {
    makeDir(bare, "bin/orca-ide");
    assert.throws(() => resolveOrcaCli(resolutionEnv(bare)), OrcaCliNotFoundError);
  } finally {
    bare.remove();
  }
});

test("with no candidate anywhere the resolver throws, names all three, and never runs a bare orca", () => {
  const tree = tempTree("aps-cli-none-");
  try {
    // A decoy with the forbidden bare name sits on PATH. If resolution ever ran a
    // bare `orca` - the Linux screen reader - this marker would appear.
    const marker = join(tree.dir, "ran");
    tree.write("bin/orca", `#!/bin/sh\ntouch "${marker}"\n`, 0o755);
    assert.throws(
      () => resolveOrcaCli(resolutionEnv(tree)),
      (error: unknown) => {
        assert.ok(error instanceof OrcaCliNotFoundError);
        const message = error.message;
        return (
          message.includes("ORCA_CLI_COMMAND=(unset)") &&
          message.includes(join(tree.dir, "home", ".local", "bin", "orca-ide")) &&
          message.includes("orca-ide on PATH") &&
          !/\borca\b/.test((message.split("; tried ")[1] ?? "").split(";")[0]!.replace(/orca-ide/g, "")) &&
          message.endsWith("never running a bare orca")
        );
      },
      "the error lists the candidates it tried and never names the bare orca",
    );
    assert.ok(!existsSync(marker), "resolution must never execute a bare orca");
  } finally {
    tree.remove();
  }
});

test("the candidates name the three steps, and no HOME means no home step at all", () => {
  const tree = tempTree("aps-cli-candidates-");
  try {
    const full = cliCandidates({ HOME: "/tmp/fake-home", PATH: "/tmp/bin", ORCA_CLI_COMMAND: "/tmp/cli" });
    assert.equal(full.envCommand, "/tmp/cli");
    assert.equal(full.homeBinary, join("/tmp/fake-home", ".local", "bin", "orca-ide"));
    assert.equal(full.pathBinary, "orca-ide");

    // The probe the round-1 review asked for: an env without HOME must not fall
    // back to `os.homedir()`. The live account's home appearing here would let a
    // test-time env reach the real machine.
    const noHome = cliCandidates({ PATH: "/tmp/bin" });
    assert.equal(noHome.homeBinary, undefined);
    const emptyHome = cliCandidates({ HOME: "", PATH: "/tmp/bin" });
    assert.equal(emptyHome.homeBinary, undefined);

    // And the resolver honours it: with an env stripped of HOME, resolution must
    // go to the PATH stand-in, not to the live account.
    shim(tree, "bin/orca-ide", "path");
    assert.equal(resolveOrcaCli({ PATH: join(tree.dir, "bin") }), join(tree.dir, "bin", "orca-ide"));
  } finally {
    tree.remove();
  }
});

// ------------------------------------------------------------------------ child env

test("the child env keeps the allowlist and drops everything else, both directions", () => {
  const kept = childEnv({
    PATH: "/tmp/bin",
    HOME: "/tmp/home",
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    LC_NUMERIC: "C",
    ORCA_USER_DATA_PATH: "/tmp/chosen-profile",
    ORCA_SESSION_ID: "session-1",
    ORCA_TASK_ID: "task-1",
    APS_STUFF: "x",
    SOME_OTHER: "y",
  });
  // Every kept name is asserted individually: an implementation that kept nothing
  // would have emptied the env while passing a subset check.
  assert.equal(kept["PATH"], "/tmp/bin");
  assert.equal(kept["HOME"], "/tmp/home");
  assert.equal(kept["LANG"], "en_US.UTF-8");
  assert.equal(kept["LC_ALL"], "en_US.UTF-8");
  assert.equal(kept["LC_NUMERIC"], "C");
  assert.equal(kept["ORCA_USER_DATA_PATH"], "/tmp/chosen-profile");
  // And every dropped name is asserted individually: an implementation that
  // forwarded the whole environment would pass a subset check.
  assert.equal(kept["ORCA_SESSION_ID"], undefined);
  assert.equal(kept["ORCA_TASK_ID"], undefined);
  assert.equal(kept["APS_STUFF"], undefined);
  assert.equal(kept["SOME_OTHER"], undefined);
  assert.deepEqual(Object.keys(kept).sort(), [
    "HOME",
    "LANG",
    "LC_ALL",
    "LC_NUMERIC",
    "ORCA_USER_DATA_PATH",
    "PATH",
  ]);
});

test("a run through the harness carries only the allowlist to the child, seen from inside the child", () => {
  const cli = fakeCli({});
  try {
    // The responder runs as the grandchild of the harness, so what it prints is
    // the environment the child really got: an assertion on `cli.calls()` could
    // not tell whether the filter was applied at all.
    cli.responder("orca-ide", "env; exit 0");
    const result = runCli(join(cli.dir, "orca-ide"), ["--print"], {
      env: {
        ...cli.env,
        LANG: "en_US.UTF-8",
        LC_ALL: "C.UTF-8",
        LC_NUMERIC: "C",
        ORCA_SESSION_ID: "session-must-not-travel",
        ORCA_TASK_ID: "task-must-not-travel",
        ORCA_PLUGIN_DIR: "/should/not/travel",
        ORCA_USER_DATA_PATH: "/chosen/profile",
      },
    });
    assert.equal(result.exit, 0);
    const keys = result.stdout
      .split("\n")
      .filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line))
      .map((line) => line.slice(0, line.indexOf("=")))
      .filter((key) => key !== "_");
    assert.ok(keys.includes("PATH"), "PATH reaches the child");
    assert.ok(keys.includes("HOME"), "HOME reaches the child");
    assert.ok(keys.includes("LANG"), "LANG reaches the child");
    assert.ok(keys.includes("LC_ALL"), "LC_ALL reaches the child, not only LC_TIME");
    assert.ok(keys.includes("LC_NUMERIC"), "a second LC_* reaches the child");
    assert.ok(keys.includes("ORCA_USER_DATA_PATH"), "the profile selector reaches the child (amendment 39)");
    assert.ok(!keys.includes("ORCA_SESSION_ID"), "the Orca session identity never reaches the child");
    assert.ok(!keys.includes("ORCA_TASK_ID"), "the Orca task identity never reaches the child");
    assert.ok(!keys.includes("ORCA_PLUGIN_DIR"), "the plugin directory never reaches the child");
    assert.ok(!result.stdout.includes("session-must-not-travel"));
    assert.ok(!result.stdout.includes("/should/not/travel"));
    // The child really is the temp HOME, not the harness's own.
    assert.ok(result.stdout.includes(`HOME=${cli.home}`));
  } finally {
    cli.dispose();
  }
});

test("stdin reaches the child, for a spec piped with --spec-file - (D25)", () => {
  const cli = fakeCli({});
  try {
    cli.responder("orca-ide", 'read -r line; printf "got:%s\\n" "$line"; exit 0');
    const result = runCli(join(cli.dir, "orca-ide"), ["worker-start", "--spec-file", "-"], {
      env: cli.env,
      input: '{"name":"worker"}\n',
    });
    assert.equal(result.exit, 0);
    assert.equal(result.stdout, 'got:{"name":"worker"}\n');
  } finally {
    cli.dispose();
  }
});

test("a hung child is killed and reported as a timeout, not as an exit code", () => {
  const cli = fakeCli({});
  try {
    cli.responder("orca-ide", "sleep 30");
    const started = Date.now();
    const result = runCli(join(cli.dir, "orca-ide"), ["--hang"], { env: cli.env, timeoutMs: 200 });
    assert.ok(Date.now() - started < 10_000, "the timeout fired instead of waiting for the child");
    assert.equal(result.exit, null);
    assert.equal(result.spawnError, "ETIMEDOUT");
  } finally {
    cli.dispose();
  }
});

// ------------------------------------------------------------------ argument safety

test("two-word tokens arrive as separate argv entries; a spaced value arrives whole, unsplit by any shell", () => {
  const cli = fakeCli({
    "orca-ide": {
      [JSON.stringify(["bot", "tools", "add", "--team", "two words value", "--agent", "claude"])]: {
        stdout: "added\n",
      },
    },
  });
  try {
    const result = runCli(join(cli.dir, "orca-ide"), ["bot", "tools", "add", "--team", "two words value", "--agent", "claude"], {
      env: cli.env,
    });
    assert.equal(result.exit, 0);
    assert.equal(result.stdout, "added\n");
    // A shell would have split the spaced value into extra entries; the fake only
    // answers an exact argv match, so a split would not have matched (exit 127).
    assert.equal(
      JSON.stringify(cli.calls().at(-1)?.args),
      JSON.stringify(["bot", "tools", "add", "--team", "two words value", "--agent", "claude"]),
    );
  } finally {
    cli.dispose();
  }
});

// --------------------------------------------------------------------------- results

test("a non-zero exit is a result, not an exception, with both output channels", () => {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(["boom"])]: { stdout: "out\n", stderr: "err\n", exit: 2 } } });
  try {
    const result = runCli(join(cli.dir, "orca-ide"), ["boom"], { env: cli.env });
    assert.deepEqual(result, { exit: 2, stdout: "out\n", stderr: "err\n" });
  } finally {
    cli.dispose();
  }
});

test("a missing executable reports exit null and the spawn reason, which no non-zero exit imitates", () => {
  const cli = fakeCli({});
  try {
    const result = runCli(join(cli.dir, "not-installed"), [], { env: cli.env });
    assert.equal(result.exit, null);
    assert.equal(result.spawnError, "ENOENT");
  } finally {
    cli.dispose();
  }
});

// -------------------------------------------------------------------------- envelope

test("an ok envelope yields its result", () => {
  const cli = fakeCli({
    "orca-ide": { [JSON.stringify(["plugin", "test", "."])]: { stdout: '{"ok":true,"result":{"passed":true}}\n' } },
  });
  try {
    const envelope = runOrcaJson(["plugin", "test", "."], { env: { ...cli.env, ORCA_CLI_COMMAND: join(cli.dir, "orca-ide") } });
    assert.deepEqual(envelope, { ok: true, result: { passed: true } });
    assert.deepEqual(cli.calls(), [{ command: "orca-ide", args: ["plugin", "test", "."] }]);
  } finally {
    cli.dispose();
  }
});

test("the ways a JSON command can go wrong stay different reasons", () => {
  const cli = fakeCli({
    "orca-ide": {
      // A non-zero exit whose stdout still carries the host's own answer: the
      // live CLI answers a bad call this way, so stdout is parsed first.
      [JSON.stringify(["bad"])]: {
        stdout: '{"id":"local","ok":false,"error":{"code":"invalid_argument","message":"Unknown flag --bogus for command: agent installed"}}\n',
        stderr: "",
        exit: 1,
      },
      // A non-zero exit with nothing parseable anywhere.
      [JSON.stringify(["crash"])]: { stdout: "", stderr: "segfault output\n", exit: 2 },
      // Exit 0 with text that is not JSON.
      [JSON.stringify(["chatty"])]: { stdout: "warning: a thing happened\n" },
      // JSON with no ok field at all.
      [JSON.stringify(["shapeless"])]: { stdout: '{"result":42}\n' },
      // An ok answer that still exited non-zero: an envelope this contradictory
      // is not a success.
      [JSON.stringify(["contradictory"])]: { stdout: '{"ok":true,"result":{}}\n', exit: 3 },
    },
  });
  const env = { ...cli.env, ORCA_CLI_COMMAND: join(cli.dir, "orca-ide") };
  try {
    const hostSaid = runOrcaJson(["bad"], { env });
    assert.equal(hostSaid.ok, false);
    if (hostSaid.ok === false) {
      // The host's words survive: the owner can act on this line, and "exited 1"
      // is not information (D44).
      assert.ok(hostSaid.reason.includes("Unknown flag --bogus"), hostSaid.reason);
      assert.ok(hostSaid.reason.includes("invalid_argument"), hostSaid.reason);
      assert.ok(hostSaid.reason.includes("exited 1"), hostSaid.reason);
    }

    const crash = runOrcaJson(["crash"], { env });
    assert.equal(crash.ok, false);
    assert.match((crash as { reason: string }).reason, /exited 2 without a JSON answer/);

    const chatty = runOrcaJson(["chatty"], { env });
    assert.match((chatty as { reason: string }).reason, /did not answer with JSON$/);

    const shapeless = runOrcaJson(["shapeless"], { env });
    assert.match((shapeless as { reason: string }).reason, /without an ok field/);

    const contradictory = runOrcaJson(["contradictory"], { env });
    assert.match((contradictory as { reason: string }).reason, /exited 3 while answering ok/);

    // Every reason is pairwise distinct: none of these collapses into another.
    const reasons = [hostSaid, crash, chatty, shapeless, contradictory].map(
      (envelope) => (envelope as { reason: string }).reason,
    );
    assert.equal(new Set(reasons).size, reasons.length);
  } finally {
    cli.dispose();
  }
});

test("a command that never started is a reason of its own, not an exit code", () => {
  const tree = tempTree("aps-cli-spawn-");
  try {
    // A script whose interpreter is missing: the candidate resolves (it exists
    // and is executable) and dies in exec, which is not any exit code.
    tree.write("bin/orca-ide", "#!/nonexistent/interpreter\necho hi\n", 0o755);
    const envelope = runOrcaJson(["agent", "installed", "--json"], {
      env: { PATH: join(tree.dir, "bin"), HOME: join(tree.dir, "home") },
    });
    assert.equal(envelope.ok, false);
    const reason = (envelope as { reason: string }).reason;
    assert.match(reason, /did not run \(ENOENT\)/);
  } finally {
    tree.remove();
  }
});

test("an ok:false envelope with a plain-string error still carries its message", () => {
  const cli = fakeCli({
    "orca-ide": { [JSON.stringify(["old"])]: { stdout: '{"ok":false,"error":"the old shape"}\n' } },
  });
  try {
    const envelope = runOrcaJson(["old"], { env: { ...cli.env, ORCA_CLI_COMMAND: join(cli.dir, "orca-ide") } });
    assert.equal(envelope.ok, false);
    assert.match((envelope as { reason: string }).reason, /the old shape/);
  } finally {
    cli.dispose();
  }
});

// ---------------------------------------------------------------------- D40 agreement

test("the Node resolver and dev/orca-cli.sh agree on every case of the matrix", () => {
  type MatrixCase = {
    name: string;
    setup: (tree: TempTree) => Record<string, string>;
    expect: "env" | "home" | "path" | "fails";
  };
  const cases: MatrixCase[] = [
    {
      name: "env command wins",
      setup: (tree) => {
        const command = shim(tree, "elsewhere/cli", "env");
        shim(tree, "home/.local/bin/orca-ide", "home");
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree, { ORCA_CLI_COMMAND: command });
      },
      expect: "env",
    },
    {
      name: "empty env command is unset",
      setup: (tree) => {
        shim(tree, "home/.local/bin/orca-ide", "home");
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree, { ORCA_CLI_COMMAND: "" });
      },
      expect: "home",
    },
    {
      name: "home beats PATH",
      setup: (tree) => {
        shim(tree, "home/.local/bin/orca-ide", "home");
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree);
      },
      expect: "home",
    },
    {
      name: "PATH answers when home is absent",
      setup: (tree) => {
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree);
      },
      expect: "path",
    },
    {
      name: "nothing anywhere fails loudly",
      setup: (tree) => resolutionEnv(tree),
      expect: "fails",
    },
    {
      name: "a non-executable named command fails, not falls through",
      setup: (tree) => {
        tree.write("elsewhere/cli", "#!/bin/sh\necho env\n", 0o644);
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree, { ORCA_CLI_COMMAND: join(tree.dir, "elsewhere", "cli") });
      },
      expect: "fails",
    },
    {
      name: "an executable directory as named command fails, not falls through",
      setup: (tree) => {
        makeDir(tree, "elsewhere/cli");
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree, { ORCA_CLI_COMMAND: join(tree.dir, "elsewhere", "cli") });
      },
      expect: "fails",
    },
    {
      name: "an executable directory at the home step is skipped by both",
      setup: (tree) => {
        makeDir(tree, "home/.local/bin/orca-ide");
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree);
      },
      expect: "path",
    },
    {
      name: "a non-executable file at the home step is skipped by both",
      setup: (tree) => {
        tree.write("home/.local/bin/orca-ide", "#!/bin/sh\necho home\n", 0o644);
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree);
      },
      expect: "path",
    },
    {
      name: "an env with no HOME skips the home step in both",
      setup: (tree) => {
        // The point of this row: no HOME must not resurrect a home step from the
        // live account. Only the PATH stand-in may answer.
        shim(tree, "bin/orca-ide", "path");
        return { PATH: join(tree.dir, "bin") };
      },
      expect: "path",
    },
  ];

  for (const testCase of cases) {
    const tree = tempTree("aps-cli-agree-");
    try {
      const env = testCase.setup(tree);

      let nodeLabel: string;
      try {
        nodeLabel = nodeResolve(env);
      } catch (error) {
        assert.ok(error instanceof OrcaCliNotFoundError, `${testCase.name}: Node threw the wrong error`);
        nodeLabel = "fails";
      }

      const shell = shellResolve(env);
      const shellLabel =
        shell.exit === 0 && ["env", "home", "path"].includes(shell.stdout.trim()) ? shell.stdout.trim() : "fails";

      assert.equal(nodeLabel, testCase.expect, `${testCase.name}: Node answer`);
      assert.equal(shellLabel, testCase.expect, `${testCase.name}: shell answer`);
      assert.equal(shellLabel, nodeLabel, `${testCase.name}: the two resolvers disagree`);
    } finally {
      tree.remove();
    }
  }
});

test("the npm scripts keep using the shell resolver this test pins against Node", () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };
  for (const script of ["setup", "test", "validate"]) {
    assert.match(pkg.scripts[script] ?? "", /dev\/orca-cli\.sh/, `npm run ${script} must resolve through dev/orca-cli.sh`);
  }
});

// --------------------------------------------------------------- protected-root proof

test("resolution with the real HOME probes nothing under a protected root (S4 merge condition)", () => {
  const tree = tempTree("aps-cli-realhome-");
  try {
    // Resolution with the live HOME may stat a candidate path; it must never run
    // anything, and it must never name anything under Orca's own state. Nothing
    // is executed here at all: resolution is a stat, and the candidates are the
    // live home binary or the temp stand-in.
    shim(tree, "bin/orca-ide", "path");
    const env = { HOME: homedir(), PATH: join(tree.dir, "bin") };
    const resolved = resolveOrcaCli(env);
    assert.ok(
      resolved === join(homedir(), ".local", "bin", "orca-ide") || resolved === join(tree.dir, "bin", "orca-ide"),
      `resolution named an unexpected candidate: ${resolved}`,
    );
    for (const root of protectedRoots()) {
      assert.ok(!resolved.startsWith(root + "/"), `resolution named a candidate under a protected root: ${resolved}`);
    }
  } finally {
    tree.remove();
  }
});

test("a harness child never carries a real home, Orca state or profile path (S4 merge condition)", () => {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(["--probe"])]: { stdout: "probe\n" } } });
  try {
    const result = runCli(join(cli.dir, "orca-ide"), ["--probe"], {
      env: {
        PATH: cli.dir,
        HOME: cli.home,
        ORCA_USER_DATA_PATH: "/tmp/aps-fake-profile",
        ORCA_SESSION_ID: "session-1",
      },
    });
    assert.equal(result.exit, 0);
    const child = childEnv({
      PATH: cli.dir,
      HOME: cli.home,
      ORCA_USER_DATA_PATH: "/tmp/aps-fake-profile",
      ORCA_SESSION_ID: "session-1",
    });
    const realHome = homedir();
    for (const value of Object.values(child)) {
      if (typeof value !== "string") continue;
      for (const root of protectedRoots()) {
        assert.ok(!value.includes(root), `a protected root must never reach a child: ${root}`);
      }
    }
    assert.ok(!result.stdout.includes(realHome));
  } finally {
    cli.dispose();
  }
});
