# What Oriel took from five other agents

On 2026-12-26 we read the docs and source of five open agent harnesses and compared them with what Oriel's code
really does. All five are MIT licensed. We copied no code and added no dependency: these are ideas, written our own way.

| Agent | Repository | Commit read |
|---|---|---|
| DeepSeek harness | `deepseek-ai/deepseek-harness` | `a27af8b2` |
| Hermes Agent | `NousResearch/hermes-agent` | `03c5a0cd` |
| OpenClaw | `openclaw/openclaw` | `b689d5fb8` |
| OpenCode | `anomalyco/opencode` | `4d7244e6` |
| Pi coding agent | `earendil-works/pi` | `3604020` |

Oriel often runs on one local model of about 35B with limited context. An idea had to help there, not only with a
large cloud model.

## Built, in the order we ranked them

| # | What was missing | Seen in | Effort | Risk | What Oriel does now |
|---|---|---|---|---|---|
| 1 | Nobody checked a chat's code change except the model that made it | Hermes, OpenClaw | Medium | It can be wrong, and it takes time | [A second look](#a-second-look) |
| 2 | Notes only piled up until the file was full, and facts about you shared the space with work notes | Hermes, OpenClaw | Medium | Losing a note that mattered | A new note can take the place of older ones; facts about you have a list of their own |
| 3 | Searching old chats found any chat with one of the words, and showed one line of it | Hermes, OpenClaw, DeepSeek | Medium | Showing a chat to someone who may not see it | Best match first, and the messages around a result can be opened |
| 4 | The start of a long chat was gone once it was summarised | Pi, DeepSeek | Small | Larger chat files | The start is kept beside the summary, up to 300,000 characters |
| 5 | Oriel could propose a new skill, but not fix one | Hermes, OpenClaw | Small | Approving something you did not read | It offers a change to one passage; you see the lines that differ |
| 6 | You had to hope it would think of proposing a skill | OpenClaw | Small | None found | `/learn` asks for it |

What did not change: you approve every skill, unattended runs cannot save notes, notes keep their privacy level, each
project has its own notes, and risky actions are asked about. It is all saved on your machine, and Annex
sees none of it. As before, a chat goes to the model you chose for it, with the notes and skills its privacy level allows.

## A second look

When a chat has changed code and the model says it is done, a helper starts with a clean slate. It gets your request,
the changes of this turn, which checks ran and what the model claims. It can list, search and read files, and nothing
else. It lists each thing you asked for, reads the changed code where it stands, and searches for the same mistake
nearby. What it finds goes back to the first model once, which is told that the helper can be wrong.

It uses the chat's own model, with the same data and spending rules. A look that fails or gives no clear answer never
holds up the work, and Oriel says that it does not count as a check.

**It is off by default, and we have not measured whether it helps.** In our trials of Qwen4 the usual failure was
fixing the obvious bug, missing the related one beside it, and saying it was done. The second look is made for that, but
it has only been tested with scripted models. On one local model it also adds a wait: the helper reads for up to four
minutes, and the main chat may have to be read in again afterwards. Hermes ships its own version switched off too.
Turn it on in **Settings**, or with `/second-look on`.

## Left out

| Idea | Seen in | Why not |
|---|---|---|
| Learning in the background after each chat | Hermes, OpenClaw | It saves notes and skills nobody asked for, and takes a second run on a machine with one model |
| Goals it keeps working at by itself | Hermes, OpenClaw, DeepSeek | Jobs already review and redo their work, and a loop without you is a larger decision |
| A model that judges whether a command is safe | DeepSeek | Experimental there. Rules and your answer decide that here |
| Searching by meaning (embeddings) | OpenClaw | Needs a second model in memory. Ranking by rare words is quick and needs none |
| Outside memory services | Hermes, OpenClaw | What Oriel remembers is saved only on your machine |
| Plugins that run inside the agent | OpenClaw, OpenCode, Pi | They would run with the agent's own rights. MCP servers and skills cover most uses |
| Errors from a language server after each edit | OpenCode | A server for each language takes a lot of memory. The project's own checks already run |
| Going back to an earlier point as a branch | Pi | Useful, but a larger change to how chats are saved and shown |

Plan mode, undo, a read-only helper for looking things up, forgiving edits, stopping a model that goes round in circles,
and asking for a check after a change were in Oriel already.
