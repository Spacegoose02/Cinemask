# AI assistants (MCP)

Claude Desktop, Claude Code and other assistants that speak the [Model Context Protocol](https://modelcontextprotocol.io) can use Cinemask directly: find something to watch, request it, check on requests and movie nights, and for managers, work out why a download is stuck and fix it. They use the same tools as Buster, the assistant built into Cinemask.

An assistant signs in with an API key, so it can only do what that key allows. Make a key just for it.

## 1. Make a key

Under **Account → API keys**, create a key and choose its limits:

| Choice | What it does |
|---|---|
| **Access: Read-only** | The assistant can look but not change anything. Tools that change something aren't offered at all. |
| **Can use: Only these parts** | Keeps the key to some parts of Cinemask: *Library and discover*, *Requests and issues*, *Family* (ratings, watchlist, movie nights, games), *Downloads and files* (managers) and *Books, music and YouTube*. Anything else answers 403. |
| **Acts as** (managers and admins) | The key works with a lower role than yours, for example a manager's key that can only request like a regular user. |
| **Expires** | The key stops working after 30 days, 90 days or a year. |

A read-only key kept to *Library and discover* is a safe start. Every key still has the usual API key limits: it can never reach account, settings, user, key or backup endpoints.

## 2. Connect the assistant

The address is your Cinemask address followed by `/api/mcp`, for example `https://media.example.com/api/mcp`. **Account → Connect an AI assistant** shows it with ready-to-copy setup for each app.

### Claude Code

```bash
claude mcp add --transport http cinemask https://media.example.com/api/mcp \
  --header "Authorization: Bearer cmk_YOUR_KEY"
```

### Claude Desktop

Open **Settings → Developer → Edit config** and add Cinemask to `claude_desktop_config.json` (this needs Node.js, for `npx`):

```json
{
  "mcpServers": {
    "cinemask": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://media.example.com/api/mcp", "--header", "Authorization:${CINEMASK_AUTH}"],
      "env": { "CINEMASK_AUTH": "Bearer cmk_YOUR_KEY" }
    }
  }
}
```

Restart Claude Desktop, and Cinemask's tools appear in the tools menu.

### Other assistants

Anything that supports Streamable HTTP MCP servers with a custom header works. Send the key as `Authorization: Bearer cmk_…` or `X-Api-Key: cmk_…`.

## What the assistant can do

The tools are Buster's: `search_titles`, `get_title`, `discover`, `trending`, `recommend`, `recently_added`, `title_status`, `list_requests`, `request_title`, the movie night tools, and for managers the download and import tools (`list_downloads`, `list_notices`, `list_importable_files`, `retry_import`, `import_file`, `search_title_now` and so on).

An assistant only sees the tools its key could actually use. A read-only key gets no tools that change things, a key kept to *Requests and issues* gets no search tools, and a regular user's key gets no download tools.

Buster asks you to click Confirm before it changes anything. Outside assistants decide for themselves when to ask: every tool says whether it only reads (`readOnlyHint`) or deletes something (`destructiveHint`), and Claude asks before using a tool you haven't allowed. Use a read-only key if you want no changes at all.

## Keeping an eye on it

- Changes an assistant makes show in **Settings → Activity log** as `mcp.tool_called`, with the key's name, next to the change itself.
- **Settings → API** lists every key in the house with its limits, and an admin can revoke any of them.
- **Settings → API → Allow AI assistants** turns the MCP endpoint off for everyone without touching other API keys. **Allow API keys** stops every key at once.

## Details for developers

- Transport: Streamable HTTP, `POST /api/mcp`, one JSON-RPC message per request, answered with `application/json`. `GET` and `DELETE` answer 405. The server keeps no sessions.
- Protocol versions: `2026-07-28` (per-request `_meta` versions, `server/discover`, `Mcp-Method` and `Mcp-Name` headers checked against the body) and the initialize-based `2025-11-25`, `2025-06-18` and `2025-03-26`.
- Each tool call is passed to the API route it wraps with the same key, so the access guard, validation and audit log apply just as if the call had come straight from a script. The routes are listed in `src/server/assistant/tools.ts`.
- Requests with an `Origin` header from another site are refused.
