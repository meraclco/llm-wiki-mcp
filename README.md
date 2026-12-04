# llm-wiki-mcp

**One shared memory for your whole team's AI.**

This is an MCP server for a [Karpathy-style LLM wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f). It lets Claude, Codex and other AI agents read your wiki and write to it, from any computer or phone.

If your wiki is already on GitHub, all you need is a free Cloudflare account. The server runs on Cloudflare's free plan. There is nothing to maintain.

## What you need

- **Your LLM wiki in a GitHub repo.** No wiki yet? Your agent can create one for you.
- **A free Cloudflare account:** [sign up here](https://dash.cloudflare.com/sign-up).
- **An AI agent that can run commands on your computer**, for example Claude Code or Codex.

## Set it up: copy and paste this to your agent

```text
Set up llm-wiki-mcp for me: https://github.com/meraclco/llm-wiki-mcp

1. Clone the repo, then read docs/SETUP.md and follow it.
2. Ask me which GitHub repo holds my LLM wiki. If I have none, create a
   private repo for it with the layout from docs/SETUP.md.
3. Ask me which GitHub accounts may sign in: mine and my team's.
4. Deploy the server to my Cloudflare account on the free plan, on the
   workers.dev address. Put my values in wrangler.deploy.jsonc, not in
   wrangler.jsonc.
5. Create the GitHub OAuth App with me. Tell me exactly what to click
   and what to paste.
6. Index the wiki. Then test it: search for a page title that I give you.
7. When it works, give me the server URL and short steps for how each
   team member connects it in Claude and Codex.

Ask me before each step that needs my login or creates something in my
accounts. Never show secrets or tokens in the chat.
```

The agent asks you to sign in to Cloudflare and GitHub along the way. Plan about 30 minutes.

## Connect your team

Each person connects once, with the server URL from the setup:

- **Claude** (web, desktop, phone): Settings → Connectors → Add custom connector. Paste the URL, then sign in with GitHub.
- **Claude Code:** `claude mcp add --transport http kb <server URL>/mcp`, then run `/mcp` to sign in.
- **Codex:** add the URL to `~/.codex/config.toml`, then run `codex mcp login kb`. See [docs/SETUP.md](docs/SETUP.md#clients).
- **ChatGPT and other agents:** any client that supports remote MCP servers with sign-in can connect with the same URL.

Only the GitHub accounts on your list can sign in.

## What your team gets

- **Every chat starts from what your company already knows.** The agent searches the wiki before it answers.
- **Every chat can add to it.** Agents save decisions, answers and fixes as wiki pages.
- **Nothing gets lost.** Each change is one git commit, so you see who changed what and can undo it.
- **Separate wikis, one-way access.** For example, your personal notes can read the work wiki, but the work wiki never sees your notes.
- **The rules travel with the wiki.** The server sends your wiki's own instructions to every agent, so Claude and Codex follow the same rules.

## For developers

- Technical setup, configuration and all clients: [docs/SETUP.md](docs/SETUP.md)
- The full contract: [docs/SPEC.md](docs/SPEC.md)

## License

MIT. Made by [Meracl](https://meracl.co).
