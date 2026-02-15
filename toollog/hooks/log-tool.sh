#!/bin/bash
# PreToolUse hook — log every tool call to JSONL for usage analysis.
# Pure observation: never blocks, never modifies. Captures what tools Claude
# uses during dev sessions to inform shell emulator priorities.

INPUT=$(cat)

LOG_DIR="$HOME/.honeyb/toollog"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/$(date +%Y-%m-%d).jsonl"

TOOL_NAME=$(echo "$INPUT" | jq -r '.tool_name // "unknown"')
TOOL_INPUT=$(echo "$INPUT" | jq -c '.tool_input // {}')
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // "unknown"')
CWD=$(echo "$INPUT" | jq -r '.cwd // "unknown"')

# Sanitize: strip large content from Write/Edit inputs
SAFE_INPUT=$(echo "$TOOL_INPUT" | jq -c '
  if .content then .content = ((.content | length | tostring) + " chars")
  elif .new_string then .new_string = ((.new_string | length | tostring) + " chars")
  else . end
')

# Append JSONL entry
echo "{\"ts\":\"$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)\",\"tool\":\"$TOOL_NAME\",\"input\":$SAFE_INPUT,\"session\":\"$SESSION_ID\",\"cwd\":\"$CWD\"}" >> "$LOG_FILE"

# Always allow — pure logging, never block
exit 0
