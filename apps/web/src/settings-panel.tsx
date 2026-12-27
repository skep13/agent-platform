import type { ReactNode } from "react";
import { SnowSwitch } from "./snow-switch";
import { useLook } from "./look";
import { Icon } from "./tool-look";

export const SETTINGS_PANELS = ["you", "look", "updates", "models", "accounts", "schedules", "memory", "skills", "store", "inside", "runs", "watchers", "secrets", "computer", "phone", "telegram", "discord"] as const;
export type SettingsPanel = (typeof SETTINGS_PANELS)[number];

/** Everything that isn't a chat, a task or a file, each with what it is for. */
export function Settings({ online, you, open, commands, secondLook }: { online: number; you: string; open: (panel: SettingsPanel) => void; commands: () => void; secondLook?: ReactNode }) {
  const { name: agent } = useLook();
  const inside = (icon: string, name: string, hint: string, side?: ReactNode) => (
    <>
      <Icon name={icon} size={18} />
      <span><b>{name}</b><small>{hint}</small></span>
      {side !== undefined && <em>{side}</em>}
    </>
  );
  const panel = (id: SettingsPanel, icon: string, name: string, hint: string, side?: ReactNode) => <button onClick={() => open(id)}>{inside(icon, name, hint, side)}</button>;
  return (
    <div className="settings">
      <section>
        {panel("you", "person", you || "Your profile", you ? "Your profile: what it calls you and how it answers" : "Tell it your name and how to answer you")}
        {panel("look", "pencil", agent, "Your agent: its name, picture and logo")}
      </section>
      <section>
        <h2>Set up</h2>
        {panel("models", "brain", "Models", "Which are online, and which one to use", `${online} online`)}
        {panel("accounts", "person", "Accounts", "Claude, ChatGPT and GitHub")}
        {panel("schedules", "clock", "Scheduled jobs", "Work it does by itself at set times")}
        {secondLook}
      </section>
      <section>
        <h2>What it knows</h2>
        {panel("memory", "book", "Memory", "What it remembers about you and your work")}
        {panel("skills", "spark", "Skills", "How-tos it can follow")}
        {panel("store", "folder", "Skills store", "More how-tos to add")}
        {panel("inside", "search", "Everything it uses", "What each chat is told, projects, connectors and keys")}
      </section>
      <section>
        <h2>What it watches</h2>
        {panel("runs", "history", "Training runs", "Models you are training")}
        {panel("watchers", "search", "Watchers", "Tells you when something changes")}
      </section>
      <section>
        <h2>What it may use</h2>
        {panel("secrets", "key", "Secrets", "Keys it can use but never see")}
        {panel("computer", "desktop", "Its own computer", "A virtual machine it can see and use")}
      </section>
      <section>
        <h2>Reach it from</h2>
        {panel("phone", "phone", "Phone", "Chat from your phone")}
        <a href="#phone">{inside("list", "Approvals and tasks", "Laid out for a phone")}</a>
        {panel("telegram", "hand", "Telegram", "Message it from anywhere")}
        {panel("discord", "hand", "Discord", "Approvals and results in a server")}
      </section>
      <section>
        <h2>This app</h2>
        {panel("updates", "refresh", "Updates", "Your version, and updating by itself")}
        <SnowSwitch />
        <button onClick={commands}>{inside("list", "Commands", "Do anything from the keyboard", "⌘K")}</button>
        <a href="#help">{inside("compass", "Help", "First steps and a guide you can search")}</a>
      </section>
    </div>
  );
}
