// Where the plugin's stable copy lives, relative to the user's home directory.
//
// This module is the single source of that location (D14, D28). The manifest's
// `contributes.mcpServers` bootstrap spells the same segments out, because a manifest
// cannot import code; `tests/mcp-server.test.ts` fails when the two disagree, and the
// launch tests install the server at the path built from these segments.
//
// Pure data with no imports, so every surface, the browser-side panel included, can
// import it.

/** The stable copy's directory under the home directory: `~/.orca/scripts/agent-profiles`. */
export const STABLE_COPY_DIR_SEGMENTS = [".orca", "scripts", "agent-profiles"] as const;

/** The bundled MCP server's file name inside the stable copy directory. */
export const MCP_SERVER_FILE = "mcp-server.mjs";

/** The stable copy of the MCP server, as segments under the home directory. */
export const MCP_SERVER_SEGMENTS = [...STABLE_COPY_DIR_SEGMENTS, MCP_SERVER_FILE] as const;

/**
 * The export the manifest's bootstrap calls on the imported stable copy. The server
 * module exports it and runs it itself only when it is the process entry.
 */
export const MCP_SERVER_MAIN_EXPORT = "main";
