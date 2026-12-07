// The team editor's document sync: one session, one merge, one report.
//
// The frame owns the document and the file; this module owns what the editor does with them.
// Everything the tab changes goes through `orca.document.session`, which coalesces edits,
// posts them at the debounce interval, and on a conflict hands both versions to `mergeTeam`.
// That is what makes an outside write unable to corrupt an in-progress edit: the tab never
// overwrites the disk and the disk never overwrites the tab, because members are aligned by
// name and only the fields each side actually moved are kept.
//
// The frame API is injected rather than read from the global, so a test runs this against
// `mockEditorHost`, which installs the real frame shell's document API over an in-memory file.
//
// Browser-safe: the injected API is the only thing it touches outside this module.

import type { EditorSession, EditorSessionOptions, OrcaFrameApi } from "orca/frame";
import type { HostFacts, Member, TeamFile, ValidationIssue } from "../shared/schema.ts";
import { nameKey } from "../shared/slots.ts";
import { decodeTeam, encodeTeam } from "./team-document.ts";
import { mergeTeam } from "./merge-team.ts";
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
  /** Why the open document was refused, or `undefined` when it opened. */
  refusal(): string | undefined;
  /** Change one member's fields, found by name: the array can be reordered on disk at any moment. */
  editMember(name: string, patch: MemberPatch): boolean;
  /** Rename one member. A rename is an edit to the identity, so it is said explicitly. */
  renameMember(currentName: string, nextName: string): boolean;
  /** Enable or hide one member, which is the toggle the member list shows. */
  setMemberEnabled(name: string, enabled: boolean): boolean;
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
  /** The last document that decoded, which is what a refused file never replaces. */
  let decoded: TeamFile | undefined;
  /** What the tab holds that the file cannot take yet, kept while a structure problem is open. */
  let draft: TeamFile | undefined;
  /** The last value the session accepted, which is what an outside write is merged against. */
  let accepted: TeamFile | undefined;
  let open: EditorSession<TeamFile> | undefined;
  let onReplace: { dispose(): void } | undefined;
  let settled: Promise<void> | undefined;
  const handlers = new Set<() => void>();

  function announce(): void {
    for (const handler of handlers) handler();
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
      // A document from outside the tab is the content both sides start from next time. A
      // draft the file cannot take yet is merged with it rather than thrown away with it.
      //
      // What the tab does not do is re-read the file while it holds a draft. A member the tab
      // never touched shows the value the tab last saw until the next save, when the merge
      // reconciles it. A held draft extends that window, because `flush()` refuses and the
      // merge waits, so the tab can show a stale member for as long as the draft stays invalid.
      onReplace = opened.onReplace((value) => {
        if (draft !== undefined) {
          const merged = mergeTeam(accepted ?? value, value, draft);
          draft = merged.team;
          dropped = merged.dropped;
        }
        accepted = value;
        announce();
      });
      return opened;
    },
    () => undefined,
  );

  /**
   * Post a value the person chose. A team the schema refuses on the structure layer is never
   * written: Save is what the headline promises is refused, and the tab keeps the work so the
   * field can be fixed rather than retyped.
   */
  function post(next: TeamFile): void {
    if (open === undefined) return;
    if (teamStatus(next, options.host).saveIssues.length > 0) {
      draft = next;
      announce();
      return;
    }
    draft = undefined;
    accepted = next;
    open.change(next);
  }

  /** The team the tab holds, or `undefined` while a refused document has nothing to hold. */
  function held(): TeamFile | undefined {
    return draft ?? open?.value ?? decoded;
  }
  /** Edit the member at `name`, matched by name because the array's order belongs to the disk. */
  function editMemberAt(name: string, patch: MemberPatch): boolean {
    const team = held();
    if (team === undefined) return false;
    const index = indexOfMember(team.members, name);
    if (index === undefined) return false;
    const member = team.members[index];
    if (member === undefined) return false;
    const next = structuredClone(team);
    next.members[index] = applyMemberPatch(member, patch);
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
      if (refusal === undefined) return live;
      // The tab holds a team but the document it was asked to open is unreadable, so the
      // bytes on disk are not the bytes the editor would write back. Editing may continue;
      // posting may not.
      const issue: ValidationIssue = { path: "", message: refusal, layer: "structure" };
      return {
        ...live,
        issues: [...live.issues, issue],
        saveIssues: [...live.saveIssues, issue],
        destructiveIssues: [...live.destructiveIssues, issue],
        saveBlocked: true,
        headline: `This file cannot be opened as a team: ${refusal}. Save is refused until it can.`,
      };
    },
    droppedEdits: () => dropped,
    refusal: () => refusal,
    applyValue(next): void {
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
      post(next);
    },
    editMember: editMemberAt,
    renameMember(currentName, nextName): boolean {
      const team = held();
      if (team === undefined) return false;
      const index = indexOfMember(team.members, currentName);
      if (index === undefined) return false;
      const member = team.members[index];
      if (member === undefined) return false;
      const next = structuredClone(team);
      next.members[index] = { ...member, name: nextName };
      post(next);
      return true;
    },
    setMemberEnabled(name, enabled): boolean {
      return editMemberAt(name, { enabled });
    },
    async flush(): Promise<void> {
      const opened = await opening;
      if (opened === undefined) return;
      // A held draft is refused whether or not it is saveable now. The session only sends what
      // `post` handed it, so a draft that had since become valid would "save" as a no-op and
      // leave the file behind the tab.
      if (draft !== undefined) {
        const blocking = teamStatus(draft, options.host).saveIssues;
        const why =
          blocking.length === 0
            ? "the tab holds an edit the file has not taken"
            : `${blocking.length} ${blocking.length === 1 ? "problem" : "problems"} block Save: ${blocking
                .map((issue) => issue.path)
                .join(", ")}`;
        throw new Error(`${why}; nothing was written`);
      }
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
