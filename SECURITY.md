# Security

Pitwall runs agent CLIs in real terminals on your machine, so security reports matter a lot.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through
[GitHub security advisories](https://github.com/Kadimoff/pitwall/security/advisories/new).
You'll get an answer within a few days. Once a fix is out, you're credited in the advisory unless
you'd rather not be.

## What Pitwall does to stay safe

- The server listens on `127.0.0.1` only.
- `/api/*` and the terminal WebSocket accept requests from the board's own page only (same
  origin), so another site open in your browser cannot drive your terminals.
- Every MCP call needs a bearer token. Tokens are kept in `~/.config/pitwall/agents.yaml` with
  mode `600` and decide each agent's name and roles.
- The file tree and the notes panel refuse files that look like secrets (`.env`, keys, tokens).
- YOLO mode, where agents run without asking for permission, is off by default and asks before it
  turns on.

## Things to keep in mind

- Anything an agent can do in a terminal, it can do on your machine. Run agents in YOLO mode only
  in projects you trust.
- There is no login: anyone who can open `127.0.0.1:7777` on your machine (another local user, a
  port forward) can use the board. Don't expose the port.
