interface Listed {
  list(): { status: string }[];
}

export interface Working {
  tasks: Listed;
  chats: Listed | undefined;
  runs: Listed;
  evals: { readonly isRunning: boolean };
  pairing: { readonly isWaiting: boolean };
}

const RUNNING_JOB = ["queued", "running"];

export function isWorkGoingOn({ tasks, chats, runs, evals, pairing }: Working): boolean {
  return (
    evals.isRunning ||
    pairing.isWaiting ||
    tasks.list().some((task) => RUNNING_JOB.includes(task.status)) ||
    runs.list().some((run) => run.status === "running") ||
    (chats?.list().some((chat) => chat.status !== "idle") ?? false)
  );
}
