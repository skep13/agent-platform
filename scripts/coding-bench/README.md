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

2026-12-27, Qwen4, three runs of each task. "Before" is commit 5b87a5c, from before Code had its own instructions. "After" is 8ad6ad2, with
them and the search for the same line in other files.

| Task | Before | After |
| --- | --- | --- |
| cause-is-elsewhere | 3 of 3 | 3 of 3 |
| change-every-caller | 0 of 3 | 2 of 3 |
| csv-edge-cases | 3 of 3 | 1 of 3 |
| long-file | 0 of 3 | 2 of 3 |
| same-bug-next-door | 0 of 3 | 3 of 3 |
| several-requirements | 3 of 3 | 3 of 3 |
| shared-fetch-cache | 3 of 3 | 3 of 3 |
| undo-history | 2 of 3 | 2 of 3 |
| **All** | **14 of 24** | **19 of 24** |

The four kept-apart tasks, one run each: 3 of 4 before and 4 of 4 after. The time was about the same.

The gain is in finding the other places that need the same change. `csv-edge-cases` went down, and three runs can't say whether that is chance.
These are small tasks made for known mistakes, so they compare two versions of Oriel. They don't say how it does against other agents.
