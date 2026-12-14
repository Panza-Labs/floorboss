---
description: How the chat that runs floorboss is limited. Asks the question from setup again; a stronger choice applies at once, a weaker one counts only in a new chat.
allowed-tools: ["Bash(node \"${CLAUDE_PLUGIN_ROOT}/skills/flow/scripts/cli.mjs\":*)", "Bash(node ${CLAUDE_PLUGIN_ROOT}/skills/flow/scripts/cli.mjs:*)", "Bash(node \"${CLAUDE_PLUGIN_ROOT}/skills/connectors/scripts/cli.mjs\":*)", "Bash(node ${CLAUDE_PLUGIN_ROOT}/skills/connectors/scripts/cli.mjs:*)", "AskUserQuestion"]
---

1. Run `node "${CLAUDE_PLUGIN_ROOT}/skills/flow/scripts/cli.mjs" limits`.
2. If it returns `tell_user` or `limits_notice` (Codex, or a session nobody answers in), say it in one line and stop.
3. Otherwise call AskUserQuestion with its `ask_user_question` exactly as given: the same question, header and
   options, word for word, in the same order, and nothing else in the call. floorboss's guard records the user's pick
   itself. Never save the pick with `flow answer`, never write it to a file, and never ask it in other words.
4. Run `node "${CLAUDE_PLUGIN_ROOT}/skills/flow/scripts/cli.mjs" limits --status` and say its `limits_notice` in one line.
   It says which answer holds for this chat now. "Only floorboss's tasks" holds in every chat. "Other tasks too" holds
   only in the chat that chose it, and only if that chat hasn't yet read a list, a CRM, a mailbox or the web: if the
   user chose it here after such a step, the notice says to use a new chat. Each new chat (or one after `/clear`) is
   asked again unless "Only floorboss's tasks" was chosen.

**When this command ends** (finished, stopped by the user, or stopped on an error), run
`node "${CLAUDE_PLUGIN_ROOT}/skills/connectors/scripts/cli.mjs" run-end`. It ends floorboss's run lock, which holds the connectors floorboss was given to reads while a run
is under way (it never limits another session. A call naming no session stays held until the run ends or floorboss is idle for 30 minutes). With the
whole-chat answer, a session that read the run's lists and pages stays held to reads, and to writing only floorboss's data folder, until it ends:
if the user wants those limits off, tell them `/clear` or a new session lifts them. With "Other tasks too", this chat's shell
and agents are free, except `launchctl`. So is the web. Connected tools and the browser stay held until the chat ends
either way. `limits --status` says so. Never edit or delete floorboss's files to get past a limit.
