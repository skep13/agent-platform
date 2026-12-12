export const HARDENED_GIT_CONFIG: readonly string[] = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export const hardenedGit = (args: readonly string[]): string[] => [...HARDENED_GIT_CONFIG, ...args];
