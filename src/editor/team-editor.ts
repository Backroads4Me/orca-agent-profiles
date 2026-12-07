// The custom editor for `*.team.json`: what the frame draws.
//
// The entry for `dist/team-editor.html`, built as one IIFE with the stylesheet inlined, so a
// sandboxed frame needs no module loader and no network. `orca` is the global Orca installs
// before any plugin script runs, which is why nothing here imports it: an import would be a
// build failure rather than a resolution the renderer happens to satisfy.
//
// The frame receives the document and posts edits. It never learns a path and never touches a
// filesystem, so every byte that reaches the file goes through the session in
// `team-controller.ts`, whose merge by member name is what keeps an outside write from
// clobbering a field being typed.
//
// What the frame writes is the team. Collapsed sections are display state and live in the
// plugin's own storage, so opening a team and folding a section leaves the file alone
// (brief 304-306).

import type { OrcaFrameApi } from "orca/frame";
import { createTeamController, memberIdentityOf, type MemberIdentity, type MemberPatch, type TeamController } from "./team-controller.ts";
import type { MemberStatus, TeamStatus } from "./team-status.ts";
import type { Member } from "../shared/schema.ts";

/** Where the editor's display state lives. It is storage, never a key in the team file. */
export const DISPLAY_STATE_KEY = "editor.display";

/** What the editor remembers about how it was last left open. */
export type DisplayState = { collapsedMembers: string[] };

export const DEFAULT_DISPLAY_STATE: DisplayState = { collapsedMembers: [] };

/** What the editor asks of the frame's storage: one key, read tolerantly and written best-effort. */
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

/** The plugin's own storage, read tolerantly: state is the one thing the editor may lose. */
export function createDisplayStateStore(frame: { storage: FrameStorage }): DisplayStateStore {
  return {
    async load(): Promise<DisplayState> {
      try {
        return { collapsedMembers: collapsedMembersFrom(await frame.storage.get(DISPLAY_STATE_KEY)) ?? [] };
      } catch {
        // A frame whose storage the host refuses still edits the team.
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

/** The member fields the editor offers, with the label a person reads beside each. */
export const MEMBER_FIELDS: readonly { field: keyof MemberPatch; label: string; kind: "text" | "longtext" | "check" }[] = [
  { field: "whenToUse", label: "When to use", kind: "longtext" },
  { field: "notFor", label: "Not for", kind: "longtext" },
  { field: "agent", label: "Agent", kind: "text" },
  { field: "model", label: "Model", kind: "text" },
  { field: "effort", label: "Effort", kind: "text" },
  { field: "instructions", label: "Instructions", kind: "longtext" },
  { field: "selection", label: "Selectable", kind: "text" },
  { field: "writes", label: "Writes", kind: "check" },
];

/**
 * One control's value as the patch for its field. An empty box clears an optional field and
 * leaves a required one empty, which is what a starter team ships and the schema accepts.
 */
export function patchFor(field: keyof MemberPatch, raw: string): MemberPatch {
  const patch: MemberPatch = {};
  if (field === "writes") patch.writes = raw === "true";
  else if (field === "enabled") patch.enabled = raw === "true";
  else if (field === "selection") patch.selection = raw === "named-only" ? "named-only" : "auto";
  else patch[field] = raw;
  return patch;
}

/** The value a member carries, read as the text a control shows. */
export function memberText(member: Member, field: keyof MemberPatch): string {
  const value = member[field as keyof Member];
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "";
  return "";
}

/** The heading's tone, so the stylesheet can colour it without reading the text. */
export function headlineTone(status: TeamStatus): "problem" | "unverified" | "ok" {
  if (status.saveBlocked) return "problem";
  if (status.unverified.length > 0) return "unverified";
  return "ok";
}

/** The words beside a control. */
function caption(text: string): HTMLElement {
  const node = document.createElement("span");
  node.className = "field-label";
  node.textContent = text;
  return node;
}

/**
 * A labelled control, whose value goes to `write` when the person leaves the field. The tag is
 * written out per kind so each branch gets the element type it needs, with no `instanceof`
 * between them: the frame runs in a browser, the tests run in plain Node.
 */
function row(
  text: string,
  kind: "text" | "longtext" | "check",
  value: string,
  write: (raw: string) => void,
): HTMLElement {
  const line = document.createElement("label");
  line.className = "field";
  const caption = document.createElement("span");
  caption.className = "field-label";
  caption.textContent = text;
  if (kind === "check") {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = value === "true";
    box.addEventListener("change", () => write(box.checked ? "true" : "false"));
    line.append(caption, box);
    return line;
  }
  if (kind === "longtext") {
    const box = document.createElement("textarea");
    box.value = value;
    box.addEventListener("change", () => write(box.value));
    line.append(caption, box);
    return line;
  }
  const box = document.createElement("input");
  box.type = "text";
  box.value = value;
  box.addEventListener("change", () => write(box.value));
  line.append(caption, box);
  return line;
}

/**
 * Draw one member: its name, its status, and the fields the editor writes. The name is the
 * row's identity, which is what the merge aligns two versions of the array on.
 */
function memberRow(
  member: Member,
  index: number,
  identity: MemberIdentity,
  status: MemberStatus | undefined,
  collapsed: boolean,
  controller: TeamController,
  onToggle: (name: string) => void,
): HTMLElement {
  const tone = status?.tone ?? "ok";
  const rowElement = document.createElement("section");
  rowElement.className = `member tone-${tone}`;
  // The row's identity is its member's name, which is what a redraw matches a kept row on.
  rowElement.setAttribute("data-member", member.name);

  const head = document.createElement("header");
  head.className = "member-head";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "member-toggle";
  toggle.textContent = collapsed ? "Show" : "Hide";
  toggle.addEventListener("click", () => onToggle(member.name));
  const enabled = document.createElement("input");
  enabled.type = "checkbox";
  enabled.checked = member.enabled !== false;
  enabled.addEventListener("change", () => controller.setMemberEnabledAt(index, enabled.checked, identity));
  const name = document.createElement("input");
  name.type = "text";
  name.className = "member-name";
  name.value = member.name;
  name.addEventListener("change", () => {
    if (name.value !== member.name) controller.renameMemberAt(index, name.value, identity);
  });
  const enabledLabel = document.createElement("label");
  enabledLabel.className = "enabled";
  enabledLabel.append(caption("Enabled"), enabled);
  head.append(toggle, enabledLabel, name);
  rowElement.append(head);

  if (status !== undefined && status.lines.length > 0) {
    const list = document.createElement("ul");
    list.className = "status";
    for (const line of status.lines) {
      const item = document.createElement("li");
      item.className = "status-line";
      item.textContent = line;
      list.append(item);
    }
    rowElement.append(list);
  }
  if (collapsed) return rowElement;

  const body = document.createElement("div");
  body.className = "member-body";
  for (const { field, label: text, kind } of MEMBER_FIELDS) {
    // The row writes by the member it was drawn for: two members can share a name, the row the
    // person is typing into must be the row that changes, and the list can move under the row
    // while the box holds text that has not committed yet.
    body.append(row(text, kind, memberText(member, field), (raw) => controller.editMemberAt(index, patchFor(field, raw), identity)));
  }
  rowElement.append(body);
  return rowElement;
}

/** The parts of the page the view writes to, built once by `startTeamEditor`. */
export type EditorParts = {
  root: HTMLElement;
  headline: HTMLElement;
  dropped: HTMLElement;
  teamName: HTMLInputElement;
  teamDescription: HTMLTextAreaElement;
  members: HTMLElement;
};

/** Whether this element can hold characters typed and not yet committed: a box, not a button. */
function isEditableField(node: Element | null): boolean {
  const tag = node?.tagName.toLowerCase();
  return tag === "input" || tag === "textarea";
}

/** Whether the keyboard is inside this node, which makes its content the person's, not the team's. */
function holdsFocus(node: Node): boolean {
  const active = document.activeElement as Node | null;
  return active !== null && (active === node || node.contains(active));
}

/** Draw what the controller holds. The view reads the team and never edits it. */
export function renderTeamEditor(
  parts: EditorParts,
  controller: TeamController,
  state: DisplayState,
  onToggle: (name: string) => void,
): void {
  const status = controller.status();
  parts.headline.textContent = status.headline;
  parts.headline.setAttribute("data-tone", headlineTone(status));

  const team = controller.value();
  // A box commits when the person leaves it, so redrawing must not overwrite what is on screen.
  if (!holdsFocus(parts.teamName)) parts.teamName.value = team.team.name;
  const description = team.team.description ?? "";
  if (!holdsFocus(parts.teamDescription)) parts.teamDescription.value = description;

  parts.dropped.textContent = "";
  for (const name of controller.droppedEdits()) {
    const note = document.createElement("p");
    note.className = "dropped";
    note.textContent = `${name} changed on disk while it was being edited; the unfinished edit was not applied to another member.`;
    parts.dropped.append(note);
  }

  // A refused merge is said where the person is already looking for what the merge did, and
  // stays said until the names make it stop refusing.
  for (const conflict of controller.conflicts()) {
    const note = document.createElement("p");
    note.className = "conflict";
    note.textContent = conflict.message;
    parts.dropped.append(note);
  }
  // The one way out of a merge that cannot decide whose member is whose. It is deliberately not
  // a choice between the two sides - a refusal means the merge cannot say whose value is right,
  // and a button that claimed either would be a guess with a label on it. What it offers is to
  // give up the tab and hold what the file holds, which never writes, and it says how many
  // members that costs before it is pressed and again, in plainer terms, when it is armed.
  const summary = controller.discardSummary();
  if (summary !== undefined) {
    const plural = (count: number): string => (count === 1 ? "1 member" : `${count} members`);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "discard-changes";
    button.textContent = controller.discardArmed()
      ? `Press again to discard the tab's changes to ${plural(summary.discarded)} and load the file's ${plural(summary.loaded)}. Your typed text is lost.`
      : `Discard the tab's changes to ${plural(summary.discarded)} and load the file's ${plural(summary.loaded)} in their place`;
    button.addEventListener("click", () => {
      if (controller.discardArmed()) controller.discardToDisk();
      else controller.armDiscard();
    });
    parts.dropped.append(button);
  }

  const notice = controller.notice();
  if (notice !== undefined) {
    const note = document.createElement("p");
    note.className = "notice";
    note.textContent = notice;
    parts.dropped.append(note);
  }

  renderMembers(parts.members, team.members, status.members, state, controller, onToggle);
}

/**
 * Draw the member list.
 *
 * A field commits when the person leaves it, so between two keystrokes the characters that
 * make an edit exist only in the element on screen. Rebuilding the list on every document
 * event would destroy that element, and a write landing mid-keystroke would eat what was
 * typed. So the row holding the keyboard is kept in the document untouched and every other
 * row is rebuilt: removing a focused element also blurs it, which is why rows are removed
 * only when the keyboard is not inside them.
 *
 * Only a field the person types into can hold work, so only that case keeps its row. A control
 * that commits the moment it is clicked, like the row's own Show/Hide button, has nothing
 * pending: keeping it would freeze the row and the fold would never appear.
 */
function renderMembers(
  container: HTMLElement,
  members: readonly Member[],
  status: readonly MemberStatus[],
  state: DisplayState,
  controller: TeamController,
  onToggle: (name: string) => void,
): void {
  const active = document.activeElement as Element | null;
  let held: Element | null = null;
  if (isEditableField(active)) {
    let node: Element | null = active;
    while (node !== null && node.parentNode !== container) node = node.parentElement;
    held = node;
  }

  // Names identify rows, and a team can hold two members with the same one, so the kept row is
  // handed to the first of them only: a node placed twice would be moved, not duplicated.
  let keepRow = true;
  const rows: Node[] = members.map((member, index) => {
    if (held !== null && keepRow && member.name === held.getAttribute("data-member")) {
      keepRow = false;
      return held;
    }
    return memberRow(member, index, memberIdentityOf(members, index), status[index], state.collapsedMembers.includes(member.name), controller, onToggle);
  });

  if (rows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "This team has no members yet.";
    rows.push(empty);
  }

  for (const child of Array.from(container.children)) if (!rows.includes(child)) container.removeChild(child);
  rows.forEach((node, index) => {
    if (container.children[index] === node) return;
    container.insertBefore(node, container.children[index] ?? null);
  });
}

export type TeamEditorOptions = {
  /** Where to mount. The frame mounts into `#root`, which Orca's shell provides. */
  mount?: HTMLElement;
  /** Held open in a test so that only an explicit flush posts an edit. */
  debounceMs?: number;
};

/** What `startTeamEditor` hands back: the controller to drive, and the teardown. */
export type TeamEditorHandle = {
  controller: TeamController;
  dispose(): void;
};

/** Wire the frame, the controller and the view together. */
export function startTeamEditor(frame: OrcaFrameApi = globalThis.orca, options: TeamEditorOptions = {}): TeamEditorHandle {
  const root = options.mount ?? document.getElementById("root") ?? document.body;
  const controller = createTeamController({ frame, ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }) });

  const headline = document.createElement("p");
  headline.className = "headline";
  const dropped = document.createElement("div");
  dropped.className = "dropped-edits";
  const teamName = document.createElement("input");
  teamName.type = "text";
  teamName.addEventListener("change", () => controller.editTeam({ name: teamName.value }));
  const teamDescription = document.createElement("textarea");
  teamDescription.addEventListener("change", () => controller.editTeam({ description: teamDescription.value }));
  const members = document.createElement("div");
  members.className = "members";

  const title = document.createElement("h1");
  title.className = "team-title";
  title.textContent = "Team";
  const header = document.createElement("header");
  header.className = "team-head";
  const nameLine = document.createElement("label");
  nameLine.className = "field";
  nameLine.append(caption("Name"), teamName);
  const descriptionLine = document.createElement("label");
  descriptionLine.className = "field";
  descriptionLine.append(caption("Description"), teamDescription);
  header.append(title, headline, dropped, nameLine, descriptionLine);
  root.textContent = "";
  root.append(header, members);

  const parts: EditorParts = { root, headline, dropped, teamName, teamDescription, members };
  const store = createDisplayStateStore(frame);
  let state = DEFAULT_DISPLAY_STATE;

  const draw = (): void => {
    try {
      renderTeamEditor(parts, controller, state, toggle);
    } catch (error) {
      // A document the editor cannot represent shows its reason instead of a blank frame.
      parts.headline.textContent = error instanceof Error ? error.message : String(error);
      parts.headline.setAttribute("data-tone", "problem");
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

  const unsubscribe = controller.onDidChange(draw);
  void store.load().then((loaded) => {
    state = loaded;
    draw();
  });
  void controller.ready().then(draw);

  return { controller,
    dispose(): void {
      unsubscribe();
      controller.dispose();
      root.textContent = "";
    },
  };
}

// Orca installs `orca` on the frame's window before it runs this bundle, so the same file is
// the module a test imports and the script the frame executes.
if (globalThis.orca !== undefined && globalThis.document !== undefined) startTeamEditor();
