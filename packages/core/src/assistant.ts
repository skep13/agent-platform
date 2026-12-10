import type { ChatService } from "./chat-service.js";
import { dropDir } from "./dropbox.js";
import { Scheduler } from "./schedules.js";
import { Telegram } from "./telegram.js";

/** The parts that work while nobody is at the screen: scheduled jobs and Telegram. */
export function createAssistant(chats: ChatService, home: string, folder: () => string = dropDir) {
  const telegramChats = new Map<number, string>();

  /** A read-only chat on the shared folder, marked so it cannot save memory. */
  const unattended = async (title: string) => (await chats.create({ repo: folder(), anyFolder: true, mode: "plan", title, unattended: true })).id;

  const telegram: Telegram = new Telegram(home, async (from, text) => {
    if (text === "/new" || text === "/start") {
      telegramChats.delete(from);
      return "New chat. Ask me something.";
    }
    let id = telegramChats.get(from);
    if (!id) telegramChats.set(from, (id = await unattended("Telegram")));
    return chats.ask(id, text);
  });

  const scheduler = new Scheduler(home, async (s) => {
    const chat = await unattended(`⏰ ${s.name}`);
    const answer = await chats.ask(chat, s.prompt);
    if (s.telegram) await telegram.broadcast(`${s.name}\n\n${answer}`);
    return { chat };
  });

  return { telegram, scheduler };
}

export type Assistant = ReturnType<typeof createAssistant>;
