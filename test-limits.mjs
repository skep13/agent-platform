const SECONDS_FOR_GIT_AND_PROCESSES = 30;
const SECONDS_ON_GITHUBS_SLOW_WINDOWS_MACHINES = 90;
const milliseconds = 1000 * (process.platform === "win32" ? SECONDS_ON_GITHUBS_SLOW_WINDOWS_MACHINES : SECONDS_FOR_GIT_AND_PROCESSES);

export const testLimits = { testTimeout: milliseconds, hookTimeout: milliseconds };
