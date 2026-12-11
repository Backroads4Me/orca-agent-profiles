// A worker wired to a stand-in host, with everything it said to the host kept for the caller to
// read. `tests/worker-host.ts` re-exports this for the suites, and `dev/panel-answers.ts` builds
// the panel check's answers with it, so the fixture and the tests ask a worker the same way.
//
// `saveDocument`, `createTeamFromPreset` and `teamAnswer` are exported for the tests that call them
// directly, but no screen calls them: the panel presses a control and Orca delivers a named request
// to the handler `activateWorker` registered. A test that certifies the exported function while the
// handler rebuilds the input on the way through it has certified a function nobody calls, which is
// how an aimed write whose handler dropped the aim stayed green. So every driver of a screen's
// write goes through here, and the handler is in the path.

import type { OrcaWorkerApi, PanelRequestContext } from "orca/worker";

import { activateWorker, type WorkerDeps } from "../src/worker/main.ts";

type Recorded = { method: string; params: unknown };

/** A worker wired to a stand-in host, with everything it said to the host kept for the test to read. */
export type MockOrca = {
  api: OrcaWorkerApi;
  calls: Recorded[];
  logs: string[];
  commands: Map<string, (args: unknown) => unknown>;
  requests: Map<string, (input: unknown, context?: PanelRequestContext) => unknown>;
  /** Every name the worker passed to `orca.panels.handle`, in the order it passed them. The map
   *  above holds one handler per name, so a name registered twice is invisible there: this stand-in
   *  keeps the last one and says nothing about what the real host would keep. */
  registrations: string[];
  /** What the worker sent with `orca.panels.post`, in order: the only way a panel is told to re-read. */
  posts: { event: string; payload?: unknown }[];
  /** What `workspace.list` answers, which is how the open-team test says what Orca has. */
  workspaces: { id: string; kind: "worktree" | "folder"; path: string }[];
  /** Set to make every host call throw, the way a refused or missing method does. */
  failCalls: boolean;
};

export function mockOrca(): MockOrca {
  const mock: MockOrca = {
    // SAFETY: the stand-in `api` is built below and assigned before this function returns, so no
    // caller ever reads it unset.
    api: undefined as unknown as OrcaWorkerApi,
    calls: [],
    logs: [],
    commands: new Map(),
    requests: new Map(),
    registrations: [],
    posts: [],
    workspaces: [],
    failCalls: false,
  };
  const api = {
    api: "1.0",
    commands: {
      register: (commandId: string, handler: (args: unknown) => unknown) => {
        mock.commands.set(commandId, handler);
        return { dispose: () => mock.commands.delete(commandId) };
      },
    },
    panels: {
      handle: (name: string, handler: (input: unknown, context?: PanelRequestContext) => unknown) => {
        mock.registrations.push(name);
        mock.requests.set(name, handler);
        return { dispose: () => mock.requests.delete(name) };
      },
      post: (event: string, payload?: unknown) => {
        mock.posts.push({ event, payload });
      },
    },
    host: {
      has: () => true,
      call: async (method: string, params: unknown) => {
        mock.calls.push({ method, params });
        if (mock.failCalls) throw new Error(`host refused ${method}`);
        if (method === "workspace.list") {
          return {
            workspaces: mock.workspaces.map((row) => ({
              ...row,
              name: row.id,
              branch: null,
              hostId: "local",
              projectId: null,
              project: null,
            })),
            truncated: false,
          };
        }
        if (method === "editor.open") return { opened: true };
        if (method === "statusBar.update") return { ok: true };
        throw new Error(`the worker called a method this test does not answer: ${method}`);
      },
    },
    storage: { get: () => null, set: () => undefined, delete: () => undefined, onDidChange: () => ({ dispose: () => undefined }) },
    log: (message: string) => mock.logs.push(message),
    grantedCapabilities: [],
  };
  // SAFETY: `api` implements the worker-facing half of `OrcaWorkerApi` that these tests exercise;
  // the host rejects any method this stand-in does not answer.
  mock.api = api as unknown as OrcaWorkerApi;
  return mock;
}

/**
 * Deliver `name` to the handler a worker started with these deps registered, and return what it
 * answered. This is the whole difference between testing a function and testing a boundary: the
 * input arrives as one JSON value, exactly as the panel built it, and whatever the handler does to
 * it on the way through is part of what is under test.
 */
export function askWorker<Answer>(deps: WorkerDeps, name: string, input: unknown): Answer {
  const orca = mockOrca();
  activateWorker(orca.api, deps);
  const handler = orca.requests.get(name);
  if (handler === undefined) throw new Error(`the worker registered no handler for ${name}`);
  // SAFETY: the caller supplies `name` and `Answer` together, and the worker registers one
  // handler per request name, so the value that comes back is the one that handler was written
  // to return for that request. Nothing at runtime can pair the two.
  return handler(input) as Answer;
}
