// The custom editor for `*.team.json`: what the frame draws.
//
// The entry for `dist/team-editor.html`, built as one IIFE with the stylesheet inlined, so a
// sandboxed frame needs no module loader and no network. `orca` is the global Orca installs
// before any plugin script runs, which is why nothing here imports it: an import would be a
// build failure rather than a resolution the renderer happens to satisfy.
//
// This frame displays a team file and never writes one (D54). There is no text box in it, so
// there is nothing to commit, no focus to preserve across a redraw, and no second writer for an
// outside change to be reconciled against; a redraw rebuilds the whole list from the document.
// Team edits come from the owner's agent, which writes the file through its own CLI.
//
// What it does have to get right is what it says. A slot this host could not check is labelled
// `not checked here` and never `missing`; a file the validator refuses is named by key and sent
// to the person's agent, not described as fine; and the two lists - what is wrong and what could
// not be checked - are drawn apart, because they mean different things.
//
// Collapsed sections are display state and live in the plugin's own storage, so opening a team and
// folding a section leaves the file alone (brief 304-306). Storage is the plugin's own key-value
// space, not the team file, and it is the only thing this frame ever writes.

import type { OrcaFrameApi } from "orca/frame";
import type { Lead, Member } from "../shared/schema.ts";
import { badgeFor, type Badge, type MemberStatus, type TeamStatus } from "./team-status.ts";
import { createTeamViewer, type TeamViewer } from "./team-viewer.ts";

/** Where the viewer's display state lives. It is storage, never a key in the team file. */
export const DISPLAY_STATE_KEY = "editor.display";

/** What the viewer remembers about how it was last left open. */
export type DisplayState = { collapsedMembers: string[] };

export const DEFAULT_DISPLAY_STATE: DisplayState = { collapsedMembers: [] };

/**
 * The one shape that key may hold: an object with that single field and nothing else. Reads are
 * tolerant because state is the one thing the viewer may lose; writes are checked against this,
 * because a durable write is the one thing the viewer must not do carelessly.
 */
export function isDisplayState(value: unknown): value is DisplayState {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = Object.keys(value);
  if (fields.length !== 1 || fields[0] !== "collapsedMembers") return false;
  const collapsed = (value as { collapsedMembers: unknown }).collapsedMembers;
  return Array.isArray(collapsed) && collapsed.every((entry) => typeof entry === "string");
}

/**
 * What the viewer may put in durable plugin storage, and what each key is allowed to hold. This is the
 * whole of it: one key, holding which members are folded, as names. No entry holds team-file bytes. The
 * frame's own test checks every durable write against this list across all three durable surfaces the
 * frame API exposes - `storage`, `settings` and `secrets` - so a write whose key or shape is not
 * declared here fails the suite rather than quietly becoming a way to keep a copy of the file.
 */
export const DURABLE_KEYS: readonly {
  readonly key: string;
  readonly holds: string;
  readonly is: (value: unknown) => boolean;
}[] = [
  { key: DISPLAY_STATE_KEY, holds: "which members are folded, as member names", is: isDisplayState },
];

/** What the viewer asks of the frame's storage: one key, read tolerantly and written best-effort. */
export type FrameStorage = {
  get(key: string): Promise<unknown>;
  set(key: string, value: DisplayState): Promise<unknown>;
};

export type DisplayStateStore = {
  load(): Promise<DisplayState>;
  save(state: DisplayState): Promise<void>;
};

/** A value from storage that is not a list of names is no state at all. */
function collapsedMembersFrom(stored: unknown): string[] | undefined {
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return undefined;
  const collapsed = (stored as { collapsedMembers?: unknown }).collapsedMembers;
  if (!Array.isArray(collapsed)) return undefined;
  return collapsed.filter((entry): entry is string => typeof entry === "string");
}

/** The plugin's own storage, read tolerantly: state is the one thing the viewer may lose. */
export function createDisplayStateStore(frame: { storage: FrameStorage }): DisplayStateStore {
  return {
    async load(): Promise<DisplayState> {
      try {
        return { collapsedMembers: collapsedMembersFrom(await frame.storage.get(DISPLAY_STATE_KEY)) ?? [] };
      } catch {
        // A frame whose storage the host refuses still shows the team.
        return DEFAULT_DISPLAY_STATE;
      }
    },
    async save(state: DisplayState): Promise<void> {
      try {
        await frame.storage.set(DISPLAY_STATE_KEY, state);
      } catch {
        // Display state never reaches the team file, so a lost write is a lost fold.
      }
    },
  };
}

/** The member fields the viewer prints, with the label a person reads beside each. */
export type MemberTextField = "whenToUse" | "notFor" | "agent" | "model" | "effort" | "instructions";

export const MEMBER_FIELDS: readonly { field: MemberTextField; label: string }[] = [
  { field: "whenToUse", label: "When to use" },
  { field: "notFor", label: "Not for" },
  { field: "agent", label: "Agent" },
  { field: "model", label: "Model" },
  { field: "effort", label: "Effort" },
  { field: "instructions", label: "Instructions" },
];

/**
 * What the file says about one field. A key the author left out reads `not set`, which is a fact
 * about the file; what that absence means for the run is the validator's line under the member,
 * not this line's claim.
 */
export function memberText(member: Member, field: MemberTextField): string {
  const value: unknown = member[field];
  return typeof value === "string" && value !== "" ? value : "not set";
}

/** The heading's tone, so the stylesheet can colour it without reading the text. */
export function headlineTone(status: TeamStatus): "problem" | "unverified" | "ok" {
  if (status.problems.length > 0) return "problem";
  if (status.held.length > 0) return "unverified";
  return "ok";
}

/** A labelled value that is read, not typed: `dt`/`dd`, never an input. */
function field(label: string, value: string): HTMLElement {
  const term = document.createElement("dt");
  term.className = "field-label";
  term.textContent = label;
  const detail = document.createElement("dd");
  detail.className = "field-value";
  detail.textContent = value;
  const line = document.createElement("div");
  line.className = "field";
  line.append(term, detail);
  return line;
}

/** A list of the validator's lines, in the order it raised them. */
function linesList(lines: readonly string[], className: string): HTMLElement | undefined {
  if (lines.length === 0) return undefined;
  const list = document.createElement("ul");
  list.className = className;
  for (const line of lines) {
    const item = document.createElement("li");
    item.className = "status-line";
    item.textContent = line;
    list.append(item);
  }
  return list;
}

/** The badge for one member or the lead, drawn as a span so the tone is styleable. */
function badgeSpan(badge: Badge | undefined): HTMLElement | undefined {
  if (badge === undefined) return undefined;
  const node = document.createElement("span");
  node.className = `badge badge-${badge.tone}`;
  node.textContent = badge.label;
  return node;
}

/**
 * The lead as the file names it. A lead is never chosen by itself, so it has no `whenToUse`; its
 * model is always shown as intended, because no supported source reports which model a bot's own
 * chat is running on.
 */
function leadCard(lead: Lead, badge: Badge | undefined): HTMLElement {
  const card = document.createElement("section");
  card.className = "lead";
  card.setAttribute("data-lead", typeof lead.name === "string" ? lead.name : "");
  const head = document.createElement("header");
  const name = document.createElement("h2");
  name.className = "member-name";
  name.textContent = typeof lead.name === "string" ? lead.name : "(no name)";
  head.append(name);
  const mark = badgeSpan(badge);
  if (mark !== undefined) head.append(mark);
  card.append(head);
  const body = document.createElement("dl");
  body.className = "member-body";
  body.append(field("Bot", typeof lead.bot === "string" ? lead.bot : "not set"));
  body.append(field("Agent", typeof lead.agent === "string" && lead.agent !== "" ? lead.agent : "not set"));
  body.append(field("Model (intended)", typeof lead.model === "string" ? lead.model : "not set"));
  card.append(body);
  const lines = linesList(
    typeof lead.instructions === "string" && lead.instructions !== "" ? [`instructions: ${lead.instructions}`] : [],
    "status",
  );
  if (lines !== undefined) card.append(lines);
  return card;
}

/**
 * Draw one member: its name, what the validator said about it, and what the file says about it.
 * The name is the label a person reads; nothing here is keyed on it, because two members can
 * share one and both have to be readable.
 */
function memberRow(
  member: Member,
  status: MemberStatus | undefined,
  badge: Badge | undefined,
  collapsed: boolean,
  onToggle: (name: string) => void,
): HTMLElement {
  const tone = status?.tone ?? "ok";
  const rowElement = document.createElement("section");
  rowElement.className = `member tone-${tone}`;
  rowElement.setAttribute("data-member", typeof member.name === "string" ? member.name : "");

  const head = document.createElement("header");
  head.className = "member-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "member-toggle";
  toggle.textContent = collapsed ? "Show" : "Hide";
  toggle.addEventListener("click", () => onToggle(member.name));
  const name = document.createElement("h2");
  name.className = "member-name";
  name.textContent = typeof member.name === "string" && member.name !== "" ? member.name : "(no name)";
  head.append(toggle, name);
  const mark = badgeSpan(badge);
  if (mark !== undefined) head.append(mark);
  if (member.enabled === false) {
    const hidden = document.createElement("span");
    hidden.className = "badge badge-neutral";
    hidden.textContent = "hidden from the lead";
    head.append(hidden);
  }
  if (member.writes === true) {
    const writes = document.createElement("span");
    writes.className = "badge badge-neutral";
    writes.textContent = "may write";
    head.append(writes);
  }
  rowElement.append(head);

  const lines = linesList(status?.lines ?? [], "status");
  if (lines !== undefined) rowElement.append(lines);
  if (collapsed) return rowElement;

  const body = document.createElement("dl");
  body.className = "member-body";
  for (const { field: key, label } of MEMBER_FIELDS) {
    body.append(field(label, memberText(member, key)));
  }
  body.append(field("Selectable", member.selection === "named-only" ? "named-only" : "auto"));
  rowElement.append(body);
  return rowElement;
}

/** The two cards that answer two different questions: what is wrong, and what could not be asked. */
function card(title: string, kind: "problems" | "held", lines: readonly string[], nothingToSay: string): HTMLElement {
  const section = document.createElement("section");
  section.className = `card card-${kind}`;
  const heading = document.createElement("h2");
  heading.textContent = title;
  section.append(heading);
  if (lines.length === 0) {
    const empty = document.createElement("p");
    empty.className = "card-empty";
    empty.textContent = nothingToSay;
    section.append(empty);
    return section;
  }
  const list = linesList(lines, "card-lines");
  if (list !== undefined) section.append(list);
  return section;
}

/** Draw what the viewer holds. The view reads the team and can write nothing. */
export function renderTeamViewer(parts: EditorParts, viewer: TeamViewer, state: DisplayState, onToggle: (name: string) => void): void {
  const status = viewer.status();
  parts.headline.textContent = status.headline;
  parts.headline.setAttribute("data-tone", headlineTone(status));

  const refused = viewer.refusal();
  if (refused !== undefined) {
    // The file is not a team the viewer can draw, so it says which key stopped it and who can fix
    // it, and shows no members: an empty member list over a file it never read would be the frame
    // implying it looked and found nobody.
    parts.cards.textContent = "";
    const problems = card("What is wrong with this file", "problems", [`file: ${refused}`], "");
    parts.cards.append(problems);
    parts.team.textContent = "";
    parts.members.textContent = "";
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "Nothing is shown until the file can be read as a team.";
    parts.members.append(empty);
    return;
  }

  const team = viewer.value();
  parts.cards.textContent = "";
  parts.cards.append(
    card(
      "What is wrong with this file",
      "problems",
      status.problems.map((issue) => `${issue.path}: ${issue.message}`),
      "Nothing the validator reported. It loads as a team.",
    ),
  );
  parts.cards.append(
    card(
      "Not checked on this host",
      "held",
      status.held.map((entry) => `${entry.path}: ${entry.message}`),
      "Nothing was left unchecked.",
    ),
  );

  parts.team.textContent = "";
  parts.team.append(field("Name", team.team.name));
  parts.team.append(field("Description", team.team.description ?? "not set"));
  parts.team.append(leadCard(team.lead, badgeFor("lead", status.entries)));

  parts.members.textContent = "";
  if (team.members.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "This team has no members yet.";
    parts.members.append(empty);
    return;
  }
  team.members.forEach((member, index) => {
    parts.members.append(
      memberRow(
        member,
        status.members[index],
        badgeFor(`members.${index}`, status.entries),
        state.collapsedMembers.includes(typeof member.name === "string" ? member.name : ""),
        onToggle,
      ),
    );
  });
}

/** The parts of the page the view writes to, built once by `startTeamViewer`. */
export type EditorParts = {
  root: HTMLElement;
  headline: HTMLElement;
  cards: HTMLElement;
  team: HTMLElement;
  members: HTMLElement;
};

export type TeamEditorOptions = {
  /** Where to mount. The frame mounts into `#root`, which Orca's shell provides. */
  mount?: HTMLElement;
};

/** What `startTeamViewer` hands back: the viewer to drive, and the teardown. */
export type TeamEditorHandle = {
  viewer: TeamViewer;
  dispose(): void;
};

/** Wire the frame, the viewer and the view together. */
export function startTeamViewer(frame: OrcaFrameApi = globalThis.orca, options: TeamEditorOptions = {}): TeamEditorHandle {
  const root = options.mount ?? document.getElementById("root") ?? document.body;
  const viewer = createTeamViewer({ frame });

  const headline = document.createElement("p");
  headline.className = "headline";
  const cards = document.createElement("div");
  cards.className = "cards";
  const team = document.createElement("dl");
  team.className = "team-fields";
  const members = document.createElement("div");
  members.className = "members";

  const title = document.createElement("h1");
  title.className = "team-title";
  title.textContent = "Team";
  const header = document.createElement("header");
  header.className = "team-head";
  header.append(title, headline, cards, team);
  root.textContent = "";
  root.append(header, members);

  const parts: EditorParts = { root, headline, cards, team, members };
  const store = createDisplayStateStore(frame);
  let state = DEFAULT_DISPLAY_STATE;

  const draw = (): void => {
    try {
      renderTeamViewer(parts, viewer, state, toggle);
    } catch (error) {
      // A document the viewer cannot represent shows its reason instead of a blank frame.
      parts.headline.textContent = error instanceof Error ? error.message : String(error);
      parts.headline.setAttribute("data-tone", "problem");
      parts.team.textContent = "";
      parts.members.textContent = "";
    }
  };

  function toggle(name: string): void {
    const collapsed = new Set(state.collapsedMembers);
    if (collapsed.has(name)) collapsed.delete(name);
    else collapsed.add(name);
    state = { collapsedMembers: [...collapsed] };
    void store.save(state);
    draw();
  }

  const unsubscribe = viewer.onDidChange(draw);
  void store.load().then((loaded) => {
    state = loaded;
    draw();
  });
  void viewer.ready().then(draw);

  return {
    viewer,
    dispose(): void {
      unsubscribe();
      viewer.dispose();
      root.textContent = "";
    },
  };
}

// Orca installs `orca` on the frame's window before it runs this bundle, so the same file is
// the module a test imports and the script the frame executes.
if (globalThis.orca !== undefined && globalThis.document !== undefined) startTeamViewer();
