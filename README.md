# claude-plugins

[![quality](https://github.com/honeybee-ai/claude-plugins/actions/workflows/quality.yml/badge.svg)](https://github.com/honeybee-ai/claude-plugins/actions/workflows/quality.yml)
[![license](https://img.shields.io/github/license/honeybee-ai/claude-plugins)](LICENSE)
[![node](https://img.shields.io/badge/node-22-339933)](.nvmrc)

A Claude Code plugin marketplace with two plugins: `acp-coordination`, which connects a session to an ACP (Agent Coordination Protocol) server for events, resource claims and shared state, and `toollog`, which appends every tool call to a local JSONL file.

## Status

Experiments from February 2026, not maintained. `acp-coordination` talks to an incubator server that is not part of this repository, so it does nothing useful on its own; without the four `ACP_*` and `INCUBATOR_URL` variables set it only injects a notice that it is unconfigured. `toollog` is self-contained.

## Plugins

| Plugin | Path | What it does |
|---|---|---|
| `acp-coordination` | [acp/](acp/) | `waggle` MCP tool (publish, claim, release, get_state, set_state, wait), SessionStart and Stop hooks, and the `/acp` skill for status queries |
| `toollog` | [toollog/](toollog/) | PreToolUse hook that writes one JSON line per tool call (tool name, input with large content replaced by a length, session id, cwd) to `~/.honeyb/toollog/YYYY-MM-DD.jsonl`; never blocks. Needs `jq`. |

`toollog` records tool inputs, which can include file paths and shell commands. The log stays on your machine.

## Install

```bash
claude plugin marketplace add honeybee-ai/claude-plugins
claude plugin install toollog@honeybee-claude-plugins
```

`acp-coordination` ships TypeScript source; build the MCP server before installing it from a clone:

```bash
cd acp/server
npm install
npm run build
```

Then point Claude Code at the plugin directory with `claude --plugin-dir ./acp`.

## Configuration (acp-coordination)

| Variable | Meaning |
|---|---|
| `INCUBATOR_URL` | base URL of the ACP server |
| `ACP_NAMESPACE` | coordination namespace (`default` uses the root path) |
| `ACP_AGENT_ID` | this agent's id |
| `ACP_ROLE` | role to request at session start |
| `ACP_WAKE_ON` | optional comma-separated event types the Stop hook checks before exiting |
| `ACP_SESSION_TOKEN` | optional token sent for anti-spoofing |

## Commands

| Command | Does |
|---|---|
| `cd acp/server && npm install` | installs the MCP server dependencies |
| `cd acp/server && npm run build` | compiles to `acp/server/dist` |
| `cd acp/server && npm test` | runs the 20 unit tests (mocked backend) |
| `claude plugin validate .` | validates the marketplace manifest |

This repository does not accept outside contributions; issues are welcome.

By [ellyseum](https://github.com/ellyseum).
