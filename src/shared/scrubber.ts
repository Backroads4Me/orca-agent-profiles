// The export scrubber (brief 140-146, S5).
//
// A team file is shared through git and read on other machines, so the bytes an
// export writes must carry no private key, token, credential pair, URL
// credentials, email or ssh target, IP address, home-directory path or bot-folder
// path. Before any write, the scrubber scans the strings that travel - the lead's
// and every member's `instructions`, `whenToUse` and `notFor` - and reports each
// match by class and count. The export refuses until every match is removed or
// explicitly accepted by the owner.
//
// Two rules the scrubber holds itself:
//
//   - A report carries class, field path and count, never the matched value. The
//     report is shown to a human and may be logged; echoing a match would make the
//     scrubber itself the leak.
//   - The rule set is the shared one in `secret-rules.ts`, the same patterns the
//     privacy gate runs, so the two consumers cannot drift into divergent shapes.
//     `tests/scrubber.test.ts` pins the gate and the scrubber against each other.
//
// The prose in those fields is the team's guidance and must survive: sentences
// naming an agent, a model tier or a role are not secrets, and every rule ships a
// near-miss that proves it stays silent on them.
//
// Browser-safe: this module imports nothing but its rule set, and the home
// directory it scrubs is supplied by the caller.

import { pathShapeRules, SECRET_RULES } from "./secret-rules.ts";

/** One string the export carries, named by where it sits in the team file. */
export type ScrubField = { path: string; text: string };

/** The host facts the path rules need. No reading of the environment here. */
export type ScrubHost = {
  /** The user's home directory, as an absolute path. */
  home: string;
};

/** One rule's matches inside one field: class, where, and how many. Never what. */
export type ScrubFinding = {
  path: string;
  rule: string;
  count: number;
};

/** A finding the owner has decided is not private: this class, on this field. */
export type ScrubAcceptance = {
  path: string;
  rule: string;
};

/** What a scan found, with the report a surface shows before anything is removed. */
export type ScrubReport = {
  findings: ScrubFinding[];
  /** Matches per class across all fields, for the "what was found" summary. */
  counts: Record<string, number>;
  /** Whether the scan found nothing, which is the state a save may skip. */
  clean: boolean;
  /** Human-readable lines of `path: N class`; never carries a matched value. */
  summary(): string[];
};

/** Every rule the scrubber runs: the shared secret shapes plus the shared path rules. */
export function scrubRules(host: ScrubHost): { name: string; plural: string; pattern: RegExp }[] {
  return [...SECRET_RULES, ...pathShapeRules(host.home)];
}

/** Count matches of one rule in one text. A global copy so `lastIndex` is not shared. */
function countMatches(pattern: RegExp, text: string): number {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  let count = 0;
  for (const _match of text.matchAll(global)) count += 1;
  return count;
}

/**
 * Scan the strings an export carries. Each finding says the class, the field and
 * the count; the matched text appears nowhere in the result.
 */
export function scrubFields(fields: readonly ScrubField[], host: ScrubHost): ScrubReport {
  const rules = scrubRules(host);
  const pluralByRule = new Map(rules.map((rule) => [rule.name, rule.plural]));
  const findings: ScrubFinding[] = [];
  const counts: Record<string, number> = {};

  for (const field of fields) {
    if (field.text === "") continue;
    for (const rule of rules) {
      const count = countMatches(rule.pattern, field.text);
      if (count === 0) continue;
      findings.push({ path: field.path, rule: rule.name, count });
      counts[rule.name] = (counts[rule.name] ?? 0) + count;
    }
  }

  return {
    findings,
    counts,
    clean: findings.length === 0,
    summary() {
      // The class word comes from the rule's own plural, so two matches of
      // `ipv4 address` read as `2 ipv4 addresses`, not `2 ipv4 addresss`. This is
      // the line a person decides on before accepting an export.
      return findings.map((finding) => {
        const word = finding.count === 1 ? finding.rule : pluralByRule.get(finding.rule) ?? `${finding.rule}s`;
        return `${finding.path}: ${finding.count} ${word}`;
      });
    },
  };
}

/**
 * Scan one value the export carries, under the same report contract as
 * `scrubFields`: class and count, never the match.
 */
export function scrubValue(path: string, text: string, host: ScrubHost): ScrubReport {
  return scrubFields([{ path, text }], host);
}

/**
 * What still blocks the export once the owner's acceptances are taken into
 * account. The export runs only when this is empty: every match removed, or
 * explicitly accepted as "this class on this field is not private" (D17: the save
 * opens with zero unresolved matches).
 */
export function unresolved(report: ScrubReport, accepted: readonly ScrubAcceptance[] = []): ScrubFinding[] {
  return report.findings.filter(
    (finding) =>
      !accepted.some((each) => each.path === finding.path && each.rule === finding.rule),
  );
}

/** Whether the export may write, given the owner's acceptances. */
export function exportAllowed(report: ScrubReport, accepted: readonly ScrubAcceptance[] = []): boolean {
  return unresolved(report, accepted).length === 0;
}

/**
 * The strings an export carries, named by their dotted position (brief 146-149):
 * the lead's instructions and each member's instructions, `whenToUse` and `notFor`.
 * Values are scanned as the author wrote them; nothing here trims (amendment 58).
 */
export function scrubFieldsOf(team: {
  lead?: { instructions?: string };
  members?: { instructions?: string; whenToUse?: string; notFor?: string }[];
}): ScrubField[] {
  const fields: ScrubField[] = [];
  const lead = team.lead;
  if (lead?.instructions !== undefined) fields.push({ path: "lead.instructions", text: lead.instructions });
  (team.members ?? []).forEach((member, index) => {
    for (const key of ["instructions", "whenToUse", "notFor"] as const) {
      const value = member[key];
      if (value !== undefined) fields.push({ path: `members.${index}.${key}`, text: value });
    }
  });
  return fields;
}
