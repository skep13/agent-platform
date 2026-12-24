import { useEffect, useState } from "react";
import type { Task, TaskEvent } from "./api";

type PageEvent = Extract<TaskEvent, { type: "browser"; phase: "page" }>;
type ClosedEvent = Extract<TaskEvent, { type: "browser"; phase: "closed" }>;

const PICTURE_EVERY_MS = 3_000;
const WORK_ENDED: TaskEvent["type"][] = ["diff", "done", "failed", "stopped"];

export function openPage(task: Task): PageEvent | null {
  if (task.status !== "running") return null;
  const last = task.events.findLast((e): e is PageEvent | ClosedEvent => e.type === "browser");
  if (last?.phase !== "page") return null;
  const isOver = task.events.slice(task.events.lastIndexOf(last)).some((e) => WORK_ENDED.includes(e.type));
  return isOver ? null : last;
}

export const pictureUrl = (task: string, turn: number) => `/api/tasks/${encodeURIComponent(task)}/browser/picture?turn=${turn}`;

export async function reasonForNoPicture(url: string): Promise<string> {
  const res = await fetch(url);
  if (res.ok) return "";
  const { error = "" } = (await res.json().catch(() => ({}))) as { error?: string };
  return error;
}

interface BrowserPanelProps {
  page: { title: string; address: string };
  url: string;
  hasPicture: boolean;
  reason: string;
  onPicture?: () => void;
  onNoPicture?: () => void;
}

export function BrowserPanel({ page, url, hasPicture, reason, onPicture, onNoPicture }: BrowserPanelProps) {
  return (
    <section className="result task-browser" aria-label="The job's browser">
      <h2>Browser</h2>
      <p>{page.title || "A page with no title"}</p>
      <p className="muted task-browser-address">{page.address}</p>
      <img src={url} alt={`The page now: ${page.title || page.address}`} hidden={!hasPicture} onLoad={onPicture} onError={onNoPicture} />
      {!hasPicture && reason && <p className="muted">{reason}</p>}
      <p className="muted">You can only watch here. The job asks you before it types, presses a button or leaves the sites you listed.</p>
    </section>
  );
}

export function TaskBrowser({ task }: { task: Task }) {
  const page = openPage(task);
  const [turn, setTurn] = useState(0);
  const [hasPicture, setHasPicture] = useState(true);
  const [reason, setReason] = useState("");
  const isOpen = page !== null;
  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => setTurn((n) => n + 1), PICTURE_EVERY_MS);
    return () => clearInterval(timer);
  }, [isOpen]);
  if (!page) return null;
  const url = pictureUrl(task.id, turn);
  const noPicture = () => {
    setHasPicture(false);
    void reasonForNoPicture(url).then(setReason, () => setReason(""));
  };
  return <BrowserPanel page={page} url={url} hasPicture={hasPicture} reason={reason} onPicture={() => setHasPicture(true)} onNoPicture={noPicture} />;
}
