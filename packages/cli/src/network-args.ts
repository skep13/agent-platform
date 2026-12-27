export const NETWORK_ACTIONS = ["status", "link", "unlink", "run", "worked", "failed", "decline"] as const;
export type NetworkAction = (typeof NETWORK_ACTIONS)[number];
export type NetworkCommand = { name: "network"; action: NetworkAction; fix?: number };
