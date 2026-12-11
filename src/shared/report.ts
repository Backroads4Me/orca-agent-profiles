// The validator's answer, divided into the layers a report is built from.
//
// `validateTeam` answers with one flat list of issues, each tagged with the layer that
// produced it, and every surface that shows that answer has to cut it the same way: a
// structure issue fails a run, a host issue fails only a run that asked the host, an
// unchosen value and an unverified rule are reported and never fail anything (amendment 2).
// Where those lines fall is a rule, and two commands that drew them differently would tell
// an owner two different things about one file. So the cutting lives here, and
// `tools/check-teams.ts` and the team CLI both render from it.
//
// Browser-safe: this module imports types only.
import type { UnverifiedEntry, ValidationIssue, ValidationResult } from "./schema.ts";

/** What the marker in front of a reported line means. */
export const REPORT_MARKERS = {
  /** A failure of the file's own shape or values. */
  structure: "",
  /** A failure of a rule that was asked of a host, in a run that supplied one. */
  host: "",
  /** A value the team leaves unchosen: reported, never failed (amendment 5). */
  unchosen: "!",
  /** A rule that could not be answered: reported, never failed (amendment 2). */
  unverified: "?",
} as const;

/** The validator's issues and unverified entries, split into the four report layers. */
export type ReportLayers = {
  structure: ValidationIssue[];
  host: ValidationIssue[];
  unchosen: ValidationIssue[];
  unverified: UnverifiedEntry[];
};

/** One reported line, before any surface puts its own indentation on it. */
export type ReportEntry = { marker: string; path: string; message: string };

/**
 * Split a validator's answer into the layers a report reads.
 *
 * Anything with the shape of a `ValidationResult` answers, so a caller holding the two
 * arrays - a file whose JSON did not parse, a team read through a path the validator was
 * already asked about - reports through the same cut as one that parsed.
 */
export function reportLayers(answer: Pick<ValidationResult, "issues" | "unverified">): ReportLayers {
  return {
    structure: answer.issues.filter((issue) => issue.layer === "structure"),
    host: answer.issues.filter((issue) => issue.layer === "host"),
    // A value the team leaves unchosen is neither a structure failure nor a host failure: the
    // shipped preset leaves agents blank on purpose (amendment 5), so it is reported and not failed.
    unchosen: answer.issues.filter((issue) => issue.layer === "incomplete"),
    unverified: [...answer.unverified],
  };
}

/**
 * The lines to report, failures first, then unchosen values, then unverified rules.
 *
 * The order is the order of consequence: whoever reads the report meets what blocks them
 * before what merely informs them.
 */
export function reportEntries(layers: ReportLayers): ReportEntry[] {
  const entries: ReportEntry[] = [];
  for (const issue of layers.structure) entries.push({ marker: REPORT_MARKERS.structure, path: issue.path, message: issue.message });
  for (const issue of layers.host) entries.push({ marker: REPORT_MARKERS.host, path: issue.path, message: issue.message });
  for (const issue of layers.unchosen) entries.push({ marker: REPORT_MARKERS.unchosen, path: issue.path, message: issue.message });
  for (const entry of layers.unverified) entries.push({ marker: REPORT_MARKERS.unverified, path: entry.path, message: entry.message });
  return entries;
}

/** The four counts a report's summary line carries, in the same order as the layers. */
export function reportParts(layers: ReportLayers): string[] {
  return [
    layers.structure.length === 0 ? "structure clean" : `${layers.structure.length} structure issue(s)`,
    layers.host.length === 0 ? "no host rule failed" : `${layers.host.length} host rule(s) failed`,
    layers.unchosen.length === 0 ? "nothing unchosen" : `${layers.unchosen.length} value(s) left unchosen`,
    layers.unverified.length === 0 ? "nothing unverified" : `${layers.unverified.length} host rule(s) unverified`,
  ];
}
