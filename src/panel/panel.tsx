// The build entry for dist/panel.mjs. Slice S8 replaces this file with
// src/panel/panel.tsx, the components panel that lists the team, its lead and its
// members, and with src/panel/panel.check.ts beside it.

import { EmptyState } from "orca";

export default function Panel() {
  return <EmptyState title="Agent Profiles" description="Profiles and teams appear here." icon="bot" />;
}
