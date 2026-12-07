# llm-wiki-mcp spec

Version 0.4, 2026-12-03. Generic version of the design draft. It names no real person and no real KB.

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
    { "id": "life", "repo": "owner/life-kb", "branch": "main", "reads": ["work"], "about": "Personal life: family, health, money, home." }
  ],
  "vaults": [
    { "id": "vault", "kind": "local", "path": "~/kb/vault" }
  ]
}
```

- `reads` lists the KBs that a session in this KB may also read and search. Access is one way. In the example, `life` reads `work`, and `work` never reads `life`.
- `about` (optional, at most 300 characters) says what the KB holds, in one line. The server puts it in its instructions and in the `search` and `read` tool descriptions. The instructions also say that the KBs are the source of truth about the user, and that a client should search them before it answers a question about the user, before it uses chat memory. Describe areas, not topics, so the line stays valid as the KB grows.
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

A page may start with YAML frontmatter before the title. Project hubs use it (`type: project`, `kind`, `status`, `repo`, `remote`).

## Tools

Every tool takes `kb`. A call without `kb` fails with `KB_REQUIRED` and a hint to call `guide`.

| Tool | Inputs | Behaviour |
|---|---|---|
| `guide` | `kb?` | KB list with `reads`, the skill list, the text of the KB's guide skill if present (any skill named `*-guide`), project list with status, last 10 log entries. The server instructions say: call this first when the client has no skills support. |
| `map` | `kb, dir?` | Pages of a folder with their one-line summaries. Default `wiki`. `dir` may carry a readable KB prefix (`work:wiki/topics`). |
| `search` | `kb, query, dir?, max?, include_readable?` | D1 FTS5 search with English stemming (porter). Stop words are dropped. Every term must match; when that gives fewer than `max` hits, pages with any term top up the list. Ranking groups: exact title, every term in the title, the query as a phrase in the text, some term in the title, the rest. Inside a group, a page changed in the last 14 days moves up 10 places, in the last 60 days 4 places (date: `Last Updated`, or the newest `## [date]` heading of a log). Returns kb, path, title, summary, snippet. A miss or a full page of hits adds a hint to try other words, raise `max` or grep. `include_readable` (default true) adds hits from KBs in `reads`. |
| `grep` | `kb, text, dir?, max?, include_readable?` | Every line that contains `text`, case-insensitive, not a regex. Reads page bodies from the D1 index, newest pages first. Returns `kb:path:line: text`, at most `max` lines (default 50). |
| `read` | `kb, path, section?, offset?, limit?` | Text plus `sha`. `section` returns one heading's section. `path` may be a title (`Page Title`) or a prefixed title or path (`work:Page Title`, `work:wiki/x.md`) when the KB may read that KB. |
| `project` | `kb, name?, cwd?, repo?` | Hub page and subpages of a project. `repo` is a git remote URL or a folder path: it matches the hub's `remote:` field exactly, else the last path segment of `repo:` or `remote:`. More than one hit answers `BAD_INPUT`. `cwd` matches the hub's `repo:` field and works only in the local server; the Worker answers `BAD_INPUT`. Without a name, `cwd` or `repo`, lists projects. |
| `backlinks` | `kb, page` | Pages that link to the page, and pages that name its title without a link. |
| `write_page` | `kb, path, content, sha?, overwrite?, message?` | A new page needs no sha. Replacing needs `sha` and `overwrite: true`. Stamps `Last Updated`. Reply: commit, backlinks, unlinked mentions. |
| `edit_page` | `kb, path, sha, op, ...` | Ops: `replace` (`old_string`/`new_string`, also `old_text`/`new_text`), `append`, `replace_section`, `insert_after_section`, `set_metadata`. Reply shows 5 lines around the change. |
| `append_log` | `kb, type, title, bullets, pages?` | Appends `## [YYYY-MM-DD] type | title` and bullets to `log.md`. `type` is one lowercase word. Creates `log.md` if it is missing. Retries conflicts itself, 3 tries. |
| `index_entry` | `kb, page, summary, tags?, section` | Adds or replaces the page's line in `index.md`. Same retry. A missing `index.md` or heading gives `NOT_FOUND`. |
| `vault_find` | `vault?, query` | Local server only in v1: lists vault files whose path matches. The Worker returns `VAULT_LOCAL_ONLY` with the vault id. |

All tools set MCP annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`.

### Errors

Every error starts with a code and ends with what to do next. Example: `REVISION_CONFLICT: page changed since you read it. Try instead: read, merge, write again with the new sha.`

Codes: `NOT_FOUND`, `REVISION_CONFLICT`, `OVERWRITE_REFUSED`, `KB_REQUIRED`, `KB_UNKNOWN`, `KB_NOT_READABLE`, `PATH_OUTSIDE_KB`, `PATH_REFUSED`, `HEADER_MISSING`, `SKILLS_READ_ONLY`, `BINARY_REFUSED`, `RATE_LIMITED`, `VAULT_LOCAL_ONLY`, `BAD_INPUT` (a missing or malformed argument). `NOT_ALLOWED` is reserved for scopes.

### Path rules

- A path is relative to its KB root. Absolute paths, `..`, hidden segments and symlinks are refused.
- Writes are allowed in `wiki/`, `documents/`, new files in `sources/`, `index.md` and `log.md`. Agents cannot write `skills/` (`SKILLS_READ_ONLY`).
- Only `.md` files can be written (`BINARY_REFUSED`).
- Local writes go to a temp file and then rename.

## Storage

Tool code calls a `Storage` interface, never the file system or git directly.

- `GitHubStorage` (Worker): GitHub contents API. Read returns the blob sha. Write sends the sha, so GitHub refuses a stale write with 409/422. That gives `REVISION_CONFLICT`.
- `FsStorage` (local stdio server): files in the local clone. The sha is the git blob sha of the current content, computed locally, so the same compare-and-swap works. Each write is one `git commit` of the touched file only.

Each commit message ends with a trailer that names the writer: `Client: oauth/<github-login>`, `Client: bot/<name>`, or `Client: local` (set by `LLM_WIKI_CLIENT`).

## Search index

- D1 table with FTS5: one row per markdown page outside `skills/` (kb, path, title, summary, tags, frontmatter, body, page date). Migration 0002 switches FTS5 to the porter tokenizer and adds `page_date`; run a full reindex after it. The same rows serve `map`, `project` lists and `backlinks`, so those tools need no GitHub read per page.
- The server updates the row after each own write.
- `POST /reindex` takes `{kb, paths[]}` or `{kb, all: true}`, signed with an HMAC-SHA256 header `X-Signature` over the raw body (secret `REINDEX_SECRET`), hex, with or without a `sha256=` prefix. A GitHub Action in each KB repo calls it on push. A path that no longer exists leaves the index. More than 40 paths switch to `all`, because a free-plan request may make 50 subrequests.
- `all: true` downloads the branch as one tarball (one subrequest), re-indexes every `.md` file, and deletes rows of files that are gone.
- The local server searches with ripgrep or a JS scan. It does not need D1.

## Auth

1. Interactive clients use OAuth 2.1 through Cloudflare's `@cloudflare/workers-oauth-provider`. The Worker shows a consent page, then sends the login to a GitHub OAuth App (callback `/callback`, PKCE). Only logins in `ALLOWED_GITHUB_LOGINS` pass. Secrets: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `COOKIE_ENCRYPTION_KEY`. The provider binds consent and upstream state with its own cookies; `COOKIE_ENCRYPTION_KEY` signs the remembered-consent cookie.
2. Bots use a bearer token with the prefix `kbt_`. `scripts/token.mjs create <name>` makes a random token, prints it once, and stores only its SHA-256 hash in KV with `{name, scopes: "*", created}`. The KV namespace is the one OAuth uses (`OAUTH_KV`), under keys `bot:<sha256>`. `revoke <name>` deletes it. `list` lists names.
3. Tokens are compared by hash lookup. An unknown or revoked token gets HTTP 401.
4. The Worker serves `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`.
5. The Worker reaches GitHub with one token in the secret `GITHUB_TOKEN`. It needs contents read and write on the KB repos only.
6. If the GitHub OAuth secrets are missing, the Worker still serves bearer-token clients.

## Skills over MCP (SEP-2640)

- The server implements the Skills extension: it lists the skills in `skills/` of each KB and serves their files. URI: `skill://<kb>/<name>/<file>`. The listing covers every configured KB, in one page. Nested skills are supporting files of the outer skill.
- Clients without the extension call `guide`, which returns the same text.
- The server instructions say: "Load the KB's guide skill. If your client has no skills support, call `guide`."

## Transport and hosting

- Worker on Cloudflare free plan. Stateless streamable HTTP at `/mcp` (MCP SDK web-standard transport, one server per request, JSON responses, no Durable Objects). Custom domain from config. `TZ_OFFSET_MINUTES` sets the offset of page and log dates (default UTC).
- Local stdio server for Claude Code: `node dist/stdio.js --config <file>`.
- `GET /health` returns `{ok, version, kbs}` without auth.

## Tests

- Unit tests run the tools against `FsStorage` on a temp KB fixture and against `GitHubStorage` with a mocked fetch.
- An end-to-end script calls the deployed Worker with a bot token: guide, search, read, write a test page, edit it, append a log line, and check that a `work` session cannot read `life`.

## Changes from 0.3

- `guide` names any `*-guide` skill; the example no longer names a real KB.
- New error code `BAD_INPUT`.
- Commit trailer for OAuth sessions is `Client: oauth/<github-login>`; local writes use `Client: local`.
- Bot tokens share the `OAUTH_KV` namespace (`bot:<sha256>`) and start with `kbt_`.
- `COOKIE_ENCRYPTION_KEY` signs remembered consent; the provider handles the other cookies.
- The D1 index also serves `map`, `project` and `backlinks`.
- `all: true` reindex uses the tarball API, and more than 40 paths switch to `all` (free-plan subrequest limit).
- `read` accepts plain titles; `map` accepts a KB prefix in `dir`.
- `append_log` creates a missing `log.md`; `index_entry` needs an existing `index.md`.
- Skill URIs are `skill://<kb>/<name>/<file>`.
- New variable `TZ_OFFSET_MINUTES`.
