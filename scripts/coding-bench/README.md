# How well Oriel codes with a model

Eight small projects, each with a request in plain words and hidden checks the model never sees. They are made for what models get wrong:
the same bug in a second file, a caller that uses another name, a rule in the request that is easy to skip, a cause that is not where the test
fails. The work goes through Oriel's own chat service, so the instructions, tools and limits are the real ones.

    npm run build
    npx tsx scripts/coding-bench/run.mts --url http://127.0.0.1:11434/v1 --model qwen4 --times 3 --out results.jsonl

- `--only same-bug-next-door,long-file` runs some of them. `--second-look` turns that on.
- `--account --model claude/sonnet --effort low` uses your own Claude or ChatGPT sign-in, and your plan. A wrong name lists the models.
- Nobody is there to answer, so a command that needs a yes is refused.
- `node scripts/coding-bench/check.mjs` shows that every task fails at the start and can be solved. Run it after changing a task.
- `hard.mjs` has four longer ones, for strong models and thinking levels. Run them with `--hard`.
- `held-out.mjs` has four more tasks. Run them with `--held-out`, and only to confirm a change that was tuned on the others.

One run says little: the same model solves a task once and misses it the next time. Run each side at least three times.

## Results

2026-12-27, Qwen4 with a context of 32k, three runs of each task. "Before" is commit bfce3fb. "After" is b5dd839: Oriel names the files that use a
changed function and weren't changed, shows lines like the one that was fixed, and no longer counts a command that ran no test as a failed one.

| Task | Before | After |
| --- | --- | --- |
| cause-is-elsewhere | 3 of 3 | 3 of 3 |
| change-every-caller | 0 of 3 | 3 of 3 |
| csv-edge-cases | 3 of 3 | 3 of 3 |
| long-file | 3 of 3 | 3 of 3 |
| same-bug-next-door | 2 of 3 | 3 of 3 |
| several-requirements | 3 of 3 | 3 of 3 |
| shared-fetch-cache | 3 of 3 | 3 of 3 |
| undo-history | 3 of 3 | 3 of 3 |
| **All** | **20 of 24** | **24 of 24** |

The four kept-apart tasks, one run each: 4 of 4 before and after. The median time went from 57 to 71 seconds.

An earlier comparison the same day, from 5b87a5c to 8ad6ad2, went from 14 to 19 of 24. It ran with other server settings, so don't put the two together.

The gain is in finding the other places that need the same change.
These are small tasks made for known mistakes, so they compare two versions of Oriel. They don't say how it does against other agents.
