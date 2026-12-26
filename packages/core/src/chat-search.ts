import { HARNESS_MARK } from "./agent.js";
import { SUMMARY_PREFIX } from "./context.js";
import { dataView, type DataView } from "./data-policy.js";
import type { AgentMessage } from "./llm.js";
import { isTooOld, SessionStore, type SavedSession } from "./sessions.js";

/**
 * Finds what was said in earlier chats. Passages are ranked by how rare the matching words are (BM25), so
 * one distinctive word beats several common ones. The index lives in memory only and follows the saved
 * files: nothing about a chat is kept anywhere else, and a deleted chat is gone from it at once.
 */

export type ChatFilter = (s: SavedSession) => boolean;

export interface ChatSearch {
  home: string;
  view?: DataView;
  /** Which chats whoever asks may see. */
  shown?: ChatFilter;
  /** The chat that asks. Only its older part, which it no longer has in front of it, is searched. */
  current?: string;
  project?: string;
  days?: number;
}

interface Passage {
  /** The message's place in the chat, counted from its beginning. */
  at: number;
  who: "owner" | "you";
  text: string;
  words: Map<string, number>;
  length: number;
}

interface Indexed {
  stamp: string;
  /** The chat without its conversation: what the filters look at. */
  about: SavedSession;
  title: Set<string>;
  passages: Passage[];
  /** Messages of the chat that are no longer in front of the model. */
  earlier: number;
}

const PASSAGE_CHARS = 1_200;
const EXCERPT_CHARS = 360;
const RESULTS = 6;
const RESULTS_FROM_ONE_CHAT = 2;
const OPEN_AROUND = 3;
const OPEN_MESSAGE_CHARS = 1_200;
const RECENT = 10;
const JOB_RUNS_COUNT = 0.6;
const TITLE_COUNTS = 0.5;
const K1 = 1.2;
const B = 0.6;
const COMMON = new Set("about and are but can did does for from had has have how into its not our out she that the their them then there they this was were what when where which who why will with you your".split(" "));
const TOOL_RESULT_AS_TEXT = /^Result of [\w.-]+ \((?:ok|error)\):\n/;
/** Scripts written without spaces, where a "word" is a whole phrase. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

const plain = (text: string): string => text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();

/** Endings go, so "deploying the servers" finds "deploy server". Only for plain words, never names with digits. */
function stem(word: string): string {
  if (word.length < 5 || !/^[a-z]+$/.test(word)) return word;
  const cut = word.replace(/(?:ies|y)$/, "i").replace(/(?:ing|ed|es|s|e)$/, "");
  return cut.length >= 3 ? cut.replace(/([^aeiouls])\1$/, "$1") : word;
}

/** The words of a text. A compound such as `deploy-lab3.sh` counts whole and in its parts. */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const [found] of plain(text).matchAll(/[\p{L}\p{N}]+(?:[_.\-/@:][\p{L}\p{N}]+)*/gu)) {
    const parts = found.split(/[_.\-/@:]/);
    if (parts.length > 1) out.push(found);
    for (const part of parts) if (part.length > 1) out.push(stem(part));
  }
  return out;
}

function passagesOf(messages: AgentMessage[], hideSummary: boolean): Passage[] {
  const out: Passage[] = [];
  messages.forEach((m, at) => {
    if (!isSaid(m, hideSummary)) return;
    for (let from = 0; from < m.content.length; from += PASSAGE_CHARS) {
      const text = m.content.slice(from, from + PASSAGE_CHARS);
      const words = new Map<string, number>();
      const all = wordsOf(text);
      for (const word of all) words.set(word, (words.get(word) ?? 0) + 1);
      out.push({ at, who: m.role === "user" ? "owner" : "you", text, words, length: all.length });
    }
  });
  return out;
}

/** Something the owner or the agent said, as opposed to tool output and what the harness adds. */
function isSaid(m: AgentMessage, hideSummary: boolean): m is AgentMessage & { content: string } {
  if ((m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string" || !m.content.trim()) return false;
  return !m.content.startsWith(HARNESS_MARK) && !TOOL_RESULT_AS_TEXT.test(m.content) && !(hideSummary && m.content.startsWith(SUMMARY_PREFIX));
}

const wholeOf = (s: SavedSession): AgentMessage[] => [...(s.earlier ?? []), ...s.history];

const indexes = new Map<string, Map<string, Indexed>>();

/** Brings the index in line with the saved files, reading only those that changed. */
function indexed(home: string): Map<string, Indexed> {
  const store = new SessionStore(home);
  const known = indexes.get(home) ?? new Map<string, Indexed>();
  indexes.set(home, known);
  const stamps = store.stamps();
  for (const id of known.keys()) if (!stamps.has(id)) known.delete(id);
  for (const [id, stamp] of stamps) {
    if (known.get(id)?.stamp === stamp) continue;
    const saved = store.load(id);
    if (!saved) known.delete(id);
    else {
      const { history: _history, earlier, ...rest } = saved;
      known.set(id, { stamp, about: { ...rest, history: [] }, title: new Set(wordsOf(saved.title)), passages: passagesOf(wholeOf(saved), earlier !== undefined), earlier: earlier?.length ?? 0 });
    }
  }
  return known;
}

/** Whether whoever asks may see this chat at all. Every way into earlier chats goes through here. */
function maySee({ view = dataView("allow"), shown = () => true, project, days }: ChatSearch, s: SavedSession): boolean {
  if (isTooOld(s) || !view.sees(s.data, s.providers) || !shown(s)) return false;
  if (s.project !== undefined && s.project !== project) return false;
  return days === undefined || Date.parse(s.updated) >= Date.now() - days * 86_400_000;
}

interface Place {
  chat: Indexed;
  passage: Passage;
}

function placesFor(search: ChatSearch): Place[] {
  const out: Place[] = [];
  for (const chat of indexed(search.home).values()) {
    const isCurrent = chat.about.id === search.current;
    if (!maySee(search, chat.about)) continue;
    for (const passage of chat.passages) if (!isCurrent || passage.at < chat.earlier) out.push({ chat, passage });
  }
  return out;
}

function ranked(places: Place[], terms: string[]): Place[] {
  const holding = new Map(terms.map((t) => [t, places.filter((p) => p.passage.words.has(t)).length]));
  const average = places.reduce((sum, p) => sum + p.passage.length, 0) / (places.length || 1) || 1;
  const rarity = (t: string) => Math.log(1 + (places.length - holding.get(t)! + 0.5) / (holding.get(t)! + 0.5));
  return places
    .map((place) => {
      let score = 0;
      for (const t of terms) {
        const count = place.passage.words.get(t) ?? 0;
        if (count) score += (rarity(t) * count * (K1 + 1)) / (count + K1 * (1 - B + (B * place.passage.length) / average));
      }
      if (score) for (const t of terms) if (place.chat.title.has(t)) score += TITLE_COUNTS * rarity(t);
      return { place, score: place.chat.about.unattended ? score * JOB_RUNS_COUNT : score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.place.chat.about.updated.localeCompare(a.place.chat.about.updated))
    .map((x) => x.place);
}

/** The part of a passage with the most of the words in it. */
function excerpt(text: string, matches: (word: string) => boolean): string {
  const spots = [...text.matchAll(/[\p{L}\p{N}\p{M}_.\-/@:]+/gu)].filter((m) => matches(m[0])).map((m) => m.index);
  let from = spots[0] ?? 0;
  let most = 0;
  for (const spot of spots) {
    const inside = spots.filter((s) => s >= spot && s < spot + EXCERPT_CHARS - 80).length;
    if (inside > most) [from, most] = [spot, inside];
  }
  const start = Math.max(0, Math.min(from - 80, text.length - EXCERPT_CHARS));
  const part = text.slice(start, start + EXCERPT_CHARS).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${part}${start + EXCERPT_CHARS < text.length ? "…" : ""}`;
}

const day = (s: SavedSession): string => s.updated.slice(0, 10);

/** The best matching passages: what was asked and what was answered, each with a reference to open. */
export function searchChats(search: ChatSearch, query: string): string {
  const all = [...new Set(wordsOf(query))].slice(0, 16);
  const telling = all.filter((w) => !COMMON.has(w));
  const terms = telling.length ? telling : all;
  const places = placesFor(search);
  let found = NO_SPACES.test(query) ? [] : ranked(places, terms);
  let matches = (word: string) => wordsOf(word).some((w) => terms.includes(w));
  if (!found.length) {
    // Part of a word, or a script without spaces: look for the text itself.
    const pieces = plain(query).split(/\s+/).filter((w) => w.length > 2 || NO_SPACES.test(w));
    const hits = (text: string) => pieces.filter((w) => plain(text).includes(w)).length;
    found = places
      .map((place) => ({ place, score: hits(place.passage.text) }))
      .filter((x) => x.score)
      .sort((a, b) => b.score - a.score || b.place.chat.about.updated.localeCompare(a.place.chat.about.updated))
      .map((x) => x.place);
    matches = (word) => hits(word) > 0;
  }
  const perChat = new Map<string, number>();
  const chosen: Place[] = [];
  for (const place of found) {
    const { id } = place.chat.about;
    const taken = perChat.get(id) ?? 0;
    if (taken >= RESULTS_FROM_ONE_CHAT || chosen.some((c) => c.chat === place.chat && c.passage.at === place.passage.at)) continue;
    perChat.set(id, taken + 1);
    chosen.push(place);
    if (chosen.length === RESULTS) break;
  }
  return chosen.map(({ chat, passage }) => `${chat.about.id}#${passage.at} [${day(chat.about)} "${chat.about.title}"] ${passage.who}: ${excerpt(passage.text, matches)}`).join("\n\n");
}

/** The messages around a place a search found. Empty when there is no such place, or it may not be seen. */
export function openChat(search: ChatSearch, reference: string): string {
  const [, id = "", at = ""] = /^([a-z0-9]+)#(\d+)$/.exec(reference.trim()) ?? [];
  const chat = indexed(search.home).get(id);
  if (!chat || !maySee({ ...search, days: undefined }, chat.about)) return "";
  const saved = new SessionStore(search.home).load(id);
  if (!saved) return "";
  const said = wholeOf(saved)
    .map((m, i) => ({ m, i }))
    .filter(({ m, i }) => isSaid(m, saved.earlier !== undefined) && (id !== search.current || i < chat.earlier));
  const middle = said.findIndex(({ i }) => i === Number(at));
  if (middle === -1) return "";
  const lines = said.slice(Math.max(0, middle - OPEN_AROUND), middle + OPEN_AROUND + 1).map(({ m, i }) => {
    const text = String(m.content).trim();
    return `#${i} ${m.role === "user" ? "owner" : "you"}: ${text.length > OPEN_MESSAGE_CHARS ? `${text.slice(0, OPEN_MESSAGE_CHARS)}… [${text.length - OPEN_MESSAGE_CHARS} more characters]` : text}`;
  });
  return `"${saved.title}", ${day(saved)}\n\n${lines.join("\n\n")}`;
}

/** The latest chats, for "what did we do yesterday". */
export function recentChats(search: ChatSearch): string {
  return [...indexed(search.home).values()]
    .filter((c) => c.about.id !== search.current && c.passages.length && maySee(search, c.about))
    .sort((a, b) => b.about.updated.localeCompare(a.about.updated))
    .slice(0, RECENT)
    .map((c) => `${c.about.id}#${c.passages.at(-1)!.at} [${day(c.about)}] ${c.about.title}`)
    .join("\n");
}
