const MAX_MESSAGE_CHARS = 64 * 1024 * 1024;
const LONGEST_START_CHARS = 40;
const ANSWERS = /^\{"id":(\d+)/;

export class PipeReader {
  private parts: string[] = [];
  private length = 0;
  private start = "";

  constructor(
    private readonly onMessage: (message: string) => void,
    private readonly onTooLong: (id: number) => void,
    private readonly maxChars = MAX_MESSAGE_CHARS,
  ) {}

  read(chunk: string): void {
    let from = 0;
    for (let end = chunk.indexOf("\0"); end !== -1; end = chunk.indexOf("\0", from)) {
      this.keep(chunk.slice(from, end));
      this.finish();
      from = end + 1;
    }
    this.keep(chunk.slice(from));
  }

  private keep(part: string): void {
    this.length += part.length;
    if (this.start.length < LONGEST_START_CHARS) this.start += part.slice(0, LONGEST_START_CHARS);
    if (this.length > this.maxChars) this.parts = [];
    else this.parts.push(part);
  }

  private finish(): void {
    const [message, isTooLong, id] = [this.parts.join(""), this.length > this.maxChars, ANSWERS.exec(this.start)?.[1]];
    [this.parts, this.length, this.start] = [[], 0, ""];
    if (!isTooLong) this.onMessage(message);
    else if (id !== undefined) this.onTooLong(Number(id));
  }
}
