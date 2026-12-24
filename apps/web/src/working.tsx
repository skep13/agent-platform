import { useEffect, useState } from "react";

/** What to say after this many seconds without anything new from the model. */
export function waitingText(seconds: number, doing = "Working"): string {
  if (seconds < 10) return doing;
  const time = seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return seconds < 45 ? `${doing}, ${time}` : `Waiting for the model, ${time}. It may be loading, or busy with other work.`;
}

/** Shown while a chat is busy. Give it a new key whenever something arrives, so the count starts again. */
export function Working({ doing }: { doing?: string }) {
  const [since] = useState(() => Date.now());
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return (
    <div className="working" role="status">
      <span className="orbit" /> {waitingText(seconds, doing)}
    </div>
  );
}
