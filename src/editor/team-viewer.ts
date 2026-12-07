// The team viewer's half of the frame: read the document, report the team, never write.
//
// The frame owns the document and the file. This module owns what the viewer does with them: it
// opens `orca.document.session`, decodes what Orca sends, and tells the view to draw. There is no
// write path here at all - no edit, no draft, no save, no flush - because the owner's agent edits
// the team file and the UI displays it (D54). What reaches the file reaches it through the agent's
// own CLI, so the one thing this module has to guarantee is that nothing it does can put bytes
// there: it never calls `applyEdit`, and it never asks the session to send anything.
//
// That leaves exactly one way the file ever changes under the viewer, which makes refresh the main
// path rather than a race to win. An outside change arrives twice - once as a document Orca
// pushes, once as a value the session replaced - and both end in the same place: decode it, hold
// it, redraw. With no work held on the tab side there is nothing to reconcile and no ordering to
// get wrong.
//
// Two things follow from being a viewer rather than an editor, and both are load-bearing:
//
//   A document it cannot read is a reason, not an empty team, and the reason names the key. The
//   bytes on disk are untouched throughout, because nothing here can touch them.
//
//   Decoding never throws at Orca. `decode` runs inside the host's own document dispatch, so an
//   exception there is thrown into the loop that hands the document to every handler, including
//   this module's own. An unreadable file answers `null`, and `refusal` says why.
//
// The frame API is injected rather than read from the global, so a test runs this against
// `mockEditorHost`, which installs the real frame shell's document API over an in-memory file.
//
// Browser-safe: the injected API is the only thing it touches outside this module.

import type { EditorContent, EditorSession, OrcaFrameApi } from "orca/frame";
import type { HostFacts, TeamFile } from "../shared/schema.ts";
import { decodeTeam } from "./team-document.ts";
import { refusedStatus, teamStatus, type TeamStatus } from "./team-status.ts";

export type TeamViewerOptions = {
  /** The frame API: `globalThis.orca` in Orca, `mockEditorHost().orca` in a test. */
  frame: OrcaFrameApi;
  /** Absent in the frame, which is what leaves host rules held rather than wrong (amendment 2). */
  host?: HostFacts;
};

/** What the frame drives: read the team, hear about the file, and stop. */
export type TeamViewer = {
  /** Resolves once the theme, the locale and the first document are in. */
  ready(): Promise<void>;
  /** The team as the file holds it. Throws the refusal when the document could not be read. */
  value(): TeamFile;
  /** What to draw: the team's problems, what this host could not check, and the members. */
  status(): TeamStatus;
  /** Why the open document was refused, or `undefined` while it is being shown. */
  refusal(): string | undefined;
  /** Hear about a document that arrived from outside, which is the only change there is. */
  onDidChange(handler: () => void): () => void;
  dispose(): void;
};

/**
 * Open the document and report the team. Surviving a refused document matters: the difference
 * between telling the person which key is wrong and showing them an empty team is the difference
 * between them asking their agent to fix the file and them believing it is fine.
 */
export function createTeamViewer(options: TeamViewerOptions): TeamViewer {
  const document_ = options.frame.document;
  if (!document_) throw new Error("the team viewer needs a custom editor frame: orca.document is absent");

  let refusal: string | undefined;
  /** The last document that decoded, which a refused document never replaces. */
  let decoded: TeamFile | undefined;
  let open: EditorSession<TeamFile | null> | undefined;
  let onReplace: { dispose(): void } | undefined;
  let settled: Promise<void> | undefined;
  const handlers = new Set<() => void>();

  function announce(): void {
    for (const handler of handlers) handler();
  }

  /** Hold one document's bytes, or hold the reason they are not a team. The one place that reads. */
  function take(content: EditorContent): void {
    try {
      decoded = decodeTeam(content);
      refusal = undefined;
    } catch (error) {
      // The reason replaces the team rather than sitting beside it: a file the viewer cannot read
      // has nothing to show, and a stale team over an unreadable file reads as a file that is fine.
      refusal = error instanceof Error ? error.message : String(error);
      decoded = undefined;
    }
  }

  const session = document_.session<TeamFile | null>({
    decode: (content) => {
      take(content);
      return decoded ?? null;
    },
  });

  // The two refresh paths. The session's `onReplace` carries a value the session has accepted,
  // which is the ordinary one now that nothing on the tab side can hold work back. The document's
  // `onDidChange` carries the bytes. They reach the same state by different routes, so the view
  // redraws from either; a viewer wired to only one still refreshes most of the time, which is the
  // kind of failure that waits for a Sunday.
  const opening: Promise<EditorSession<TeamFile | null> | undefined> = session.then(
    (opened) => {
      open = opened;
      onReplace = opened.onReplace((value) => {
        if (value !== null) {
          decoded = value;
          refusal = undefined;
        }
        // A `null` here is a file that does not decode; `take` ran a moment ago and left the reason
        // in place, which is what the view shows.
        announce();
      });
      return opened;
    },
    () => undefined,
  );

  const fromHost = document_.onDidChange((sent) => {
    if (sent?.content !== undefined) {
      take(sent.content);
    }
    announce();
  });

  return {
    async ready(): Promise<void> {
      settled ??= opening.then(() => undefined);
      await settled;
    },
    value(): TeamFile {
      if (refusal !== undefined) throw new Error(refusal);
      if (decoded === undefined) throw new Error("the team document has not arrived");
      return decoded;
    },
    status(): TeamStatus {
      if (refusal !== undefined) return refusedStatus(refusal);
      if (decoded === undefined) return refusedStatus("no document has arrived yet");
      return teamStatus(decoded, options.host);
    },
    refusal: () => refusal,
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
