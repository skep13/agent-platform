---
name: writing-tests
description: Write tests that catch real mistakes, and keep them steady. What to test, edge cases, what not to fake, tests that fail now and then.
category: testing
---
Use when you add or change code that has tests, or are asked for some.

1. **Find how this project tests:** where they are, which tool, one good test nearby. Do it the same way. How to run one: `npx vitest run path`, `pytest path::name`, `cargo test name`, `go test -run Name ./...`.
2. **List what it must do**, from the request and the callers, before you read how it does it. Tests copied from the code agree with its mistakes.
3. **One test, one behaviour**, with that behaviour as its name: "keeps the order when two have the same date".
4. **See it fail.** Run it against the old code, or break the line on purpose. A test that never failed proves nothing.
5. **Check the result, not the way there.** What came back, what is in the file, what the user sees. Not that a helper was called twice.

## Worth a case

- nothing, one, two, many; the first and the last
- 0, a negative, the limit itself and one past it
- empty text, spaces, capitals, `é`, an emoji, a very long line
- a missing field, a file that isn't there, no permission, a full answer cut short
- the same thing twice; two at once
- the end of a month, 29 February, the night the clock changes
- every bug that was fixed: the input that showed it

## Real over fake

Use the real thing where it is quick: a temporary folder, a database in memory, a server on port 0. Fake only what you can't have: other people's services, the clock, chance. When you fake something, check that it answers as the real one does.

## Steady

- No fixed waits. Wait for the event, with a limit: `await vi.waitFor(() => expect(done).toBe(true))`. On a slow machine 300 ms is nothing.
- Don't rely on which of two things ends first, on the order of files in a folder or on today's date.
- Each test makes what it needs and cleans up. It passes alone, and in any order.
- Paths with `path.join` or `pathlib`, line ends for Windows too.
- If one fails now and then, find out why. Trying again until it passes hides a bug, in the test or in the code.

When you are done, run all the tests, not only yours, and say how many passed and what you didn't cover. Never weaken a test to make it pass. If the test was wrong, say what was wrong with it.
