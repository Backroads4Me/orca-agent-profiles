// The CLI layer's tests: the three-step resolution with its loud failure, the D18
// child env proven from inside the child, argv passed through without shell parsing,
// the JSON envelope's failure reasons kept apart with the host's own words, and the
// agreement between this module and `dev/orca-cli.sh` that makes one of them the
// single truth (D40).
//
// Every executable involved is a stand-in in a temp tree with a temp HOME. No test
// reaches the Orca install, a bot folder or `$HOME/.orca`: loading the harness puts
// the process in test mode, where `src/shared/cli.ts` refuses the real home and any
// program outside the temp directory, and the last tests here prove that refusal
// fires, using decoys that are harmless if it ever stops firing.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  cliCandidates,
  childEnv,
  LiveHostRefusedError,
  noExitText,
  OrcaCliNotFoundError,
  resolveOrcaCli,
  runCli,
  runCliAsync,
  runOrcaJson,
  readEnvelope,
} from "../src/shared/cli.ts";
import { isTestMode, protectedRoots } from "../src/shared/paths-node.ts";
import { fakeCli } from "../dev/fake-cli.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";
import { importSpecifiers, relativeImports } from "./import-graph.ts";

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

test("the asynchronous runner preserves argv and the child environment boundary", async () => {
  const tree = tempTree("aps-cli-async-");
  try {
    const command = tree.write("fake", "#!/bin/sh\nprintf '%s|%s|%s' \"$1\" \"$HOME\" \"${ORCA_SESSION_ID-unset}\"\n", 0o755);
    const env = { HOME: tree.dir, PATH: tree.dir, ORCA_SESSION_ID: "not-for-child" };
    const result = await runCliAsync(command, ["two words"], { env, timeoutMs: 1000 });
    assert.equal(result.exit, 0);
    assert.equal(result.stdout, `two words|${tree.dir}|unset`);
    assert.throws(() => runCliAsync("/bin/sh", [], { env }), LiveHostRefusedError);
  } finally {
    tree.remove();
  }
});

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

test("a non-executable file is not a candidate at any of the three steps", () => {
  // Step 1: a named command that is a plain file throws rather than falling through.
  const named = tempTree("aps-cli-noexec-env-");
  try {
    const command = named.write("elsewhere/cli", "#!/bin/sh\necho env\n", 0o644);
    shim(named, "bin/orca-ide", "path");
    assert.throws(() => resolveOrcaCli(resolutionEnv(named, { ORCA_CLI_COMMAND: command })), OrcaCliNotFoundError);
  } finally {
    named.remove();
  }

  // Step 2: a plain file at the home candidate is skipped for PATH.
  const home = tempTree("aps-cli-noexec-home-");
  try {
    home.write("home/.local/bin/orca-ide", "#!/bin/sh\necho home\n", 0o644);
    shim(home, "bin/orca-ide", "path");
    assert.equal(resolveOrcaCli(resolutionEnv(home)), join(home.dir, "bin", "orca-ide"));
  } finally {
    home.remove();
  }

  // Step 3: a plain file in an earlier PATH entry is skipped for the executable one
  // after it, and a PATH holding only a plain file resolves nothing. Exec would refuse
  // the plain file with EACCES, so "resolving" it would fail at run time instead.
  const path = tempTree("aps-cli-noexec-path-");
  try {
    path.write("first/orca-ide", "#!/bin/sh\necho first\n", 0o644);
    shim(path, "second/orca-ide", "second");
    const env = { HOME: join(path.dir, "home"), PATH: `${join(path.dir, "first")}:${join(path.dir, "second")}` };
    assert.equal(resolveOrcaCli(env), join(path.dir, "second", "orca-ide"));
    assert.throws(() => resolveOrcaCli({ HOME: join(path.dir, "home"), PATH: join(path.dir, "first") }), OrcaCliNotFoundError);
  } finally {
    path.remove();
  }
});

test("an executable directory in an earlier PATH entry is skipped for the file after it", () => {
  const tree = tempTree("aps-cli-dir-path-order-");
  try {
    makeDir(tree, "first/orca-ide");
    shim(tree, "second/orca-ide", "second");
    const env = { HOME: join(tree.dir, "home"), PATH: `${join(tree.dir, "first")}:${join(tree.dir, "second")}` };
    assert.equal(resolveOrcaCli(env), join(tree.dir, "second", "orca-ide"));
  } finally {
    tree.remove();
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
    assert.equal(result.signal, undefined, "the timeout's own kill is the timeout, not a stray signal");
    assert.equal(noExitText(result), "timed out");
  } finally {
    cli.dispose();
  }
});

test("a child that floods the output cap is a failed run, never a crash", () => {
  const cli = fakeCli({});
  try {
    // 2 MiB on stdout against the explicit 1 MiB cap: the caller gets a result it can
    // report as a failed gather, not an exception from the child's output volume.
    cli.responder("orca-ide", "yes | head -c 2000000");
    const result = runCli(join(cli.dir, "orca-ide"), ["--flood"], { env: cli.env, timeoutMs: 20_000 });
    assert.equal(result.exit, null, "an output overflow is reported through the no-exit path");
    assert.equal(result.spawnError, "ENOBUFS");
    assert.equal(noExitText(result), "did not run (ENOBUFS)");
  } finally {
    cli.dispose();
  }
});

test("a child killed by a signal that is not the timeout is reported by its signal, never as ETIMEDOUT", () => {
  const cli = fakeCli({});
  try {
    // SIGTERM is the signal the timeout itself sends, so it is the case a signal-based
    // guess would get wrong; SIGKILL is the out-of-memory killer's.
    for (const signal of ["TERM", "KILL"]) {
      cli.responder("orca-ide", `kill -${signal} $$`);
      const result = runCli(join(cli.dir, "orca-ide"), ["--die"], { env: cli.env, timeoutMs: 20_000 });
      assert.equal(result.exit, null, `SIG${signal}: no exit code`);
      assert.equal(result.signal, `SIG${signal}`);
      assert.notEqual(result.spawnError, "ETIMEDOUT", `SIG${signal} is not a timeout`);
      assert.equal(result.spawnError, undefined, `SIG${signal}: the child did start`);
      assert.equal(noExitText(result), `was killed by SIG${signal}`);
    }

    // And runOrcaJson says the same, not "did not run".
    cli.responder("orca-ide", "kill -KILL $$");
    const envelope = runOrcaJson(["agent", "installed", "--json"], { env: { ...cli.env, ORCA_CLI_COMMAND: join(cli.dir, "orca-ide") } });
    assert.deepEqual(envelope, { ok: false, reason: "orca-ide agent installed --json was killed by SIGKILL" });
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

test("an ok:false error with only a code reports the code, and one with neither says the host failed", () => {
  const answer = (error: unknown, exit = 1) => readEnvelope(["agent", "installed", "--json"], { exit, stdout: JSON.stringify({ ok: false, error }), stderr: "" });
  assert.deepEqual(answer({ code: "E_NOT_SIGNED_IN" }), { ok: false, reason: "orca-ide agent installed --json: E_NOT_SIGNED_IN (exited 1)" });
  assert.deepEqual(answer({ code: "E_NOT_SIGNED_IN", message: "" }), { ok: false, reason: "orca-ide agent installed --json: E_NOT_SIGNED_IN (exited 1)" }, "an empty message is no message");
  assert.deepEqual(answer({ code: "E_X", message: "sign in first" }, 0), { ok: false, reason: "orca-ide agent installed --json: E_X: sign in first" });
  assert.deepEqual(answer({}), { ok: false, reason: "orca-ide agent installed --json: the host reported a failure (exited 1)" });
  assert.deepEqual(answer({ code: 7 }), { ok: false, reason: "orca-ide agent installed --json: the host reported a failure (exited 1)" }, "a code that is not a string says nothing");
  assert.deepEqual(answer(undefined), { ok: false, reason: "orca-ide agent installed --json: the host reported a failure (exited 1)" });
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
      name: "a bare-name named command fails in both, even with that name on PATH",
      setup: (tree) => {
        // `exec` would have found it on PATH; both refuse a bare name instead.
        shim(tree, "home/.local/bin/orca-ide", "home");
        shim(tree, "bin/orca-ide", "path");
        return resolutionEnv(tree, { ORCA_CLI_COMMAND: "orca-ide" });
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
      name: "a non-executable file in an earlier PATH entry is skipped by both",
      setup: (tree) => {
        tree.write("first/orca-ide", "#!/bin/sh\necho first\n", 0o644);
        shim(tree, "bin/orca-ide", "path");
        return { HOME: join(tree.dir, "home"), PATH: `${join(tree.dir, "first")}:${join(tree.dir, "bin")}` };
      },
      expect: "path",
    },
    {
      name: "an executable directory in an earlier PATH entry is skipped by both",
      setup: (tree) => {
        makeDir(tree, "first/orca-ide");
        shim(tree, "bin/orca-ide", "path");
        return { HOME: join(tree.dir, "home"), PATH: `${join(tree.dir, "first")}:${join(tree.dir, "bin")}` };
      },
      expect: "path",
    },
    {
      name: "a PATH holding only a non-executable file fails in both",
      setup: (tree) => {
        tree.write("bin/orca-ide", "#!/bin/sh\necho path\n", 0o644);
        return resolutionEnv(tree);
      },
      expect: "fails",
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

/** Every relative module a source file imports, followed transitively, as absolute paths. */
function importGraph(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry) || !existsSync(entry)) return seen;
  seen.add(entry);
  const source = readFileSync(entry, "utf8");
  for (const specifier of relativeImports(source)) {
    importGraph(join(dirname(entry), specifier), seen);
  }
  return seen;
}

test("every test file that can reach the CLI layer loads the harness, so it runs in test mode", () => {
  // Test mode is per process and node:test runs each file in its own, so the guard
  // is only as good as the files that switch it on. A test file whose imports reach
  // `src/shared/cli.ts` can spawn a program, so it must import the fixtures or the
  // fake CLI, both of which turn test mode on.
  assert.ok(isTestMode(), "this process must be in test mode");
  const cliModule = join(repoRoot, "src", "shared", "cli.ts");
  const harness = [join(repoRoot, "dev", "fixtures.ts"), join(repoRoot, "dev", "fake-cli.ts")];
  const testsDir = join(repoRoot, "tests");
  const testFilePattern = /\.test\.tsx?$/;
  assert.ok(testFilePattern.test("panel.test.tsx"), "the import walk includes .test.tsx files alongside .test.ts");
  const reaching: string[] = [];
  for (const name of readdirSync(testsDir).filter((file) => testFilePattern.test(file))) {
    const graph = importGraph(join(testsDir, name));
    if (!graph.has(cliModule)) continue;
    reaching.push(name);
    assert.ok(harness.some((module) => graph.has(module)), `${name} reaches the CLI layer without loading the test harness`);
  }
  // The walk itself must work: the two files known to spawn through the CLI layer are found.
  for (const name of ["cli.test.ts", "model-sources.test.ts"]) {
    assert.ok(reaching.includes(name), `the import walk missed ${name}`);
  }
});

test("under test mode, resolution refuses the real home before probing anything in it", () => {
  const tree = tempTree("aps-cli-realhome-");
  try {
    shim(tree, "bin/orca-ide", "path");
    // The refusal comes first, so the live home binary is not even stat'ed. Without
    // it, this call would hand back the real ~/.local/bin/orca-ide.
    assert.throws(
      () => resolveOrcaCli({ HOME: homedir(), PATH: join(tree.dir, "bin") }),
      (error: unknown) => error instanceof LiveHostRefusedError && /real home directory/.test(error.message),
    );
  } finally {
    tree.remove();
  }
});

test("under test mode, neither resolution nor a run reaches a program outside the temp directory", () => {
  // /bin/true is the decoy: outside the temp directory, so the guard must refuse it,
  // and harmless if the guard ever stops refusing, so this proof cannot itself touch
  // the live host. The real orca-ide resolves into Orca's install folder, which is
  // outside the temp directory in exactly the same way.
  const decoy = "/bin/true";
  assert.ok(existsSync(decoy), "the decoy must exist for this proof to mean anything");
  const tree = tempTree("aps-cli-decoy-");
  try {
    shim(tree, "bin/orca-ide", "path");
    assert.throws(() => resolveOrcaCli(resolutionEnv(tree, { ORCA_CLI_COMMAND: decoy })), LiveHostRefusedError);
    // A stand-in path that is a symlink out of the temp directory is refused on its
    // real path, which is how the live ~/.local/bin/orca-ide reaches the install.
    mkdirSync(join(tree.dir, "linked"), { recursive: true });
    symlinkSync(decoy, join(tree.dir, "linked", "orca-ide"));
    assert.throws(() => resolveOrcaCli({ HOME: join(tree.dir, "home"), PATH: join(tree.dir, "linked") }), LiveHostRefusedError);
    assert.throws(() => runCli(decoy, [], { env: resolutionEnv(tree) }), LiveHostRefusedError, "a path outside temp is not run");
    assert.throws(() => runCli("true", [], { env: { PATH: "/bin", HOME: join(tree.dir, "home") } }), LiveHostRefusedError, "a bare name found outside temp is not run");
    // A stand-in inside the temp tree still runs, so the guard is not refusing everything.
    assert.equal(runCli(join(tree.dir, "bin", "orca-ide"), ["ok"], { env: resolutionEnv(tree) }).stdout, "path ok");
  } finally {
    tree.remove();
  }
});

test("a harness child never carries a real home, Orca state or profile path, seen from inside the child (S4 merge condition)", () => {
  // The parent env is seeded with the real home and every protected root, under the
  // names a real session or shell carries them. The child prints the environment it
  // really got, so this fails if `childEnv` passes its input through or if `runCli`
  // hands the child anything but `childEnv`'s answer.
  const cli = fakeCli({});
  try {
    cli.responder("orca-ide", "env; exit 0");
    const realHome = homedir();
    const roots = protectedRoots();
    const profile = join(cli.dir, "profile");
    const seeded: Record<string, string | undefined> = {
      ...cli.env,
      // A system PATH only: the harness's own PATH may name directories under the real home.
      PATH: `${cli.dir}:/usr/bin:/bin`,
      ORCA_USER_DATA_PATH: profile,
      XDG_CONFIG_HOME: join(realHome, ".config"),
      ORCA_SESSION_ID: "session-must-not-travel",
      REAL_HOME: realHome,
      ...Object.fromEntries(roots.map((root, at) => [`APS_PROTECTED_ROOT_${at}`, root])),
    };
    const result = runCli(join(cli.dir, "orca-ide"), ["--print"], { env: seeded });
    assert.equal(result.exit, 0);
    const lines = result.stdout.split("\n").filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line));
    const received = new Map(lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    // The working directory is the shell's own, not something the parent passed.
    received.delete("PWD");
    received.delete("OLDPWD");
    assert.ok(roots.length >= 3, "the seed carries the protected roots");
    for (const [name, value] of received) {
      assert.ok(!value.includes(realHome), `${name} carries the real home into the child`);
      for (const root of roots) assert.ok(!value.includes(root), `${name} carries the protected root ${root} into the child`);
    }
    assert.equal(received.get("HOME"), cli.home, "the child's HOME is the temp home");
    assert.equal(received.get("ORCA_USER_DATA_PATH"), profile, "the profile selector is the one the caller chose");
    assert.ok(!received.has("REAL_HOME") && !received.has("XDG_CONFIG_HOME") && !received.has("ORCA_SESSION_ID"));
  } finally {
    cli.dispose();
  }
});

test("under test mode, a run cannot walk around the refusal by omitting PATH (amendment 67)", () => {
  const tree = tempTree("aps-cli-nopath-");
  try {
    const home = join(tree.dir, "home");
    // Each of these once fell through to the platform's default search and ran the
    // live /usr/bin copy. Each is a refusal now: nothing the env names resolves them.
    for (const env of [{ HOME: home }, { HOME: home, PATH: "" }, { HOME: home, PATH: ":" }, {}]) {
      assert.throws(() => runCli("true", [], { env }), LiveHostRefusedError, `true under ${JSON.stringify(env)}`);
      assert.throws(() => runCli("sh", ["-c", "exit 0"], { env }), LiveHostRefusedError, `sh under ${JSON.stringify(env)}`);
    }
    assert.throws(() => runCli("true", [], { env: { HOME: home } }), /bare name true/);
  } finally {
    tree.remove();
  }
  // A bare name the env's PATH resolves to a stand-in still runs, and the stand-in is
  // what runs: the path that was vetted is the path that is executed.
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(["who"])]: { stdout: "stand-in\n" } } });
  try {
    assert.equal(runCli("orca-ide", ["who"], { env: cli.env }).stdout, "stand-in\n");
  } finally {
    cli.dispose();
  }

  // Empty PATH segments must be ignored by findOnPath AND runCli must execute the
  // vetted path rather than handing the bare name to execvp (which reads "" as CWD).
  const decoyDir = existsSync("/usr/bin/true") ? "/usr/bin" : existsSync("/bin/true") ? "/bin" : undefined;
  assert.ok(decoyDir !== undefined, "a system true binary exists for the empty-PATH-segment proof");
  const pathTree = tempTree("aps-cli-empty-seg-");
  const before = process.cwd();
  try {
    shim(pathTree, "fake/true", "FAKE_RAN");
    shim(pathTree, "decoy/true", "CWD_DECOY");
    const fakeDir = join(pathTree.dir, "fake");
    const home = join(pathTree.dir, "home");

    process.chdir(decoyDir);
    assert.equal(
      runCli("true", [], { env: { HOME: home, PATH: `:${fakeDir}` } }).stdout.trim(),
      "FAKE_RAN",
      "runCli executes the vetted temp stand-in rather than letting execvp read empty PATH segment as system CWD",
    );

    process.chdir(join(pathTree.dir, "decoy"));
    assert.throws(
      () => runCli("true", [], { env: { HOME: home, PATH: ":" } }),
      LiveHostRefusedError,
      "findOnPath skips empty segments even when CWD sits inside temp",
    );
    assert.equal(
      runCli("true", [], { env: { HOME: home, PATH: `:${fakeDir}` } }).stdout.trim(),
      "FAKE_RAN",
      "findOnPath skips leading empty segment rather than picking CWD decoy inside temp",
    );
  } finally {
    process.chdir(before);
    pathTree.remove();
  }
});

test("a bare-name ORCA_CLI_COMMAND is refused by both resolvers, even with that file in the working directory", () => {
  const tree = tempTree("aps-cli-barename-");
  const before = process.cwd();
  try {
    shim(tree, "orca-ide", "cwd");
    shim(tree, "bin/orca-ide", "path");
    const env = { HOME: join(tree.dir, "home"), PATH: join(tree.dir, "bin"), ORCA_CLI_COMMAND: "orca-ide" };
    process.chdir(tree.dir);
    assert.throws(() => resolveOrcaCli(env), OrcaCliNotFoundError, "Node would otherwise have taken the file in the working directory");
    const shell = spawnSync("/bin/sh", [RESOLVER], { env, encoding: "utf8" });
    assert.equal(shell.status, 127, "the shell would otherwise have exec'd the PATH copy");
    assert.equal(shell.stdout, "");
    assert.match(shell.stderr, /must name the CLI by path/);
  } finally {
    process.chdir(before);
    tree.remove();
  }
});

test("dev/orca-cli.sh forwards every argument whole at each of its three steps, as the Node layer does", () => {
  // Spaces, an empty argument, a glob, quotes, a dollar sign, a tab and a newline:
  // an unquoted $@ at any step splits, drops or expands one of these.
  const args = ["two words", "", "*", `a"b'c`, "$HOME", "--flag=x y", "tab\there", "new\nline", "-n", "--"];
  const printer = "#!/bin/sh\nprintf '%s\\0' \"$@\"\n";
  for (const step of ["env", "home", "path"] as const) {
    const tree = tempTree("aps-cli-args-");
    try {
      let env: Record<string, string>;
      if (step === "env") env = resolutionEnv(tree, { ORCA_CLI_COMMAND: tree.write("elsewhere/cli", printer, 0o755) });
      else {
        tree.write(step === "home" ? "home/.local/bin/orca-ide" : "bin/orca-ide", printer, 0o755);
        env = resolutionEnv(tree);
      }
      const shell = spawnSync("/bin/sh", [RESOLVER, ...args], { env, encoding: "utf8", cwd: tree.dir });
      assert.equal(shell.status, 0, `${step}: ${shell.stderr}`);
      assert.deepEqual(shell.stdout.split("\0").slice(0, -1), args, `${step}: dev/orca-cli.sh changed an argument`);
      assert.deepEqual(runCli(resolveOrcaCli(env), args, { env }).stdout.split("\0").slice(0, -1), args, `${step}: the Node layer changed an argument`);
    } finally {
      tree.remove();
    }
  }
});

test("the import walk reads every form a module loads another with", () => {
  const source = [
    'import { a } from "./double.ts";',
    "import { b } from './single.ts';",
    "import type { C } from \"./types.ts\";",
    'import "./side-effect.ts";',
    "export * from './re-export.ts';",
    "const lazy = await import('./dynamic.ts');",
    "const late = await import(\n  \u0060./template.ts\u0060\n);",
    'import zod from "zod";',
  ].join("\n");
  assert.deepEqual(importSpecifiers(source), ["./double.ts", "./single.ts", "./types.ts", "./side-effect.ts", "./re-export.ts", "./dynamic.ts", "./template.ts", "zod"]);
  assert.deepEqual(relativeImports(source).length, 7);
});
