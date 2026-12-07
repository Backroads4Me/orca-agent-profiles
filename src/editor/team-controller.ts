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
import { mergeTeam, sameMemberValue, type MergeConflict } from "./merge-team.ts";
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
  /**
   * Change one member's fields by its place in the list, which is how a shared name is repaired.
   * `expect` is the identity the row was drawn for; a row whose member has moved is re-found by
   * name, and a row whose member has gone is refused.
   */
  editMemberAt(index: number, patch: MemberPatch, expect?: MemberIdentity): boolean;
  /** Rename one member, found by name. A rename is an edit to the identity, so it is said explicitly. */
  renameMember(currentName: string, nextName: string): boolean;
  /** Rename one member by its place in the list, against the identity the row was drawn for. */
  renameMemberAt(index: number, nextName: string, expect?: MemberIdentity): boolean;
  /** Enable or hide one member, which is the toggle the member list shows. */
  setMemberEnabled(name: string, enabled: boolean): boolean;
  /** Enable or hide one member by its place in the list. */
  setMemberEnabledAt(index: number, enabled: boolean, expect?: MemberIdentity): boolean;
  /**
   * What `discardToDisk` would throw away, or `undefined` while no merge is refused. The frame
   * puts it in the label of the one action a refusal offers, so a person sees the cost first.
   */
  discardSummary(): { discarded: number; loaded: number } | undefined;
  /** Whether the first press has been taken yet: the action needs a second, confirming press. */
  discardArmed(): boolean;
  /** Take the first press, which only arms the action. A new refusal starts unarmed. */
  armDiscard(): void;
  /** Drop the armed state, as a redraw does when the refusal the button spoke for is gone. */
  disarmDiscard(): void;
  /**
   * Give up the tab's changes and hold what the file holds. This is the way out of a merge that
   * cannot decide whose member is whose, and it never writes the tab's content to the file.
   */
  discardToDisk(): boolean;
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


/**
 * Which member a drawn row is standing for. Place alone is not enough: the row holding the
 * keyboard survives a redraw as the same element, so it keeps the place it was built with, and
 * an outside write can reorder the list, insert above that place, or delete the member there.
 * The fold of the member's name plus the row's occurrence among the members that share that name
 * is the identity the controller can find the member by again.
 */
export type MemberIdentity = { key: string; slot: number };

/** The fold a name is matched on, including the empty one a blank name yields. */
function foldOf(member: Member | undefined): string {
  return (member === undefined ? undefined : nameKey(member.name)) ?? "";
}

/** How many members before `index` share its name, which tells two same-named rows apart. */
function slotOf(members: readonly Member[], index: number): number {
  const key = foldOf(members[index]);
  let before = 0;
  for (let position = 0; position < index; position += 1) if (foldOf(members[position]) === key) before += 1;
  return before;
}

/** The identity a row drawn for the member at `index` should carry into its handlers. */
export function memberIdentityOf(members: readonly Member[], index: number): MemberIdentity {
  return { key: foldOf(members[index]), slot: slotOf(members, index) };
}

/**
 * Which member a row's edit belongs to.
 *
 * The place is honoured while it still holds the member the row was drawn for. When the array has
 * moved under the row - an outside write reordered it, inserted above it, or deleted the member
 * there - the name and the row's occurrence among that name's members find the member again,
 * which is what lets a row keep its uncommitted text through a reorder and still land it on the
 * member it was typed into. A row whose member has left the team resolves to nothing: an edit
 * that cannot be placed is refused rather than landed on whoever happens to sit at that place now.
 */
function resolveIndex(members: readonly Member[], index: number, expect: MemberIdentity | undefined): number | undefined {
  const at = Number.isInteger(index) && index >= 0 && index < members.length ? members[index] : undefined;
  if (expect === undefined) return at === undefined ? undefined : index;
  // The place still holds a member of that name: two rows never share a place, so the place
  // already tells two same-named rows apart, and honouring it survives a rename of the sibling.
  if (at !== undefined && foldOf(at) === expect.key) return index;
  const bucket: number[] = [];
  for (const [position, member] of members.entries()) if (foldOf(member) === expect.key) bucket.push(position);
  // One member of that name is left: it is the member the row was drawn for, and there is no
  // second candidate to mistake it for. With several left, the row's occurrence among them picks.
  if (bucket.length === 1) return bucket[0];
  return bucket[expect.slot];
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
  const issue = { path: "file", message: reason, layer: "structure" as const };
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
  /** Whether the discard button has taken its first press; a new refusal starts unarmed. */
  let armed = false;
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
    if (refusal !== undefined) issues.push({ path: "file", message: refusal, layer: "structure" });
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
        armed = false;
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
  const fromHost = document_.onDidChange((sent) => {
    // The session ignores the document while the tab holds unaccepted work, so this is the only
    // place the controller learns that the bytes changed. A document that could not be read and
    // now can is the one refusal that would otherwise outlive its cause and go on blocking Save
    // over a file that is perfectly fine.
    if (refusal !== undefined && sent?.content !== undefined) {
      try {
        decoded = decodeTeam(sent.content);
        refusal = undefined;
      } catch {
        // Still unreadable. The reason stands, and it is still the truth to show.
      }
    }
    announce();
  });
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
          armed = false;
          announce();
          return;
        }
        if (draft !== undefined) {
          const merged = mergeTeam(accepted ?? value, value, draft);
          if (merged.conflicts.length > 0) {
            refused = { base: accepted ?? value, disk: value, conflicts: merged.conflicts };
            armed = false;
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
        armed = false;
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
   * Edit the member a row addresses. `index` is the row's place when it was drawn and `expect`
   * is who was standing there; `resolveIndex` re-finds the member when the list moved and refuses
   * the edit when it is gone, so text typed into one member's box can never be committed into
   * another's.
   */
  function editMemberAt(index: number, patch: MemberPatch, expect?: MemberIdentity): boolean {
    const team = held();
    if (team === undefined) return false;
    const target = resolveIndex(team.members, index, expect);
    if (target === undefined) return refuseStaleRow();
    const member = team.members[target] as Member;
    const next = structuredClone(team);
    next.members[target] = applyMemberPatch(member, patch);
    notice = undefined;
    post(next);
    return true;
  }

  /** Rename the member a row addresses, retargeting the fallback references that named it. */
  function renameMemberAt(index: number, nextName: string, expect?: MemberIdentity): boolean {
    const team = held();
    if (team === undefined) return false;
    const target = resolveIndex(team.members, index, expect);
    if (target === undefined) return refuseStaleRow();
    const member = team.members[target] as Member;
    const next = structuredClone(team);
    next.members[target] = { ...member, name: nextName };
    const from = typeof member.name === "string" ? member.name : "";
    notice = retargetFallbacks(next, from, nextName);
    post(next);
    return true;
  }

  /**
   * Say that a row's edit could not be placed. The row still shows what the person typed, and
   * they are told the edit was not taken rather than left to believe it was.
   */
  function refuseStaleRow(): false {
    notice = "That row's member is no longer in the file, so nothing was written. The list has moved; reload the row before editing it again.";
    announce();
    return false;
  }

  /**
  /**
   * What a discard costs: how many of the tab's members the file has no counterpart for, and how
   * many of the file's members would take their place. It is the number the button names, so the
   * person sees the size of what they are about to throw away before they throw it away.
   */
  function discardCost(tab: TeamFile, disk: TeamFile): { discarded: number; loaded: number } {
    const byName = (members: readonly Member[]): Map<string, Member[]> => {
      const buckets = new Map<string, Member[]>();
      for (const member of members) {
        const key = foldOf(member);
        const bucket = buckets.get(key);
        if (bucket === undefined) buckets.set(key, [member]);
        else bucket.push(member);
      }
      return buckets;
    };
    const mine = byName(tab.members);
    const theirs = byName(disk.members);
    const unmatched = (left: Map<string, Member[]>, right: Map<string, Member[]>): number => {
      let count = 0;
      for (const [key, bucket] of left) {
        const counterparts = right.get(key) ?? [];
        bucket.forEach((member, slot) => {
          if (!sameMemberValue(member, counterparts[slot])) count += 1;
        });
      }
      return count;
    };
    return { discarded: unmatched(mine, theirs), loaded: unmatched(theirs, mine) };
  }

  function discardSummary(): { discarded: number; loaded: number } | undefined {
    if (refused === undefined) return undefined;
    return discardCost(held() ?? refused.disk, refused.disk);
  }

  /**
   * Hand the tab back to the file. The merge said it cannot tell whose member is whose, and this
   * is the one exit that does not guess: the person's text is dropped and the file's own team is
   * what the tab holds. The session is given the file's value too, so the discarded text is not
   * left sitting in the session waiting for a save to write it out.
   */
  function discardToDisk(): boolean {
    if (refused === undefined) return false;
    const disk = refused.disk;
    refused = undefined;
    draft = undefined;
    dropped = [];
    notice = undefined;
    armed = false;
    accepted = disk;
    open?.change(disk);
    announce();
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
      const issue: ValidationIssue = { path: "file", message: refusal, layer: "structure" };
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
    setMemberEnabledAt(index, enabled, expect): boolean {
      return editMemberAt(index, { enabled }, expect);
    },
    discardSummary,
    discardArmed: () => armed,
    armDiscard(): void {
      armed = true;
      announce();
    },
    disarmDiscard(): void {
      if (!armed) return;
      armed = false;
      announce();
    },
    discardToDisk,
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
