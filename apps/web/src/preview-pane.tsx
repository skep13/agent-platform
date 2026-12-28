import { Icon } from "./tool-look";
import { useEffect, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Task } from "./api";
import { ShareBox } from "./share-box";

export type PreviewKind = "site" | "document" | "report" | "design";
export interface PreviewSource {
  title: string;
  url: string;
  read: boolean;
}
export interface Preview {
  id: string;
  task?: string;
  kind: PreviewKind;
  title: string;
  entry: string;
  from: string;
  created: string;
  sources?: PreviewSource[];
  offline?: boolean;
}

const KIND_NAMES: Record<PreviewKind, string> = { site: "Site", document: "Document", report: "Report", design: "Design" };
const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const TEXT = /\.(md|markdown|txt)$/i;

const KEPT_PER_TASK = 50;

export function taskPreviews(task: Task): Preview[] {
  if (task.status === "rejected") return [];
  return task.events.flatMap((e) => (e.type === "preview" ? [e.preview] : [])).slice(-KEPT_PER_TASK);
}

/** Where a preview is served. Its pages run sandboxed, away from the app and its sign-in. */
export const previewUrl = (p: Preview) => `/api/previews/${p.id}/`;

/** What the pane shows for a preview: a framed page, an image, or text drawn here. */
export function viewOf(p: Preview): "frame" | "image" | "text" {
  if (TEXT.test(p.entry)) return "text";
  if (IMAGE.test(p.entry) && !/\.svg$/i.test(p.entry)) return "image";
  return "frame";
}

const outside = { target: "_blank", rel: "noopener noreferrer" } as const;

function AddressAsText({ address, children }: { address?: string; children?: ReactNode }) {
  const isNamed = address && address !== children && !address.startsWith("#");
  return <span>{children}{isNamed && ` (${address})`}</span>;
}
const asText = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => <AddressAsText address={href}>{children}</AddressAsText>,
  img: ({ src, alt }: { src?: string; alt?: string }) => <AddressAsText address={src}>{alt || src}</AddressAsText>,
};
const asLinks = { a: (props: object) => <a {...props} {...outside} /> };
const frameSandbox = (p: Preview) => (p.offline ? "allow-scripts allow-forms" : "allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms");

function TextPreview({ preview }: { preview: Preview }) {
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    setText(null);
    setProblem("");
    fetch(previewUrl(preview))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`The preview answered ${r.status}.`))))
      .then(setText, (e: Error) => setProblem(e.message));
  }, [preview]);
  if (problem) return <p className="notice">{problem}</p>;
  if (text === null) return <p className="dim">Loading…</p>;
  if (/\.txt$/i.test(preview.entry)) return <pre className="preview-plain">{text}</pre>;
  return (
    <div className="prose preview-doc">
      <Markdown remarkPlugins={[remarkGfm]} components={preview.offline ? asText : asLinks}>
        {text}
      </Markdown>
    </div>
  );
}

export function Sources({ sources, offline, inJob }: { sources: PreviewSource[]; offline?: boolean; inJob?: boolean }) {
  const unread = sources.filter((s) => !s.read).length;
  return (
    <section className="preview-sources" aria-label="Sources">
      <h3>Sources</h3>
      {unread > 0 && <p className="dim">{unread === 1 ? "One source was" : `${unread} sources were`} named but not read in this {inJob ? "job" : "chat"}.</p>}
      <ol>
        {sources.map((s) => (
          <li key={s.url}>
            {offline ? <AddressAsText address={s.url}>{s.title}</AddressAsText> : <><a href={s.url} {...outside}>{s.title}</a> <small>{new URL(s.url).host}</small></>}
            {!s.read && <span className="chip">not read</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The preview pane: the newest thing the agent showed, or one picked from the list. */
export function PreviewPane({ previews, current, pick }: { previews: Preview[]; current: string | null; pick: (id: string) => void }) {
  const preview = previews.find((p) => p.id === current) ?? previews.at(-1);
  if (!preview) return <p className="dim">Nothing to preview yet. Ask for a site, a document, a report or a design.</p>;
  const view = viewOf(preview);
  return (
    <div className={`preview preview-${view}`}>
      <div className="preview-bar">
        <span className="chip">{KIND_NAMES[preview.kind]}</span>
        {previews.length > 1 ? (
          <select value={preview.id} onChange={(e) => pick(e.target.value)} aria-label="Preview">
            {previews.map((p) => (
              <option key={p.id} value={p.id}>{p.title}</option>
            ))}
          </select>
        ) : (
          <strong title={preview.from}>{preview.title}</strong>
        )}
        {!preview.offline && <a className="preview-open" href={previewUrl(preview)} {...outside}>Open <Icon name="out" size={12} /></a>}
      </div>
      <div className="preview-body">
        {view === "frame" && (
          <iframe key={preview.id} title={preview.title} src={previewUrl(preview)} sandbox={frameSandbox(preview)} referrerPolicy="no-referrer" />
        )}
        {view === "image" && <img src={previewUrl(preview)} alt={preview.title} />}
        {view === "text" && <TextPreview preview={preview} />}
        {preview.sources && preview.sources.length > 0 && <Sources sources={preview.sources} offline={preview.offline} inJob={preview.task !== undefined} />}
      </div>
      <p className="preview-from dim">From {preview.from}</p>
      {!preview.offline && <ShareBox key={`share-${preview.id}`} item={{ preview: preview.id }} label="Share this preview" />}
    </div>
  );
}
