export interface ConnectorMessage {
  connector: string;
  user: string;
  channel: string;
  text: string;
}

export interface ConnectorStatus {
  id: string;
  state: "stopped" | "connecting" | "connected" | "error";
  pendingApprovals: number;
  error?: string;
}

export interface Connector {
  readonly id: string;
  readonly alertChannel?: string | null;
  start(signal: AbortSignal): void;
  stop(): void;
  status(): ConnectorStatus;
  send(channel: string, text: string): Promise<void>;
  confirm(question: string, signal: AbortSignal, waitMs?: number, ownerOnly?: boolean): Promise<{ yes: boolean; who: string }>;
}

export class ConnectorRegistry {
  constructor(private readonly connectors: Connector[]) {
    if (new Set(connectors.map((c) => c.id)).size !== connectors.length) throw new Error("Duplicate connector id");
  }

  start(signal: AbortSignal): void {
    for (const connector of this.connectors) connector.start(signal);
  }

  stop(): void {
    for (const connector of this.connectors) connector.stop();
  }

  status(): ConnectorStatus[] {
    return this.connectors.map((c) => c.status());
  }

  private available(): Connector | undefined {
    return this.connectors.find((c) => c.status().state === "connected");
  }

  alertChannels(): { name: string; send: (text: string) => Promise<void> }[] {
    return this.connectors.flatMap((c) => {
      const channel = c.alertChannel;
      return channel && c.status().state === "connected" ? [{ name: c.id, send: (text: string) => c.send(channel, text) }] : [];
    });
  }

  reachable(): boolean {
    return Boolean(this.available());
  }

  channel(): string {
    return this.available()?.id ?? "connectors";
  }

  async confirm(question: string, signal: AbortSignal, ownerOnly: boolean): Promise<{ yes: boolean; who: string }> {
    return this.available()?.confirm(question, signal, undefined, ownerOnly) ?? { yes: false, who: "" };
  }

  async send(id: string, channel: string, text: string): Promise<void> {
    const connector = this.connectors.find((c) => c.id === id);
    if (!connector) throw new Error("Unknown connector");
    await connector.send(channel, text);
  }
}
