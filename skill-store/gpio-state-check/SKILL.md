---
name: gpio-state-check
description: Check a GPIO state log for pins stuck in the wrong state.
category: esp32
---
Use when you log GPIO states and want to spot a pin that never changed.

1. Given a log of `pin=<n> state=<0|1> ts=<t>` lines, find the last state per pin.
2. `grep -oE 'pin=[0-9]+ state=[01]' gpio.log | sort | uniq` lists observed transitions.
3. A pin that only ever shows state=1 (or only 0) may be stuck.
4. Count transitions per pin: `grep -oE 'pin=[0-9]+' gpio.log | sort | uniq -c`.
5. Compare against expected: an output pin should toggle if the firmware is working.