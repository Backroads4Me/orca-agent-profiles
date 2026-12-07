// The team editor's document sync: one session, one merge, one report.
//
// The frame owns the document and the file; this module owns what the editor does with them.
// Everything the tab changes goes through `orca.document.session`, which coalesces edits,
// posts them at the debounce interval, and on a conflict hands both versions to `mergeTeam`.
// That is what makes an outside write unable to corrupt an in-progress edit: the tab never
// overwrites the disk and the disk never overwrites the tab, because members are aligned by
// name and only the fields each side actually moved are kept.
//
// Two rules hold the tab and the file together:
//
//   A merge that cannot say which member is which, or that would delete a change the file
//   just made, refuses. The conflict is named in the status, the tab keeps its draft, Save is
//   blocked, and the file is left exactly as it is. Editing the names to disambiguate resolves
//   it, because posting re-runs the merge against the same base and disk.
//
//   A draft is held exactly while saving is blocked. Nothing is parked in the tab with a
//   "Team OK" headline over it: when the file can take the draft - including because the
//   outside writer fixed what was blocking it - the draft is promoted and written.
//
// The frame API is injected rather than read from the global, so a test runs this against
// `mockEditorHost`, which installs the real frame shell's document API over an in-memory file.
//
// Browser-safe: the injected API is the only thing it touches outside this module.

import type { EditorSession, EditorSessionOptions, OrcaFrameApi } from "orca/frame";
import type { HostFacts, Member, TeamFile, ValidationIssue } from "../shared/schema.ts";
import { nameKey } from "../shared/slots.ts";
import { decodeTeam, encodeTeam } from "./team-document.ts";
import { mergeTeam, type MergeConflict } from "./merge-team.ts";
import { teamStatus, type TeamStatus } from "./team-status.ts";

/** The member fields the editor writes. A name is changed with `renameMember`, never here. */
export type MemberPatch = Partial<
  Pick<Member, "whenToUse" | "notFor" | "agent" | "model" | "effort" | "instructions" | "writes" | "enabled" | "selection" | "icon" | "color">
>;

/** The fields beside the member array that the editor writes. */
export type TeamPatch = { name?: string; description?: string };

export type TeamControllerOptions = {
  /** The frame API: `globalThis.orca` in Orca, `mockEditorHost().orca` in a test. */
  frame: OrcaFrameApi;
  /** Absent in the frame, which is what leaves host rules unverified rather than wrong (amendment 2). */
  host?: HostFacts;
  /** Passed to the session; omitted means the frame's own 250 ms. */
  debounceMs?: number;
};

export type TeamController = {
  /** Resolves once the theme, the locale and the first document are in. */
  ready(): Promise<void>;
  value(): TeamFile;
  status(): TeamStatus;
  /** The member names whose in-progress edit the last merge had nowhere to put. */
  droppedEdits(): string[];
  /** Why the last merge refused to produce a team, empty while it is merging. */
  conflicts(): MergeConflict[];
  /** What the editor did for the person that they should hear about, such as a retargeted reference. */
  notice(): string | undefined;
  /** Why the open document was refused, or `undefined` when it opened. */
  refusal(): string | undefined;
  /** Change one member's fields, found by name: the array can be reordered on disk at any moment. */
  editMember(name: string, patch: MemberPatch): boolean;
  /** Change one member's fields by its place in the list, which is how a shared name is repaired. */
  editMemberAt(index: number, patch: MemberPatch): boolean;
  /** Rename one member, found by name. A rename is an edit to the identity, so it is said explicitly. */
  renameMember(currentName: string, nextName: string): boolean;
  /** Rename one member by its place in the list. */
  renameMemberAt(index: number, nextName: string): boolean;
  /** Enable or hide one member, which is the toggle the member list shows. */
  setMemberEnabled(name: string, enabled: boolean): boolean;
  /** Enable or hide one member by its place in the list. */
  setMemberEnabledAt(index: number, enabled: boolean): boolean;
  /** Post a whole team the view produced, which is how a member is added or removed. */
  applyValue(next: TeamFile): void;
  /** Change the team's own name or description. */
  editTeam(patch: TeamPatch): void;
  /** Post everything the tab holds now, as a save does. */
  flush(): Promise<void>;
  /** Hear about a value the editor did not choose: a disk change, or a merged conflict. */
  onDidChange(handler: () => void): () => void;
  dispose(): void;
};

/** The member fields a patch may set, written onto a copy of the member. */
function applyMemberPatch(member: Member, patch: MemberPatch): Member {
  const next: Record<string, unknown> = { ...member };
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) delete next[field];
    else next[field] = value;
  }
  return next as Member;
}

/** The member at `name`, matched the one way a member is ever matched. */
function indexOfMember(members: readonly Member[], name: string): number | undefined {
  const key = nameKey(name);
  if (key === undefined) {
    // A name with no key is matched on the text the tab holds, so the row whose name box is
    // blank is the one being fixed. Without this a blank name would be unfixable in place.
    const at = members.findIndex((member) => typeof member.name === "string" && member.name.trim() === "");
    return at < 0 ? undefined : at;
  }
  for (const [index, member] of members.entries()) {
    if (nameKey(member.name) === key) return index;
  }
  return undefined;
}

/** The member at `index`, or nothing when the list has moved on since the row was drawn. */
function memberAt(team: TeamFile, index: number): Member | undefined {
  if (!Number.isInteger(index) || index < 0 || index >= team.members.length) return undefined;
  return team.members[index];
}

/**
 * Point the `fallbacks[].for[]` entries that named `from` at `to`, in the author's own spelling
 * of the new name. A reference that still names the old member is a structure problem the frame
 * has no field for, so a rename that leaves one behind blocks Save with nothing to click.
 */
function retargetFallbacks(team: TeamFile, from: string, to: string): string | undefined {
  const was = nameKey(from);
  const now = nameKey(to);
  if (was === undefined || now === undefined) return undefined;
  const fallbacks: unknown = team.fallbacks;
  if (!Array.isArray(fallbacks)) return undefined;

  let changed = 0;
  for (const entry of fallbacks) {
    if (entry === null || typeof entry !== "object") continue;
    const list: unknown = (entry as Record<string, unknown>).for;
    if (!Array.isArray(list)) continue;
    list.forEach((name: unknown, position: number) => {
      if (nameKey(name) !== was) return;
      list[position] = to;
      changed += 1;
    });
  }
  if (changed === 0) return undefined;
  return `${changed} fallback ${changed === 1 ? "reference" : "references"} retargeted from "${from}" to "${to}"`;
}

/** The status a refused document shows: the reason, and the fact that nothing can be saved. */
function refusedStatus(reason: string): TeamStatus {
  const issue = { path: "", message: reason, layer: "structure" as const };
  return {
    issues: [issue],
    saveIssues: [issue],
    unverified: [],
    destructiveIssues: [],
    members: [],
    saveBlocked: true,
    headline: `This file cannot be opened as a team: ${reason}`,
  };
}

/** What a refused merge adds to the report: the reason, at the member list, blocking Save. */
function withConflicts(live: TeamStatus, conflicts: readonly MergeConflict[]): TeamStatus {
  const issues: ValidationIssue[] = conflicts.map((conflict) => ({
    path: "members",
    message: conflict.message,
    layer: "structure" as const,
  }));
  return {
    ...live,
    issues: [...live.issues, ...issues],
    saveIssues: [...live.saveIssues, ...issues],
    destructiveIssues: [...live.destructiveIssues, ...issues],
    saveBlocked: true,
    headline: `${conflicts.map((conflict) => conflict.message).join(" ")} The tab keeps the edit and nothing is written.`,
  };
}

/**
 * Open the document, keep the merge, and report the team. The controller survives a refused
 * document and reports the reason instead of a team: the difference between a file the plugin
 * cannot read and a file the plugin read as empty is the difference between showing the
 * person the problem and overwriting their work with an empty team.
 */
export function createTeamController(options: TeamControllerOptions): TeamController {
  const document_ = options.frame.document;
  if (!document_) throw new Error("the team editor needs a custom editor frame: orca.document is absent");

  let dropped: string[] = [];
  let refusal: string | undefined;
  let notice: string | undefined;
  /** The last document that decoded, which is what a refused file never replaces. */
  let decoded: TeamFile | undefined;
  /** What the tab holds that the file cannot take yet, kept while Save is blocked. */
  let draft: TeamFile | undefined;
  /** The merge that refused, with both versions it refused between. */
  let refused: { base: TeamFile; disk: TeamFile; conflicts: MergeConflict[] } | undefined;
  /** The last value the session accepted, which is what an outside write is merged against. */
  let accepted: TeamFile | undefined;
  let open: EditorSession<TeamFile> | undefined;
  let onReplace: { dispose(): void } | undefined;
  let settled: Promise<void> | undefined;
  const handlers = new Set<() => void>();

  function announce(): void {
    for (const handler of handlers) handler();
  }

  /**
   * Everything that keeps this draft out of the file: the structure layer, a document the
   * editor cannot read, and a merge that refused. `draft !== undefined` while and only while
   * this is not empty, which is what keeps a "Team OK" headline from covering unsaved edits.
   */
  function blocking(team: TeamFile | undefined): ValidationIssue[] {
    if (team === undefined) return [];
    const issues = [...teamStatus(team, options.host).saveIssues];
    if (refusal !== undefined) issues.push({ path: "", message: refusal, layer: "structure" });
    for (const conflict of refused?.conflicts ?? []) {
      issues.push({ path: "members", message: conflict.message, layer: "structure" });
    }
    return issues;
  }

  /** Move a draft into the file, which is the only thing that clears a held draft. */
  function promote(value: TeamFile): void {
    draft = undefined;
    accepted = value;
    open?.change(value);
  }

  const sessionOptions: EditorSessionOptions<TeamFile> = {
    decode: (content) => {
      try {
        const team = decodeTeam(content);
        decoded = team;
        refusal = undefined;
        return team;
      } catch (error) {
        refusal = error instanceof Error ? error.message : String(error);
        throw error;
      }
    },
    encode: encodeTeam,
    merge: (base, outside, mine) => {
      const merged = mergeTeam(base, outside, mine);
      if (merged.conflicts.length > 0) {
        // Refusing is what keeps the file whole: the session rejects the write, the disk is
        // left as it is, and the tab keeps what it holds.
        refused = { base, disk: outside, conflicts: merged.conflicts };
        draft = mine;
        dropped = [];
        announce();
        throw new Error(merged.conflicts.map((conflict) => conflict.message).join(" "));
      }
      dropped = merged.dropped;
      return merged.team;
    },
  };
  if (options.debounceMs !== undefined) sessionOptions.debounceMs = options.debounceMs;
  const session = document_.session<TeamFile>(sessionOptions);

  // The frame's own listeners: a document Orca sent, and a value the merge chose. Both are
  // changes the person did not type, so both redraw what the editor shows.
  const fromHost = document_.onDidChange(() => announce());
  const opening: Promise<EditorSession<TeamFile> | undefined> = session.then(
    (opened) => {
      open = opened;
      accepted ??= opened.value;
      // A document from outside the tab is the content both sides start from next time.
      //
      // What the tab does not do is re-read the file while it holds a draft. A member the tab
      // never touched shows the value the tab last saw until the draft is written, when the
      // merge reconciles it. A draft blocked by a refusal or a conflict extends that window,
      // because the merge waits with it.
      onReplace = opened.onReplace((value) => {
        if (refused !== undefined) {
          // `accepted` must not advance over a refused merge: the next merge has to be able to
          // line the tab's work up against the same two versions that made it refuse.
          refused = { ...refused, disk: value };
          announce();
          return;
        }
        if (draft !== undefined) {
          const merged = mergeTeam(accepted ?? value, value, draft);
          if (merged.conflicts.length > 0) {
            refused = { base: accepted ?? value, disk: value, conflicts: merged.conflicts };
            dropped = [];
            announce();
            return;
          }
          dropped = merged.dropped;
          const reconciled = merged.team;
          accepted = value;
          if (blocking(reconciled).length === 0) promote(reconciled);
          else draft = reconciled;
          announce();
          return;
        }
        accepted = value;
        announce();
      });
      return opened;
    },
    () => undefined,
  );

  /**
   * Post a value the person chose. A team that cannot be saved is never written: Save is what
   * the headline promises is refused, and the tab keeps the work so the field can be fixed
   * rather than retyped. While a merge is refused, posting re-runs it, which is how giving the
   * members names of their own gets the tab writing again.
   */
  function post(next: TeamFile): void {
    if (open === undefined) return;
    let value = next;
    if (refused !== undefined) {
      const retry = mergeTeam(refused.base, refused.disk, next);
      if (retry.conflicts.length > 0) {
        refused = { ...refused, conflicts: retry.conflicts };
        draft = next;
        dropped = [];
        announce();
        return;
      }
      refused = undefined;
      dropped = retry.dropped;
      value = retry.team;
    }
    if (blocking(value).length > 0) {
      draft = value;
      announce();
      return;
    }
    promote(value);
  }

  /** The team the tab holds, or `undefined` while a refused document has nothing to hold. */
  function held(): TeamFile | undefined {
    return draft ?? open?.value ?? decoded;
  }

  /** Edit the member at `name`, matched by name because the array's order belongs to the disk. */
  function editMemberByName(name: string, patch: MemberPatch): boolean {
    const team = held();
    if (team === undefined) return false;
    const index = indexOfMember(team.members, name);
    if (index === undefined) return false;
    return editMemberAt(index, patch);
  }

  /**
   * Edit the member at `index`. Rows are addressed by place because two members can share a
   * name, and the row whose box the person is in has to be the row that changes.
   */
  function editMemberAt(index: number, patch: MemberPatch): boolean {
    const team = held();
    if (team === undefined) return false;
    const member = memberAt(team, index);
    if (member === undefined) return false;
    const next = structuredClone(team);
    next.members[index] = applyMemberPatch(member, patch);
    notice = undefined;
    post(next);
    return true;
  }

  /** Rename the member at `index`, retargeting the fallback references that named it. */
  function renameMemberAt(index: number, nextName: string): boolean {
    const team = held();
    if (team === undefined) return false;
    const member = memberAt(team, index);
    if (member === undefined) return false;
    const next = structuredClone(team);
    next.members[index] = { ...member, name: nextName };
    const from = typeof member.name === "string" ? member.name : "";
    notice = retargetFallbacks(next, from, nextName);
    post(next);
    return true;
  }

  return {
    async ready(): Promise<void> {
      settled ??= opening.then(() => undefined);
      await settled;
    },
    value(): TeamFile {
      const team = held();
      if (team === undefined) throw new Error(refusal ?? "the team document has not arrived");
      return team;
    },
    status(): TeamStatus {
      const team = held();
      if (team === undefined) return refusedStatus(refusal ?? "no document");
      const live = teamStatus(team, options.host);
      const reported = refused === undefined ? live : withConflicts(live, refused.conflicts);
      if (refusal === undefined) return reported;
      // The tab holds a team but the document it was asked to open is unreadable, so the
      // bytes on disk are not the bytes the editor would write back. Editing may continue;
      // posting may not.
      const issue: ValidationIssue = { path: "", message: refusal, layer: "structure" };
      return {
        ...reported,
        issues: [...reported.issues, issue],
        saveIssues: [...reported.saveIssues, issue],
        destructiveIssues: [...reported.destructiveIssues, issue],
        saveBlocked: true,
        headline: `This file cannot be opened as a team: ${refusal}. Save is refused until it can.`,
      };
    },
    droppedEdits: () => dropped,
    conflicts: () => refused?.conflicts ?? [],
    notice: () => notice,
    refusal: () => refusal,
    applyValue(next): void {
      notice = undefined;
      post(next);
    },
    editTeam(patch): void {
      const team = held();
      if (team === undefined) return;
      const next = structuredClone(team);
      if (patch.name !== undefined) next.team.name = patch.name;
      // A patch says which fields the person touched. One that never mentions the description
      // must not clear it: the key is dropped only when the box was emptied.
      if (patch.description !== undefined) {
        if (patch.description.trim() === "") delete next.team.description;
        else next.team.description = patch.description;
      }
      notice = undefined;
      post(next);
    },
    editMember: editMemberByName,
    editMemberAt,
    renameMember(currentName, nextName): boolean {
      const team = held();
      if (team === undefined) return false;
      const index = indexOfMember(team.members, currentName);
      if (index === undefined) return false;
      return renameMemberAt(index, nextName);
    },
    renameMemberAt,
    setMemberEnabled(name, enabled): boolean {
      return editMemberByName(name, { enabled });
    },
    setMemberEnabledAt(index, enabled): boolean {
      return editMemberAt(index, { enabled });
    },
    async flush(): Promise<void> {
      const opened = await opening;
      if (opened === undefined) return;
      if (refused !== undefined) {
        throw new Error(`the merge refused to guess: ${refused.conflicts.map((each) => each.message).join(" ")}; nothing was written`);
      }
      const issues = blocking(held());
      if (issues.length > 0) {
        throw new Error(
          `${issues.length} ${issues.length === 1 ? "problem" : "problems"} block Save: ${issues
            .map((issue) => issue.path)
            .join(", ")}; nothing was written`,
        );
      }
      // Nothing blocks the draft any more, which by the invariant means the file takes it:
      // that is how an outside writer fixing a blocked field ends with both sides written.
      if (draft !== undefined) promote(draft);
      await opened.flush();
    },
    onDidChange(handler): () => void {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    dispose(): void {
      fromHost.dispose();
      onReplace?.dispose();
      open?.dispose();
      handlers.clear();
    },
  };
}
