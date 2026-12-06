// The build entry for dist/worker.mjs. Slice S6 replaces this file with
// src/worker/main.ts, which adds the plugin-check guard, the status-bar text,
// the panel request handlers and the MCP health probe.

import type { OrcaWorkerApi } from "orca/worker";

export default function activate(orca: OrcaWorkerApi): void {
  orca.log("agent-profiles: loaded");
}
