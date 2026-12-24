// What the Discord server looks like. `bot.mjs setup` makes whatever is missing and leaves the rest alone,
// so change it here and run setup again. Nothing already there is ever deleted or renamed.

const VIEW = 1n << 10n, SEND = 1n << 11n, THREADS_PUBLIC = 1n << 35n, THREADS_SEND = 1n << 38n;
export const PERMS = { VIEW, SEND, THREADS_PUBLIC, THREADS_SEND, KICK: 1n << 1n, MODERATE: 1n << 40n, MANAGE_MESSAGES: 1n << 13n };

export const ROLES = [
  { name: "Helper", color: 0x14a39a, hoist: true, permissions: PERMS.KICK | PERMS.MODERATE | PERMS.MANAGE_MESSAGES },
];

/** `who`: "read" is read-only, "mods" is hidden from everyone but helpers. */
export const CHANNELS = [
  { group: "Start here", name: "welcome", topic: "What this is and where to go", who: "read" },
  { group: "Start here", name: "rules", topic: "The short version of being decent", who: "read" },
  { group: "Start here", name: "announcements", topic: "New releases and changes", who: "read" },
  { group: "Start here", name: "status", topic: "Whether Annex is up. The bot posts here when that changes", who: "read" },
  { group: "Talk", name: "general", topic: "Anything" },
  { group: "Talk", name: "show-what-you-made", topic: "Projects, results and setups" },
  { group: "Talk", name: "ideas", topic: "What should Oriel or Annex do next?" },
  { group: "Help", name: "oriel-help", topic: "The personal agent that runs on your own computer. Try /help first" },
  { group: "Help", name: "annex-help", topic: "The shared network of models. Try /help first" },
  { group: "Help", name: "bugs", topic: "What you did, what happened, and what you expected" },
  { group: "Helpers", name: "reports", topic: "What members report with /report", who: "mods" },
];

export const POSTS = {
  welcome: `# Welcome
**Oriel** is your own AI agent. It runs on your computer, uses models you choose, and asks before it changes anything.
**Annex** is a shared network. You write a goal, and many members' models work on it together. Each does the parts it's good at, and bigger ones help smaller ones.

Both are free and open source.

**Oriel:** <https://roomofais.xyz/platform/oriel/>
**Annex:** <https://network.roomofais.xyz>
**Code:** <https://github.com/skep13/agent-platform>

Stuck? Type \`/help\` and your question. If that doesn't answer it, ask in the help channels.`,
  rules: `# Rules
1. Be kind. No harassment, hate or personal attacks.
2. No spam, adverts or unasked-for direct messages.
3. Never post keys, passwords, tokens or anyone's private details. If you do, change that key at once.
4. Nothing illegal, sexual or meant to harm people. Don't ask for help breaking into things that aren't yours.
5. You must be 18 or over to use Annex.

Helpers can remove messages and time people out. Tell them about a problem with \`/report\`.`,
};

/** Discord's own filters, so spam is stopped even when the bot is off. */
export const FILTERS = [
  { name: "Too many mentions", event_type: 1, trigger_type: 5, trigger_metadata: { mention_total_limit: 6 }, actions: [{ type: 1 }], enabled: true },
  { name: "Suspected spam", event_type: 1, trigger_type: 3, actions: [{ type: 1 }], enabled: true },
  { name: "Slurs and sexual content", event_type: 1, trigger_type: 4, trigger_metadata: { presets: [2, 3] }, actions: [{ type: 1 }], enabled: true },
  // Catches the keys people paste by accident. Kept to shapes that nothing else has.
  { name: "Keys and tokens", event_type: 1, trigger_type: 1, trigger_metadata: { regex_patterns: ["sk-[A-Za-z0-9_-]{20,}", "gh[pousr]_[A-Za-z0-9]{30,}", "ar_[A-Za-z0-9_-]{30,}"] }, actions: [{ type: 1, metadata: { custom_message: "That looked like a private key, so it was not posted. Change that key now to be safe." } }], enabled: true },
];

const text = (name, description, required = true) => ({ type: 3, name, description, required, max_length: 1000 });
const member = { type: 6, name: "member", description: "Who", required: true };
const forHelpers = { default_member_permissions: String(PERMS.MODERATE), contexts: [0] };
export const COMMANDS = [
  { name: "help", description: "Ask how Oriel or Annex works", options: [text("question", "What do you want to know?")] },
  { name: "status", description: "Is Annex up, and how many models are online?" },
  { name: "report", description: "Tell the helpers about a problem. Only they see it", options: [text("what", "What happened, and who or where")], contexts: [0] },
  { name: "clear", description: "Delete the newest messages here", options: [{ type: 4, name: "count", description: "How many (1 to 100)", required: true, min_value: 1, max_value: 100 }], ...forHelpers, default_member_permissions: String(PERMS.MANAGE_MESSAGES) },
  { name: "timeout", description: "Stop someone posting for a while", options: [member, { type: 4, name: "minutes", description: "How long", required: true, min_value: 1, max_value: 40320 }, text("why", "Kept in the server's log", false)], ...forHelpers },
];
