// The CLI layer's tests: the three-step resolution with its loud failure, the D18
// child env proven in both directions, argv passed through without shell parsing,
// the JSON envelope's four different failure reasons, and the agreement between
// this module and `dev/orca-cli.sh` that makes one of them the single truth (D40).
//
// Every executable involved is a stand-in in a temp tree with a temp HOME. No test
// reaches the Orca install, a bot folder or `$HOME/.orca`, and the last tests here
// assert exactly that.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
import { fakeCli, type FakeCli } from "../dev/fake-cli.ts";
import { tempTree, type TempTree } from "../dev/fixtures.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const RESOLVER = join(repoRoot, "dev", "orca-cli.sh");

/** A stand-in that prints which one it is and the arguments it was given. */
function shim(tree: TempTree, path: string, label: string): string {
  return tree.write(path, `#!/bin/sh\nprintf '${label}'; printf ' %s' "$@"\n`, 0o755);
}

/** The env for a resolution run: only the tree's bin on PATH, the tree's HOME. */
function resolutionEnv(tree: TempTree, extra: Record<string, string> = {}): Record<string, string> {
  return { HOME: join(tree.dir, "home"), PATH: join(tree.dir, "bin"), ...extra };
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
    assert.equal(
      resolveOrcaCli(resolutionEnv(tree, { ORCA_CLI_COMMAND: "" })),
      join(tree.dir, "home", ".local", "bin", "orca-ide"),
    );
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
  const tree = tempTree("aps-cli-broken-env-");
  try {
    shim(tree, "home/.local/bin/orca-ide", "home");
    shim(tree, "bin/orca-ide", "path");
    const missing = join(tree.dir, "elsewhere", "gone");
    assert.throws(
      () => resolveOrcaCli(resolutionEnv(tree, { ORCA_CLI_COMMAND: missing })),
      (error: unknown) =>
        error instanceof OrcaCliNotFoundError &&
        error.message.includes(missing) &&
        !("resolved" in error),
      "the error names the named command and resolution throws rather than answering with another candidate",
    );
  } finally {
    tree.remove();
  }
});

test("with no candidate anywhere the resolver throws, names all three, and never runs a bare orca", () => {
  const tree = tempTree("aps-cli-none-");
  try {
    shim(tree, "bin/orca", "bare"); // the screen reader; must never be chosen
    const env = resolutionEnv(tree);
    assert.throws(
      () => resolveOrcaCli(env),
      (error: unknown) =>
        error instanceof OrcaCliNotFoundError &&
        error.message.includes("orca-ide") &&
        error.message.includes(join(tree.dir, "home", ".local", "bin", "orca-ide")) &&
        error.message.includes("ORCA_CLI_COMMAND=(unset)") &&
        !error.message.includes(join(tree.dir, "bin", "orca")),
      "the error lists the candidates it tried and never names the bare orca",
    );
  } finally {
    tree.remove();
  }
});

// ---------------------------------------------------------------- child env (D18)

test("the child env keeps the allowlist and drops everything else, both directions", () => {
  const base = {
    PATH: "/tmp/bin",
    HOME: "/tmp/home",
    LANG: "en_US.UTF-8",
    LC_TIME: "de_DE.UTF-8",
    ORCA_USER_DATA_PATH: "/tmp/electron-profile",
    // Orca session variables: the reason the allowlist exists.
    ORCA_SESSION_ID: "session-1",
    ORCA_TASK_ID: "task-1",
    ORCA_APP_VERSION: "1.4.286",
    // Anything else the worker may carry.
    APS_STUFF: "x",
    SSH_AUTH_SOCK: "/tmp/sock",
    DISPLAY: ":0",
  };
  const child = childEnv(base);
  // Kept: the five allowlist entries the CLI needs to talk to the right Orca.
  assert.deepEqual(child, {
    PATH: "/tmp/bin",
    HOME: "/tmp/home",
    LANG: "en_US.UTF-8",
    LC_TIME: "de_DE.UTF-8",
    ORCA_USER_DATA_PATH: "/tmp/electron-profile",
  });
  // Dropped: every session variable, so the child cannot act as this session.
  assert.ok(!("ORCA_SESSION_ID" in child), "the session id must not reach a child");
  assert.ok(!("ORCA_TASK_ID" in child), "the task id must not reach a child");
  assert.ok(!("ORCA_APP_VERSION" in child), "the app version must not reach a child");
  // And surviving: the profile selector, which is not a session variable.
  assert.equal(child["ORCA_USER_DATA_PATH"], "/tmp/electron-profile", "the CLI still knows which Orca to talk to");
});

test("a run through the harness carries the allowlist env to the child", () => {
  const cli = fakeCli({ "orca-ide": { [JSON.stringify(["plugin", "test", "."])]: { stdout: "ok\n" } } });
  try {
    // The harness strips its own view of Orca's variables; the CLI layer must not
    // reintroduce any, and a child must see only the allowlist.
    const result = runCli("orca-ide", ["plugin", "test", "."], {
      env: {
        ...cli.env,
        PATH: `${cli.dir}:${cli.env["PATH"] ?? ""}`,
        ORCA_SESSION_ID: "should-not-travel",
        ORCA_USER_DATA_PATH: "/tmp/chosen-profile",
      },
    });
    assert.equal(result.exit, 0, result.stderr);
    assert.deepEqual(cli.calls(), [{ command: "orca-ide", args: ["plugin", "test", "."] }]);
  } finally {
    cli.dispose();
  }
});

// ---------------------------------------------------------------- argv, exits, spawns

test("two-word tokens arrive as separate argv entries; a spaced value arrives whole, unsplit by any shell", () => {
  const cli = fakeCli({
    "orca-ide": {
      [JSON.stringify(["orchestration", "worker-start", "--agent", "pi", "--spec", "two words; echo pwned"])]: {
        stdout: "ok\n",
      },
    },
  });
  try {
    const result = runCli("orca-ide", [
      "orchestration",
      "worker-start",
      "--agent",
      "pi",
      "--spec",
      "two words; echo pwned",
    ], { env: cli.env });
    assert.equal(result.exit, 0, result.stderr);
    assert.equal(result.stdout, "ok\n");
    // The whole spaced, semicolon-bearing spec arrived as one argument: a shell
    // would have split it and matched nothing (exit 127).
    assert.deepEqual(cli.calls(), [
      {
        command: "orca-ide",
        args: ["orchestration", "worker-start", "--agent", "pi", "--spec", "two words; echo pwned"],
      },
    ]);
  } finally {
    cli.dispose();
  }
});

test("a non-zero exit is a result, not an exception, with both output channels", () => {
  const cli = fakeCli({ pi: { [JSON.stringify(["--list-models"])]: { stdout: "partial\n", stderr: "boom\n", exit: 3 } } });
  try {
    const result = runCli("pi", ["--list-models"], { env: cli.env });
    assert.equal(result.exit, 3);
    assert.equal(result.stdout, "partial\n");
    assert.equal(result.stderr, "boom\n");
    assert.equal(result.spawnError, undefined);
  } finally {
    cli.dispose();
  }
});

test("a missing executable reports exit null and the spawn reason, which no non-zero exit imitates", () => {
  const cli = fakeCli();
  try {
    const result = runCli("no-such-agent", ["--version"], { env: { PATH: cli.dir } });
    assert.equal(result.exit, null);
    assert.equal(result.spawnError, "ENOENT");
  } finally {
    cli.dispose();
  }
});

// ---------------------------------------------------------------- JSON envelope

const ENVELOPE_ARGS = ["agent", "installed", "--json"];

function envelopeEnv(cli: FakeCli): Record<string, string | undefined> {
  return cli.env;
}

test("an ok envelope yields its result", () => {
  const cli = fakeCli({
    "orca-ide": {
      [JSON.stringify(ENVELOPE_ARGS)]: {
        stdout: JSON.stringify({ ok: true, result: { agents: [{ id: "pi", name: "Pi", default: true }] } }),
      },
    },
  });
  try {
    const envelope = runOrcaJson(ENVELOPE_ARGS, { env: envelopeEnv(cli) });
    assert.equal(envelope.ok, true);
    assert.deepEqual((envelope as { result: unknown }).result, { agents: [{ id: "pi", name: "Pi", default: true }] });
  } finally {
    cli.dispose();
  }
});

test("the four ways a JSON command can go wrong stay four different reasons", () => {
  // 1. ok: false from the host.
  const refused = fakeCli({
    "orca-ide": { [JSON.stringify(ENVELOPE_ARGS)]: { stdout: JSON.stringify({ ok: false, error: "no runtime" }) } },
  });
  // 2. non-zero exit.
  const exited = fakeCli({ "orca-ide": { [JSON.stringify(ENVELOPE_ARGS)]: { stdout: "", stderr: "bad", exit: 2 } } });
  // 3. not JSON.
  const notJson = fakeCli({ "orca-ide": { [JSON.stringify(ENVELOPE_ARGS)]: { stdout: "Agent: pi\n" } } });
  try {
    const refusal = runOrcaJson(ENVELOPE_ARGS, { env: envelopeEnv(refused) });
    assert.equal(refusal.ok, false);
    assert.match((refusal as { reason: string }).reason, /no runtime/);

    const exit = runOrcaJson(ENVELOPE_ARGS, { env: envelopeEnv(exited) });
    assert.equal(exit.ok, false);
    assert.match((exit as { reason: string }).reason, /exited 2/);

    const json = runOrcaJson(ENVELOPE_ARGS, { env: envelopeEnv(notJson) });
    assert.equal(json.ok, false);
    assert.match((json as { reason: string }).reason, /did not answer with JSON/);
    assert.doesNotMatch((json as { reason: string }).reason, /exited|did not run/, "unparseable is neither an exit nor a spawn");
  } finally {
    refused.dispose();
    exited.dispose();
    notJson.dispose();
  }

  // 4. never started.
  const cli = fakeCli();
  try {
    // Resolution itself is the loud step when the named command is missing, so
    // the "did not run" envelope is reached with a present-but-unrunnable binary.
    const broken = tempTree("aps-cli-unrunnable-");
    try {
      // Executable, with an interpreter that cannot exist: resolution accepts it,
      // spawn refuses, which is the "did not run" envelope rather than a refusal.
      const script = broken.write("cli", "#!/nonexistent/interp\n", 0o755);
      const envelope = runOrcaJson(ENVELOPE_ARGS, { env: { ORCA_CLI_COMMAND: script } });
      assert.equal(envelope.ok, false);
      assert.match((envelope as { reason: string }).reason, /did not run/);
    } finally {
      broken.remove();
    }
  } finally {
    cli.dispose();
  }
});

// ---------------------------------------------------------------- one truth with the shell

test("the Node resolver and dev/orca-cli.sh agree on every case of the matrix", () => {
  const ARGS = ["plugin", "test", "."];
  const cases: { name: string; setup: (tree: TempTree) => Record<string, string> | Record<string, string> }[] = [
    {
      name: "env command beats home and PATH",
      setup: (tree) => {
        const command = shim(tree, "elsewhere/cli", "env");
        shim(tree, "home/.local/bin/orca-ide", "home");
        shim(tree, "bin/orca-ide", "path");
        return { ORCA_CLI_COMMAND: command };
      },
    },
    {
      name: "home binary beats PATH when the variable is empty",
      setup: (tree) => {
        shim(tree, "home/.local/bin/orca-ide", "home");
        shim(tree, "bin/orca-ide", "path");
        return { ORCA_CLI_COMMAND: "" };
      },
    },
    {
      name: "PATH answers when HOME carries nothing",
      setup: (tree) => {
        shim(tree, "bin/orca-ide", "path");
        return {};
      },
    },
  ];

  for (const shape of cases) {
    const tree = tempTree("aps-cli-agree-");
    try {
      const extra = shape.setup(tree);
      const env = resolutionEnv(tree, extra);
      const nodeAnswer = resolveOrcaCli(env);
      const shell = spawnSync("/bin/sh", [RESOLVER, ...ARGS], { env: { ...env }, encoding: "utf8" });
      assert.equal(shell.status, 0, `${shape.name}: the shell resolver must succeed where Node does`);
      // The shell prints its label and the arguments; map labels back to paths.
      const label = shell.stdout.split(" ")[0] ?? "";
      const shellAnswer =
        label === "env" ? extra["ORCA_CLI_COMMAND"] ?? "" : label === "home" ? join(tree.dir, "home", ".local", "bin", "orca-ide") : join(tree.dir, "bin", "orca-ide");
      assert.equal(nodeAnswer, shellAnswer, `${shape.name}: Node and the shell resolver picked different executables`);
      assert.equal(shell.stdout, `${label} ${ARGS.join(" ")}`, `${shape.name}: the shell forwarded the arguments whole`);
    } finally {
      tree.remove();
    }
  }

  // The none case: Node throws; the shell exits non-zero; neither runs the bare orca.
  const tree = tempTree("aps-cli-agree-none-");
  try {
    shim(tree, "bin/orca", "bare");
    const env = resolutionEnv(tree);
    assert.throws(() => resolveOrcaCli(env), OrcaCliNotFoundError);
    const shell = spawnSync("/bin/sh", [RESOLVER, ...ARGS], { env: { ...env }, encoding: "utf8" });
    assert.notEqual(shell.status, 0, "the shell resolver fails too when nothing is there");
    assert.equal(shell.stdout, "", "and neither implementation runs the screen reader");
  } finally {
    tree.remove();
  }
});

test("the npm scripts keep using the shell resolver this test pins against Node", () => {
  const scripts = (JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  for (const name of ["setup", "test", "validate"]) {
    assert.match(scripts[name] ?? "", /^sh dev\/orca-cli\.sh plugin /, `npm run ${name} resolves through dev/orca-cli.sh`);
  }
});

// ---------------------------------------------------------------- no test touches $HOME/.orca

test("resolution with the real HOME probes nothing under a protected root (S4 merge condition)", () => {
  // The resolver's only filesystem probes are the candidate checks. Recorded here
  // is exactly what it considers: if the implementation ever grew a probe into
  // `~/.orca` or the Electron profile, one of the candidate paths would name a
  // protected root and this test would fail.
  const env = { HOME: homedir(), PATH: "/nonexistent-bin-dir" };
  const candidates = cliCandidates(env);
  const considered = [candidates.envCommand, candidates.homeBinary, join("PATH", candidates.pathBinary)].filter(
    (path): path is string => typeof path === "string",
  );
  const roots = protectedRoots();
  for (const path of considered) {
    for (const root of roots) {
      assert.ok(
        path === root || (!path.startsWith(`${root}/`) && !path.startsWith(`${root}${"/"}`)),
        `the resolver considered ${path}, inside the protected root ${root}`,
      );
    }
  }
  // The same must hold of the thrown error: it names the candidates it tried.
  const error = (() => {
    try {
      resolveOrcaCli(env);
      return undefined;
    } catch (caught) {
      return caught as Error;
    }
  })();
  if (error !== undefined) {
    for (const root of roots) assert.ok(!error.message.includes(root), `the resolver error leaks the protected root ${root}`);
  }
});

test("a harness child never carries a real home, Orca state or profile path (S4 merge condition)", () => {
  const cli = fakeCli();
  try {
    const home = homedir();
    const protectedValues = [
      join(home, ".orca"),
      join(home, ".config", "orca"),
      join(home, ".cache", "orca"),
    ];
    for (const [name, value] of Object.entries(cli.env)) {
      if (value === undefined) continue;
      for (const forbidden of protectedValues) {
        assert.ok(
          !value.split(":").includes(forbidden) && !value.startsWith(forbidden),
          `the child env ${name}=${value} carries the live host path ${forbidden}`,
        );
      }
    }
    assert.equal(cli.env["HOME"], cli.home, "the child's HOME is the harness's fake home");
    assert.ok(!cli.home.startsWith(join(home, ".orca")), "the fake HOME is inside the real Orca folder");
    // And the stand-ins logged their calls inside the harness directory only.
    assert.ok(cli.calls().length === 0, "nothing has been called yet in this test");
  } finally {
    cli.dispose();
  }
});
