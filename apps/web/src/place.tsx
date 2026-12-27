import { useEffect, useState } from "react";
import { call, folderName } from "./chat-lib";
import { ChipMenu, Choice } from "./chip-menu";
import { Icon } from "./tool-look";

interface FolderView {
  path: string;
  parent: string | null;
  folders: string[];
  opens?: { path: string; name: string; editable: boolean };
}

const KEPT = 5;

/** The folders opened lately in this browser, newest first. */
export function recentFolders(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem("folders") ?? "[]");
    return Array.isArray(kept) ? kept.filter((f): f is string => typeof f === "string").slice(0, KEPT) : [];
  } catch {
    return [];
  }
}

export function rememberFolder(path: string): string[] {
  const now = [path, ...recentFolders().filter((f) => f !== path)].slice(0, KEPT);
  localStorage.setItem("folders", JSON.stringify(now));
  return now;
}

/** `sep` is the machine's own, read off the path the core gave. */
export const inside = (path: string, name: string): string => {
  const sep = path.includes("\\") ? "\\" : "/";
  return path.endsWith(sep) ? path + name : path + sep + name;
};

interface MenuProps {
  /** Where the open chat works, or where the next one will. "" is the shared files. */
  place: string;
  repos: { name: string; path: string }[];
  folders: string[];
  /** False away from the computer Oriel runs on: its folders can't be browsed from there. */
  canOpen: boolean;
  disabled: boolean;
  pick: (path: string) => void;
  browse: () => void;
}

/** Where a chat works: the shared files, a project, or any folder on this computer. */
export function PlaceMenu({ place, repos, folders, canOpen, disabled, pick, browse }: MenuProps) {
  const listed = repos.find((r) => r.path === place);
  const others = canOpen ? folders.filter((f) => !repos.some((r) => r.path === f)) : [];
  const title = place ? (listed?.name ?? folderName(place)) : "Shared files";
  return (
    <ChipMenu name={`Folder: ${title}`} disabled={disabled} label={<><Icon name="folder" size={14} /><span>{title}</span></>}>
      {(close) => {
        const choose = (path: string) => (close(), path !== place && pick(path));
        return (
          <>
            <div className="choices">
              <Choice on={!place} title="Shared files" choose={() => choose("")} />
              {repos.map((r) => <Choice key={r.path} on={r.path === place} title={r.name} hint="Project" choose={() => choose(r.path)} />)}
              {others.map((f) => <Choice key={f} on={f === place} title={folderName(f)} choose={() => choose(f)} />)}
            </div>
            {canOpen && <div className="choices"><Choice title="Open a folder…" choose={() => (close(), browse())} /></div>}
          </>
        );
      }}
    </ChipMenu>
  );
}

/** Walks the folders of the computer Oriel runs on. The chosen one is used where it is; nothing is uploaded. */
export function FolderPicker({ from, open, fail }: { from: string; open: (path: string) => void; fail: (e: unknown) => void }) {
  const [view, setView] = useState<FolderView | null>(null);
  const [typed, setTyped] = useState("");
  const go = (path: string) => call<FolderView>(`/api/folders?path=${encodeURIComponent(path)}`).then((now) => (setView(now), setTyped(now.path)));
  // The folder used last may be gone since, so fall back to the home folder.
  useEffect(() => void go(from).catch(() => go("")).catch(fail), []);
  if (!view) return null;
  const { opens } = view;
  return (
    <div className="folder-picker">
      <form onSubmit={(e) => (e.preventDefault(), void go(typed).catch(fail))}>
        <input className="field" aria-label="Folder path" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </form>
      <ul>
        {view.parent !== null && <li><button type="button" onClick={() => void go(view.parent!).catch(fail)}><span>‹ Back</span></button></li>}
        {view.folders.map((name) => (
          <li key={name}>
            <button type="button" onClick={() => void go(inside(view.path, name)).catch(fail)}>
              <span><Icon name="folder" size={16} /> {name}</span>
              <small>›</small>
            </button>
          </li>
        ))}
        {!view.folders.length && <li className="dim">No folders inside.</li>}
      </ul>
      <div className="actions">
        <button type="button" className="primary" disabled={!opens} onClick={() => opens && open(opens.path)}>{opens ? `Open ${opens.name}` : "Choose a folder"}</button>
        {opens && <small className="dim">{opens.editable ? "Can edit" : "Read only: not a Git repository"}</small>}
      </div>
    </div>
  );
}
