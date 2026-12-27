import { ChipMenu, Choice } from "./chip-menu";

export type Way = "plan" | "build" | "auto";
export const WAYS: { id: Way; name: string; hint: string }[] = [
  { id: "plan", name: "Read only", hint: "Looks and plans. Changes nothing." },
  { id: "build", name: "Allow", hint: "You approve each step that matters." },
  { id: "auto", name: "Auto", hint: "Works alone. Stops only for what can't be undone." },
];

export const wayOf = (chat: { mode: "plan" | "build"; auto?: boolean }): Way => (chat.mode === "plan" ? "plan" : chat.auto ? "auto" : "build");

/** Chat and Code each keep their own, so Auto for a project is not Auto for everything. */
const keyOf = (side: "chat" | "code"): string => (side === "code" ? "way" : "way-chat");

/** How the next one starts: the way the last one was set. */
export const keptWay = (side: "chat" | "code"): Way => WAYS.find((w) => w.id === localStorage.getItem(keyOf(side)))?.id ?? "build";
export const keepWay = (side: "chat" | "code", way: Way): void => localStorage.setItem(keyOf(side), way);

export function ModeMenu({ way, disabled, pick }: { way: Way; disabled: boolean; pick: (way: Way) => void }) {
  const now = WAYS.find((w) => w.id === way)!;
  return (
    <ChipMenu name={`Permissions: ${now.name}`} disabled={disabled} label={<span>{now.name}</span>}>
      {(close) => (
        <div className="choices ways">
          {WAYS.map((w) => (
            <Choice key={w.id} on={w.id === way} title={w.name} hint={w.hint} choose={() => (close(), w.id !== way && pick(w.id))} />
          ))}
        </div>
      )}
    </ChipMenu>
  );
}
