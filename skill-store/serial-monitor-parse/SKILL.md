---
name: serial-monitor-parse
description: Parse lines from an ESP32 serial monitor log into a clean table.
category: esp32
---
Use when you have a serial log and want the useful lines, not the noise.

1. Strip timestamps and boot garbage: `grep -E '^\[' serial.log` or drop lines before the first app output.
2. Keep lines with a known tag: `grep -E 'INFO|WARN|ERROR|sensor=' serial.log`.
3. Extract key=value pairs: `grep -oE '[a-zA-Z_]+=[0-9.]+' serial.log`.
4. Turn into CSV: `sed -E 's/([a-zA-Z_]+)=([0-9.]+)/\1,\2/g'` then clean separators.
5. Boot messages (rst: reason, boot:mode) are noise for runtime analysis; filter them out.