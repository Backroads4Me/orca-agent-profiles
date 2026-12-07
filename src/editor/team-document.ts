// The document the team editor holds: one team, exactly as its file holds it.
//
// `decodeTeam` is `JSON.parse` and nothing else. Opening a file must not rewrite it, so the
// editor never substitutes zod's parsed output for the author's own object: that output would add
// whatever default the schema grows next, and every added key lands in a file that people
// share through git. Validation is a separate call (`validateTeam`), which is what lets a
// broken team open, show its problems by path, and be edited out of being broken.
//
// A document the editor cannot represent throws. The alternative, an empty team that encodes
// successfully, is how an unreadable file becomes a written empty one.
//
// Browser-safe: it imports no runtime code.

import type { EditorContent } from "orca/frame";
import type { TeamFile } from "../shared/schema.ts";

/** The keys the editor draws and the merge keys on; without them there is nothing to show. */
const REQUIRED_OBJECT_FIELDS = ["team", "lead"] as const;

/** A document the editor will not open. Nothing is written, and the file on disk is untouched. */
export class UnrepresentableDocument extends Error {
  constructor(reason: string) {
    super(`this is not a team file: ${reason}`);
    this.name = "UnrepresentableDocument";
  }
}

function reasonFor(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The text a team file is written as: two-space JSON with a trailing newline. */
export function teamText(team: TeamFile): string {
  return `${JSON.stringify(team, null, 2)}\n`;
}

/** The open document as a team. Throws `UnrepresentableDocument` rather than answering empty. */
export function decodeTeam(content: EditorContent): TeamFile {
  if (content.kind !== "text") throw new UnrepresentableDocument("a team file is text");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.text);
  } catch (error) {
    throw new UnrepresentableDocument(`it is not valid JSON (${reasonFor(error)})`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new UnrepresentableDocument("the top level is not an object");
  }
  const record = parsed as Record<string, unknown>;
  for (const field of REQUIRED_OBJECT_FIELDS) {
    const value = record[field];
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new UnrepresentableDocument(`${field} is missing or is not an object`);
    }
  }
  if (!Array.isArray(record.members)) throw new UnrepresentableDocument("members is missing or is not an array");
  for (const [index, member] of record.members.entries()) {
    if (member === null || typeof member !== "object" || Array.isArray(member)) {
      throw new UnrepresentableDocument(`members.${index} is not an object`);
    }
  }
  // The author's object, key order and all: encoding it again writes the same bytes.
  return parsed as TeamFile;
}

/** The team as the document Orca posts back. */
export function encodeTeam(team: TeamFile): { kind: "text"; text: string } {
  return { kind: "text", text: teamText(team) };
}
