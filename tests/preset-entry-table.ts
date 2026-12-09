// The entries that are not presets, in one table.
//
// `src/shared/preset-provider.ts` states what a preset entry is exactly once, as `presetEntrySchema`,
// and every route into a consumer parses through it: the shipped document, a provider's `list()`, and
// a provider's `get(id)`. This table is one row per rule that schema expresses, and
// `tests/preset-provider.test.ts` runs each row through all three routes, so a rule that stops being
// enforced on one route shows up as a row that is green when it should be red. A row is also what a
// new required field earns: add the field to the schema, add the row here.
//
// The pre-fix and post-fix probe reads the same rows, so what a row used to do is measured against the
// table the tests hold rather than against a second list that could drift from it.
import { validTeam } from "./team-fixtures.ts";

/** One shipped-shaped entry as data: a preset is an id, a name, and a team's bytes. */
export function presetEntry(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: `${id} label`, team: structuredClone(validTeam()), ...overrides };
}

/** An entry shaped like the shipped ones with one field left out entirely. */
function withoutField(id: string, field: string): Record<string, unknown> {
  const built = presetEntry(id);
  delete built[field];
  return built;
}

/** A team's bytes with the header replaced, which is what `runListPresets` reads a description from. */
function teamWithoutHeader(header: unknown): Record<string, unknown> {
  const team = structuredClone(validTeam()) as Record<string, unknown>;
  team["team"] = header;
  return team;
}

/** One violation of the entry schema, and what a refusal has to say about it. */
export type EntryRow = {
  /** What the row is, for the assertion message. */
  label: string;
  /** The entry as a source would hand it over. */
  entry: unknown;
  /** The words the refusal has to carry, so a refusal that names nothing cannot pass. */
  says: RegExp;
};

/** The headline row: the entry that used to reach `preset.team.team.description` and throw there. */
export const HEADERLESS_ENTRY: Record<string, unknown> = { id: "a", name: "A", team: {} };

export const ENTRY_ROWS: readonly EntryRow[] = [
  { label: "no entry at all", entry: undefined, says: /is missing, or is not an object/ },
  { label: "a null entry", entry: null, says: /is missing, or is not an object/ },
  { label: "text where an entry belongs", entry: "starter-five", says: /is missing, or is not an object/ },
  { label: "a number where an entry belongs", entry: 5, says: /is missing, or is not an object/ },
  { label: "a list where an entry belongs", entry: [presetEntry("nested")], says: /is missing, or is not an object/ },
  { label: "an entry with no id", entry: withoutField("one", "id"), says: /\.id is missing, not text, or blank/ },
  { label: "an entry whose id is a number", entry: presetEntry("one", { id: 7 }), says: /\.id is missing, not text, or blank/ },
  { label: "an entry whose id is blank", entry: presetEntry("   "), says: /\.id is missing, not text, or blank/ },
  { label: "an entry with no name", entry: withoutField("one", "name"), says: /\.name is missing, not text, or blank/ },
  { label: "an entry whose name is blank", entry: presetEntry("one", { name: "   " }), says: /\.name is missing, not text, or blank/ },
  { label: "an entry with no team", entry: withoutField("one", "team"), says: /\.team is missing, or is not an object/ },
  { label: "an entry whose team is text", entry: presetEntry("one", { team: "not a team" }), says: /\.team is missing, or is not an object/ },
  { label: "an entry whose team is a list", entry: presetEntry("one", { team: [] }), says: /\.team is missing, or is not an object/ },
  { label: "an entry whose team carries no header", entry: presetEntry("one", { team: teamWithoutHeader(undefined) }), says: /needs a header/ },
  { label: "an entry whose team header is text", entry: presetEntry("one", { team: teamWithoutHeader("nope") }), says: /needs a header/ },
  { label: "an entry whose header description is a number", entry: presetEntry("one", { team: teamWithoutHeader({ name: "n", description: 42 }) }), says: /description is not text/ },
  { label: "the headline entry, a team with nothing in it", entry: HEADERLESS_ENTRY, says: /needs a header/ },
];
