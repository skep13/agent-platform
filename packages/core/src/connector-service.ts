import type { ChatService } from "./chat-service.js";
import type { ConnectorMessage } from "./connectors.js";
import type { TaskEvent, TaskStore } from "./tasks.js";

const MAX_MESSAGE_TEXT = 16_000;
const MAX_TRACKED_JOBS = 1000;

type Send = (connector: string, channel: string, text: string) => Promise<void>;

export class ConnectorService {
  private readonly conversations = new Map<string, string>();
  private readonly jobs = new Map<string, ConnectorMessage>();
  private stopped = false;

  constructor(private readonly tasks: TaskStore, private readonly chats: ChatService | undefined, private readonly folder: string, private readonly send: Send) {
    tasks.on("event", this.onEvent);
  }

  readonly receive = async (message: ConnectorMessage): Promise<string> => {
    if (this.stopped) return "Connector stopped.";
    const text = message.text.trim();
    if (!text || text.length > MAX_MESSAGE_TEXT) return "Send between 1 and 16000 characters.";
    const job = /^(?:\/job|job:)(?:\s+(.*))?$/s.exec(text);
    if (job && !job[1]?.trim()) return "Use job: followed by the job description.";
    if (job) {
      if (this.jobs.size >= MAX_TRACKED_JOBS) return "Too many connector jobs are waiting. Finish existing jobs first.";
      const task = this.tasks.create(job[1]!.trim(), { tier: "ask" });
      this.jobs.set(task.id, message);
      return `Job ${task.id} started. Results will appear here.`;
    }
    const key = JSON.stringify([message.connector, message.channel, message.user]);
    if (text === "/new") {
      this.conversations.delete(key);
      return "New chat. Ask me something.";
    }
    if (!this.chats) return "Chat needs tasks.workspace configured. Use /job to start a job.";
    let id = this.conversations.get(key);
    if (!id) {
      id = (await this.chats.create({ repo: this.folder, anyFolder: true, mode: "plan", title: message.connector, unattended: true, writes: false })).id;
      this.conversations.set(key, id);
    }
    return this.chats.ask(id, text);
  };

  private readonly onEvent = (id: string, event: TaskEvent): void => {
    const source = this.jobs.get(id);
    if (!source) return;
    const ended = ["failed", "stopped"].includes(event.type) && this.tasks.get(id)?.status !== "awaiting_approval";
    if (["approved", "rejected"].includes(event.type) || ended) this.jobs.delete(id);
    if (!["done", "failed", "stopped"].includes(event.type)) return;
    const result = event.type === "done" ? event.result : event.type === "failed" ? "Job failed. See the task timeline for details." : "Job stopped.";
    void this.send(source.connector, source.channel, `Job ${id}\n\n${result}`).catch(() => {
      console.error("Connector task result delivery failed; see connector status and task timeline.");
    });
  };

  stop(): void {
    this.stopped = true;
    this.tasks.off("event", this.onEvent);
    this.jobs.clear();
    this.conversations.clear();
  }
}
