// The adversarial prose corpus: guidance a team file really carries, written to sit
// as close to each secret class as ordinary English gets. It seeds the word list of
// the P1 generator (`tests/prose-language.ts`), so generated prose sits where real
// guidance sits, and `tests/scrubber-properties.test.ts` asserts that no entry
// produces a definite finding in either consumer. A possible finding on an entry is
// expected and is not a failure (amendment 66): the corpus is seed material, not the
// guarantee.
//
// The entries are written out whole, not assembled, so the privacy gate's scan of the
// committed tree reads them too.

/** Entries by the kind of near miss they are, so a failure names what it hit. */
export const PROSE_CORPUS: Readonly<Record<string, readonly string[]>> = {
  // The five strings the round-2 probe showed blocking an export, verbatim.
  "round-2 probe": [
    "Handles basic implementations.",
    "Does basic troubleshooting.",
    "Checks bearer token-validation rules.",
    "Implements token-bucket rate limiting; never log api_key: environment-variable.",
    "Target Orca version 1.4.286.0 or higher",
    "The config lives under the home directory.",
  ],
  "role descriptions": [
    "Reviews pull requests for correctness, security and basic style.",
    "Bearer of bad news: reports failing gates plainly and early.",
    "Writes the authorization flow and its tests, never the credentials themselves.",
    "Owns password reset and secret rotation docs; the secrets live in the vault.",
    "Basic Auth is explained in the handbook; never paste credentials into a team file.",
    "The API key: stored in the environment, read at startup, never written down.",
    "Authorization: required on every call, granted by the platform team.",
    "Authorization: see the security handbook for the header format.",
    "Explains the bearer token flow to new engineers in plain English.",
    "Handles basic HTTP plumbing, retries and backoff.",
    "The secret: there is no shortcut, read the failing test first.",
    "Password: never in a team file, never in a commit, never in a chat.",
    "Does basic triage of incoming issues and labels them.",
    "Basic usage first; advanced flags only when the basic path fails.",
    "Bearer tokens are rotated by the platform, not by this role.",
    "Bearer GitHub alerts go to the lead, who triages them.",
    "bearer v2 tokens are rotated weekly by the platform.",
    "Basic JavaScript knowledge is enough for this role.",
  ],
  "tier sentences": [
    "Use the high effort tier for architecture and the low tier for formatting.",
    "Tier 1 is the fast local model; Tier 2 is the hosted reasoning model.",
    "Escalate to xhigh only after two failures with evidence.",
    "Senior Dev: the strongest local model, used when an Engineer failed twice.",
    "Prefer the medium effort level unless the reviewer asks for more.",
    "Reasoning effort: high for planning, minimal for renames.",
  ],
  "algorithm names": [
    "Sign webhooks with HMAC-SHA256 and verify with a constant-time compare.",
    "Encrypt at rest with AES-256-GCM; hash passwords with Argon2id or bcrypt at cost 12.",
    "Keys are Ed25519 or RSA-4096; key exchange is X25519.",
    "PBKDF2-HMAC-SHA512 with 600000 iterations is the floor.",
    "JWT validation accepts RS256 and ES256 only, never none.",
    "Use Base64URL without padding for ids, CRC32 for checksums, UTF-8 everywhere.",
    "OAuth2 with PKCE for the CLI, client credentials for services.",
    "Rate limits use a token-bucket; queues use a leaky-bucket.",
    "SHA-256 digests identify artifacts; SHA-1 is legacy only.",
    "Implements TOTP per RFC 6238 and WebAuthn level 2.",
  ],
  "version strings": [
    "Requires Node 22.18.0 or later.",
    "Pinned to zod 4.6.7 and esbuild 0.28.2.",
    "Built against version 1.4.28.0 of the runtime.",
    "Upgrade from v2.10.3.1 to v2.11.0.0 before the release.",
    "Windows build 10.0.19041.1 is the oldest supported.",
    "Python 3.12.1 and Go 1.22.4 are on the build image.",
    "Release 2026.12.6.1 ships the new editor.",
    "semver ranges like ^1.2.3 and ~4.5.6 are allowed.",
    "The 1.2.3.4.5 build number scheme is internal.",
  ],
  "path-like fixture names": [
    "my-app/api/key names the env var the service reads.",
    "Fixtures live in tests/fixtures/home/readme.md and tests/fixtures/users/list.json.",
    "Edit src/shared/secret-rules.ts and docs/users/guide.md together.",
    "packages/home-page/index.ts renders the landing page.",
    "The GET /users/42/profile route and the /users/{id} route are public.",
    "Put generated files under ./home/build, never under the repository root.",
    "The /home route renders the dashboard.",
    "A path like C:\\Users\\... is elided on purpose in the docs.",
    "Paths look like /home/<user>/projects or /home/$USER/projects in examples.",
    "Read ~/projects/notes.md before starting.",
    "The worker writes to the bots table, not to a folder.",
  ],
  "addresses and identifiers": [
    "Pin acme-utils@2.1.0 and @types/node, never a floating tag.",
    "Mention @reviewer in the pull request when it is ready.",
    "docs.example.com has the guide; the status page is status.example.com.",
    "The registry URL https://registry.example.com/@acme/utils/-/utils-1.2.3.tgz is public.",
    "skipEmptyWhenToUse, ghostlyComponentRenderer and AKIAlikeIdentifierName are schema names.",
    "sk-learn style pipelines and the sk prefix are unrelated to keys.",
  ],
};

/** Every corpus entry, flattened, with the kind it belongs to. */
export function corpusEntries(): { kind: string; text: string }[] {
  return Object.entries(PROSE_CORPUS).flatMap(([kind, texts]) => texts.map((text) => ({ kind, text })));
}
