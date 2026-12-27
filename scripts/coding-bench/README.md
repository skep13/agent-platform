# How well Oriel codes with a model

Eight small projects, each with a request in plain words and hidden checks the model never sees. They are made for what models get wrong:
the same bug in a second file, a caller that uses another name, a rule in the request that is easy to skip, a cause that is not where the test
fails. The work goes through Oriel's own chat service, so the instructions, tools and limits are the real ones.

    npm run build
    npx tsx scripts/coding-bench/run.mts --url http://127.0.0.1:11434/v1 --model qwen4 --times 3 --out results.jsonl

- `--only same-bug-next-door,long-file` runs some of them. `--second-look` turns that on.
- Nobody is there to answer, so a command that needs a yes is refused.
- `node scripts/coding-bench/check.mjs` shows that every task fails at the start and can be solved. Run it after changing a task.
- `held-out.mjs` has four more tasks. Run them with `--held-out`, and only to confirm a change that was tuned on the others.

One run says little: the same model solves a task once and misses it the next time. Run each side at least three times.
