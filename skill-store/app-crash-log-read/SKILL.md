---
name: app-crash-log-read
description: Read an exported app crash log and find the crashing function.
category: iphone
---
Use when you have a crash log (`.crash` or `.ips`) and want the cause.

1. Find the exception type: `grep -iE 'Exception Type|Signal' crash.log` (e.g. EXC_BAD_ACCESS, SIGSEGV).
2. Find the crashing thread: `grep -A20 'Thread 0 Crashed'` or the thread named in the log.
3. The top frame is usually the culprit: the first `0x... FunctionName + offset` line.
4. Check the "Last Exception Backtrace" for the call stack.
5. Note the app version and OS version from the header; the crash may be version-specific.