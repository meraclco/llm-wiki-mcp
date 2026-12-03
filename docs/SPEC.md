# llm-wiki-mcp spec

Version 0.3, 2026-12-03. Generic version of the design draft. It names no real person and no real KB.

## Goal

One MCP server gives every AI client the same markdown knowledge bases (KBs). A KB is a GitHub repo of markdown pages. Every write is one git commit. Clients: Claude app (web, desktop, phone), Claude Code, Codex, ChatGPT, headless bots.

## Not in v1

- Per-token scopes. Each token record carries `scopes: "*"`, so scopes can come later without a migration.
- Delete and move tools. The owner deletes and moves pages in a local clone.
- Embeddings. Full-text search only.
- Binary files in a KB. PDFs, scans and images live in a vault.
- R2 vaults. The vault interface allows them later.

## Configuration

Everything personal lives in configuration, never in the code.

```json
{
  "kbs": [
    { "id": "work", "repo": "owner/work-kb", "branch": "main", "reads": [] },
    { "id": "life", "repo": "owner/life-kb", "branch": "main", "reads": ["work"] }
  ],
  "vaults": [
    { "id": "vault", "kind": "local", "path": "~/kb/vault" }
  ]
}
```

- `reads` lists the KBs that a session in this KB may also read and search. Access is one way. In the example, `life` reads `work`, and `work` never reads `life`.
- A page in KB A links to a page in KB B with a prefix: `[[work:Page Title]]`. The server refuses a write that adds a prefixed link to a KB that A may not read.
- The Worker reads the config from the `KB_CONFIG` variable. The local stdio server reads it from a JSON file given by `--config` or `LLM_WIKI_CONFIG`. In the local config, each KB also has `path`, the local clone.
- `ALLOWED_GITHUB_LOGINS`: comma-separated GitHub logins that may sign in with OAuth.

## KB layout

A KB repo follows this layout. The server depends only on the parts marked "required".

```
<kb>/
├── index.md            # required: catalog, one line per page
├── log.md              # required: append-only timeline
├── skills/<name>/SKILL.md   # optional: rules the server ships to clients
├── wiki/               # pages
├── sources/            # filed raw sources, markdown only
└── documents/          # working bundles, markdown only
```

Page header (checked on every write to `wiki/`):

```markdown
# Page Title

**Summary**: One sentence.
**Tags**: #tag1 #tag2
**Created**: 2026-12-03T10:00:00+00:00
**Last Updated**: 2026-12-03T10:00:00+00:00

---
```

A page may start with YAML frontmatter before the title. Project hubs use it (`type: project`, `kind`, `status`, `repo`).

## Tools

Every tool takes `kb`. A call without `kb` fails with `KB_REQUIRED` and a hint to call `guide`.

| Tool | Inputs | Behaviour |
|---|---|---|
| `guide` | `kb?` | KB list with `reads`, the skill list, the KB's `erwiki-guide`-style skill text if present (any skill named `*-guide`), project list with status, last 10 log entries. The server instructions say: call this first when the client has no skills support. |
| `map` | `kb, dir?` | Pages of a folder with their one-line summaries. |
| `search` | `kb, query, dir?, max?, include_readable?` | D1 FTS5 search. Ranking: exact title, then title hit, then body hit. A multi-word query with no hits retries with OR. Returns kb, path, title, summary, snippet. `include_readable` (default true) adds hits from KBs in `reads`. |
| `read` | `kb, path, section?, offset?, limit?` | Text plus `sha`. `section` returns one heading's section. `path` may be a prefixed title such as `work:Page Title` when the KB may read that KB. |
| `project` | `kb, name?, cwd?` | Hub page and subpages of a project. `cwd` matches the hub's `repo:` field and works only in the local server. Without both, lists projects. |
| `backlinks` | `kb, page` | Pages that link to the page, and pages that name its title without a link. |
| `write_page` | `kb, path, content, sha?, overwrite?, message?` | A new page needs no sha. Replacing needs `sha` and `overwrite: true`. Stamps `Last Updated`. Reply: commit, backlinks, unlinked mentions. |
| `edit_page` | `kb, path, sha, op, ...` | Ops: `replace` (`old_string`/`new_string`, also `old_text`/`new_text`), `append`, `replace_section`, `insert_after_section`, `set_metadata`. Reply shows 5 lines around the change. |
| `append_log` | `kb, type, title, bullets, pages?` | Appends `## [YYYY-MM-DD] type | title` and bullets to `log.md`. Retries conflicts itself, 3 tries. |
| `index_entry` | `kb, page, summary, tags?, section` | Adds or replaces the page's line in `index.md`. Same retry. |
| `vault_find` | `vault?, query` | Local server only in v1: lists vault files whose path matches. The Worker returns `VAULT_LOCAL_ONLY` with the vault id. |

All tools set MCP annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`.

### Errors

Every error starts with a code and ends with what to do next. Example: `REVISION_CONFLICT: page changed since you read it. Try instead: read, merge, write again with the new sha.`

Codes: `NOT_FOUND`, `REVISION_CONFLICT`, `OVERWRITE_REFUSED`, `KB_REQUIRED`, `KB_UNKNOWN`, `KB_NOT_READABLE`, `PATH_OUTSIDE_KB`, `PATH_REFUSED`, `HEADER_MISSING`, `SKILLS_READ_ONLY`, `BINARY_REFUSED`, `RATE_LIMITED`, `VAULT_LOCAL_ONLY`. `NOT_ALLOWED` is reserved for scopes.

### Path rules

- A path is relative to its KB root. Absolute paths, `..`, hidden segments and symlinks are refused.
- Writes are allowed in `wiki/`, `documents/`, new files in `sources/`, `index.md` and `log.md`. Agents cannot write `skills/` (`SKILLS_READ_ONLY`).
- Only `.md` files can be written (`BINARY_REFUSED`).
- Local writes go to a temp file and then rename.

## Storage

Tool code calls a `Storage` interface, never the file system or git directly.

- `GitHubStorage` (Worker): GitHub contents API. Read returns the blob sha. Write sends the sha, so GitHub refuses a stale write with 409/422. That gives `REVISION_CONFLICT`.
- `FsStorage` (local stdio server): files in the local clone. The sha is the git blob sha of the current content, computed locally, so the same compare-and-swap works. Each write is one `git commit` of the touched file only.

Each commit message ends with a trailer that names the writer: `Client: claude-ai` or `Client: bot/<name>`.

## Search index

- D1 table with FTS5: one row per page (kb, path, title, summary, tags, body).
- The server updates the row after each own write.
- `POST /reindex` takes `{kb, paths[]}` or `{kb, all: true}`, signed with an HMAC-SHA256 header `X-Signature` over the raw body (secret `REINDEX_SECRET`). A GitHub Action in each KB repo calls it on push.
- `all: true` walks the repo tree with the git trees API and re-indexes every `.md` file.
- The local server searches with ripgrep or a JS scan. It does not need D1.

## Auth

1. Interactive clients use OAuth 2.1 through Cloudflare's `@cloudflare/workers-oauth-provider`. The Worker sends the login to a GitHub OAuth App. Only logins in `ALLOWED_GITHUB_LOGINS` pass. Secrets: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `COOKIE_ENCRYPTION_KEY`.
2. Bots use a bearer token. `scripts/token.mjs create <name>` makes a random token, prints it once, and stores only its SHA-256 hash in KV with `{name, scopes: "*", created}`. `revoke <name>` deletes it. `list` lists names.
3. Tokens are compared by hash lookup. An unknown or revoked token gets HTTP 401.
4. The Worker serves `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`.
5. The Worker reaches GitHub with one token in the secret `GITHUB_TOKEN`. It needs contents read and write on the KB repos only.
6. If the GitHub OAuth secrets are missing, the Worker still serves bearer-token clients.

## Skills over MCP (SEP-2640)

- The server implements the Skills extension: it lists the skills in `skills/` of each KB and serves their files.
- Clients without the extension call `guide`, which returns the same text.
- The server instructions say: "Load the KB's guide skill. If your client has no skills support, call `guide`."

## Transport and hosting

- Worker on Cloudflare free plan. Streamable HTTP at `/mcp`. Custom domain from config.
- Local stdio server for Claude Code: `node dist/stdio.js --config <file>`.
- `GET /health` returns `{ok, version, kbs}` without auth.

## Tests

- Unit tests run the tools against `FsStorage` on a temp KB fixture and against `GitHubStorage` with a mocked fetch.
- An end-to-end script calls the deployed Worker with a bot token: guide, search, read, write a test page, edit it, append a log line, and check that a `work` session cannot read `life`.
