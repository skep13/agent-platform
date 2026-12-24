interface Listed {
  list(): { status: string }[];
}

interface Job {
  status: string;
  started?: object;
}

export interface Working {
  tasks: { list(): Job[] };
  chats: Listed | undefined;
  runs: Listed;
  evals: { readonly isRunning: boolean };
  pairing: { readonly isWaiting: boolean };
}

const wouldBeLost = (job: Job): boolean => job.status === "running" || (job.status === "queued" && job.started !== undefined);

export function isWorkGoingOn({ tasks, chats, runs, evals, pairing }: Working): boolean {
  return (
    evals.isRunning ||
    pairing.isWaiting ||
    tasks.list().some(wouldBeLost) ||
    runs.list().some((run) => run.status === "running") ||
    (chats?.list().some((chat) => chat.status !== "idle") ?? false)
  );
}
