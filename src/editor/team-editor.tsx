// The build entry for dist/team-editor.html: the `*.team.json` custom editor frame.
// Slice S9 replaces this file's placeholder body with the team editor that syncs
// through `orca.document.session({ decode, encode, merge })`, merging members by name.
//
// A frame talks to Orca through the global `orca` object and receives the open
// document; it never gets a file path or the file system.

const root = document.getElementById("root");

if (root) {
  const title = document.createElement("h1");
  title.textContent = "Team";
  const note = document.createElement("p");
  note.textContent = "The team editor loads here.";
  root.append(title, note);
}
