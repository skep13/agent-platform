type Sent = Record<string, unknown> & { type: string };

/** Sends one thing at a time, in the order given. Text typed meanwhile goes together, so fast typing keeps up. */
export function inOrder(send: (body: Sent) => Promise<unknown>, failed: (e: unknown) => void): (body: Sent) => void {
  const waiting: Sent[] = [];
  let isGoing = false;
  const go = async () => {
    if (isGoing) return;
    isGoing = true;
    for (let next = waiting.shift(); next; next = waiting.shift()) await send(next).catch(failed);
    isGoing = false;
  };
  return (body) => {
    const last = waiting.at(-1);
    if ((body.type === "type" || body.type === "text") && last?.type === body.type) last.text = `${String(last.text)}${String(body.text)}`;
    else waiting.push({ ...body });
    void go();
  };
}
