---
name: find-the-cause
description: Track down a bug, crash, failing test or thing that stopped working. Find the real cause before changing anything.
category: code
---
Use when something is wrong and it isn't plain why.

1. **See it fail.** Run the exact thing. Read the whole message, from the first error: the later ones often follow from it. If you can't make it fail, you can't know that you fixed it.
2. **Make it small.** The least input, the one test, the one command that still fails.
3. **Say what you expected and what you got**, with the values. "It doesn't work" can't be searched for.
4. **Follow the wrong value back** to where it is first wrong. The line that crashes is often far from the line at fault: something else handed it bad data.
5. **What changed?** `git log -5 --stat`, `git diff`, a new version, a setting, the date. If it worked before, `git bisect` finds the commit.
6. **One guess at a time, and test it.** Print the value, or ask the thing itself. Change one thing. If it didn't help, put it back before the next.
7. **Explain it.** Can you say why it failed, and why only then? If a part doesn't fit, you haven't got it yet.
8. **Fix the cause**, not the place where it shows. Catching the error, a longer wait or a special case for the one input hides it.
9. **Look for the same mistake elsewhere**: `grep -rn` for the pattern, and for everything that uses what you changed.
10. **Prove it.** The thing that failed now works, a test keeps it so, and the other tests still pass.

## Usual suspects

- It isn't running the code you read: an old build, another folder, a cache, a server that wasn't restarted.
- Off by one, an empty list, a missing value, a space or a letter's case, text where a number should be.
- Time: time zones, the clock change, the end of the month.
- Works alone and fails with others: shared state, the order of things, two at once.
- Works here and not there: versions, settings, permissions, the kind of slash in a path.
- Fails now and then: something isn't waited for. Wait for the event, not for a number of seconds.

## Don't

- Don't change a test so that it passes, unless the test is what is wrong. Then say so.
- Don't leave your print lines in.
- Don't try the same thing a third time. Find out more first.

Report the cause in one sentence, then the fix, then what you ran to check it and what it said.
