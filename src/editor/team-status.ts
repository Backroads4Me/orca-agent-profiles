// What the editor says about the team while it is being edited.
//
// Three layers, kept apart because they block different things. A structure issue is the file
// being wrong and is what Save refuses (amendment 6). A host issue says a value is wrong for
// this machine. An unverified entry says the plugin could not ask this machine, which stays
// non-blocking for the live status and refuses only Import and Install (amendment 2); the
// frame has no filesystem and no CLI, so every host rule it shows arrives as unverified.
//
// Every slot comparison goes through the shared helper: `slotValue` for agent, model and
// effort (amendment 75). A hand-written trim or fold here is how an editor and a validator
// start disagreeing about the same team; a member's name is compared the same way, in the merge.
//
// Browser-safe: it imports no runtime code.

import { gateIssues, validateTeam, type HostFacts, type UnverifiedEntry, type ValidationIssue, type TeamFile } from "../shared/schema.ts";
import { slotValue } from "../shared/slots.ts";

/** How one member reads in the member list. */
export type MemberStatus = {
  /** The member as the file spells it, which is the label a person reads. */
  name: string;
  /** `problem` blocks Save, `unverified` only colours the row, `ok` is nothing to report. */
  tone: "ok" | "unverified" | "problem";
  /** The lines under the member, in the order the validator raised them. */
  lines: string[];
};

/** The team as the editor's status bar and member list read it. */
export type TeamStatus = {
  /** Every issue, at the path that names the field (brief 330-345). */
  issues: ValidationIssue[];
  /** The issues Save refuses: the structure layer only (amendment 6). */
  saveIssues: ValidationIssue[];
  /** Host rules this machine could not answer. Shown, never blocking (amendment 2). */
  unverified: UnverifiedEntry[];
  /** What Import and Install would refuse, which is the only place `unverified` counts. */
  destructiveIssues: ValidationIssue[];
  members: MemberStatus[];
  saveBlocked: boolean;
  /** The one line the editor's header shows. */
  headline: string;
};

/** `members.3.whenToUse` and `members.3` belong to slot 3; nothing else does. */
function belongsTo(path: string, index: number): boolean {
  return path === `members.${index}` || path.startsWith(`members.${index}.`);
}

/**
 * The live report for a team as it stands in the tab. `host` is absent in the frame, which is
 * what turns the four host rules into unverified entries rather than problems (D9).
 */
export function teamStatus(team: TeamFile, host?: HostFacts): TeamStatus {
  const result = validateTeam(team, host);
  const saveIssues = gateIssues(result, "save");
  const destructiveIssues = gateIssues(result, "import");

  const members = team.members.map((member, index): MemberStatus => {
    const lines: string[] = [];
    for (const issue of result.issues) {
      if (belongsTo(issue.path, index)) lines.push(`${issue.path}: ${issue.message}`);
    }
    for (const entry of result.unverified) {
      if (belongsTo(entry.path, index)) lines.push(`${entry.path}: ${entry.message}`);
    }
    // A slot the author left blank is a choice still to be made, not a wrong value, so it is
    // read the way the validator reads it: through `slotValue`, which says a run of spaces is
    // no choice at all.
    if (slotValue("agent", member.agent) === undefined) lines.push(`members.${index}.agent: no agent chosen yet`);
    if (slotValue("model", member.model) === undefined) lines.push(`members.${index}.model: no model set; the agent's own default runs`);
    const hasProblem = result.issues.some((issue) => belongsTo(issue.path, index));
    const hasUnverified = result.unverified.some((entry) => belongsTo(entry.path, index));
    const name = typeof member.name === "string" ? member.name : "";
    return {
      name,
      tone: hasProblem ? "problem" : hasUnverified ? "unverified" : "ok",
      lines,
    };
  });

  const problemCount = saveIssues.length;
  const unverifiedCount = result.unverified.length;
  const headline =
    problemCount > 0
      ? `${problemCount} ${problemCount === 1 ? "problem" : "problems"}: Save is refused until they are fixed, so the tab keeps the edit and nothing is written`
      : unverifiedCount > 0
        ? `Team OK. ${unverifiedCount} ${unverifiedCount === 1 ? "value is" : "values are"} unverified on this host: editing stays open, Import and Install wait`
        : "Team OK";

  return {
    issues: result.issues,
    saveIssues,
    unverified: result.unverified,
    destructiveIssues,
    members,
    saveBlocked: problemCount > 0,
    headline,
  };
}

