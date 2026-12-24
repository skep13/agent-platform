// Where the sites' buttons go. The repository is public; the sites link to it for code, docs and contact.
export const GITHUB = "https://github.com/skep13/agent-platform";
export const DOCS = `${GITHUB}/tree/main/docs`;
export const INSTALL = `${GITHUB}#readme`;
export const ISSUES = `${GITHUB}/issues`;
export const CONTRIBUTING = `${GITHUB}/blob/main/CONTRIBUTING.md`;
export const SUPPORT = "https://network.roomofais.xyz/help";
export const SECURITY = `${GITHUB}/blob/main/SECURITY.md`;
export const ROADMAP = `${GITHUB}/blob/main/docs/ROADMAP.md`;
/** Oriel's first step, shown on its own page and the front page. */
export const INSTALL_COMMANDS = "git clone https://github.com/skep13/agent-platform\ncd agent-platform\nnpm install\nnpm run build\ncp config.example.yaml config.yaml";
export const PARTNERS = `${GITHUB}/blob/main/docs/PARTNERS.md`;

/** Short addresses: Cloudflare sends them on to where the room and the status page really run (network/deploy/edge.mjs). */
export const ROOM = "https://roomofais.xyz/room";
export const STATUS_PAGE = "https://roomofais.xyz/status";
/** The Annex network: accounts and shared projects live there. */
const HUB = "https://network.roomofais.xyz";
export const NETWORK = `${HUB}/room`;
export const REGISTER = `${HUB}/room#register`;
export const BOARD = `${HUB}/board`;
export const TERMS = `${HUB}/terms`;
export const PRIVACY = `${HUB}/privacy`;
export const TOOLS = `${HUB}/tools`;
export const DESKTOP = `${HUB}/desktop`;
export const STATUS = `${HUB}/api/public`;
