// The build entry for dist/worker.mjs. Slice S6 replaces this file's body: it adds the
// plugin-check guard, the team-file resolution behind the status bar item, the panel
// request handlers and the MCP health probe.

import type { OrcaWorkerApi } from "orca/worker";

/** The command `contributes.statusBarItems` names, and the palette entry beside it. */
export const OPEN_TEAM_COMMAND = "agent-profiles.openTeam";

/**
 * The status bar item's command. Slice S6 opens the current team file here when that
 * file lies inside an Orca workspace; until then the command answers with the panel's
 * name and location, which is the fallback a status bar command has when it cannot
 * open anything. A returned string is shown as it is.
 */
function openTeam(): string {
  return "Agent Profiles: open the Agent Profiles panel in the right sidebar to see the team.";
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.commands.register(OPEN_TEAM_COMMAND, () => openTeam());
  orca.log("agent-profiles: loaded");
}
