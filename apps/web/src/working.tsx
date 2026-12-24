import { useEffect, useState } from "react";

/** What to say after this many seconds without anything new from the model. */
export function waitingText(seconds: number): string {
  if (seconds < 10) return "Working";
  const time = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return seconds < 45 ? `Working, ${time}` : `Waiting for the model, ${time}. It may be loading, or busy with other work.`;
}

/** Shown while a chat is busy. Give it a new key whenever something arrives, so the count starts again. */
export function Working() {
  const [since] = useState(() => Date.now());
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return (
    <div className="working">
      <span className="orbit" /> {waitingText(seconds)}
    </div>
  );
}
