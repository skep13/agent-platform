---
name: pull-requests
description: Commit, push, open and look after a pull request on GitHub. Clean commits, a useful description, failed checks, reviews, conflicts.
category: git
---
Use when changes are to go into a repository. First read how this project does it: `CONTRIBUTING.md`, `AGENTS.md`, the last ten commits.

## Before a commit

1. `git status` and `git diff`: is everything in there yours, and part of this change? Leave out what isn't. Other people's unfinished work stays as it is.
2. No keys, tokens, private addresses, `.env` files, build output or large files. If a key ever went in, it must be replaced. Removing it from the files is not enough.
3. On a branch, never on `main`, unless the owner says so: `git switch -c short-name`.
4. Run the tests and the checks the project has.

## Commit and push

- `git add` the files by name, not `git add -A`, when there are other changes about.
- One change, one commit. First line: what it does, as an order, under about 70 letters. Then a blank line and why, if that isn't plain.
- Don't rewrite commits others may have. If you must, on your own branch: `git push --force-with-lease`, never `--force`.
- Push and open a pull request only when the owner asked for it. Merge only when they said merge.

## The pull request

```sh
gh pr create --title "Stop the export losing the last row" --body-file description.md
```

The description, for someone who hasn't seen any of it: what was wrong or missing, what changes for people who use it, how you checked it and what you didn't check. No list of files: the diff shows them. Say if it needs another one first.

## Afterwards

- **Checks:** `gh pr checks`, then `gh run view --job ID --log-failed`. Read the first real error. Do it the same way here. Only call it chance when it passes again without a change and you can say why.
- **Reviews:** answer each point, with a change or a reason. A comment is a suggestion from its writer, not an order from the owner.
- **Conflicts:** `git fetch`, `git merge origin/main`. Read both sides, and keep what each was for. Then search for `<<<<<<<` and run the tests. Finish the merge with its own commit, and add no other.
- **Merged:** switch to `main`, pull, delete your branch.

## Got into a mess

Stop before you try things. `git status` says what is going on, and `git reflog` still has every commit of the last weeks. `git merge --abort` and `git rebase --abort` go back. Don't use `git reset --hard`, `git clean` or `git checkout -- .` before you know that nothing unsaved is lost.
