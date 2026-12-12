---
name: nozzle-temp-check
description: Check the temperatures in a G-Code file are within a sane range.
category: 3d
---
Use when you want to sanity-check a G-Code file's temperature commands.

1. Find temperature commands: `grep -E '^M10[49]' file.gcode` (M104/M105 set/read, M109 set and wait, M140 bed, M190 bed wait).
2. Extract nozzle temps: `grep -oE 'M10[49] S[0-9.]+' file.gcode | grep -oE 'S[0-9.]+' | sed 's/S//'`.
3. PLA usually 190-230 °C, PETG 220-250 °C, ABS 230-260 °C. Flag anything outside.
4. Bed temps (M140/M190): PLA ~50-60 °C, ABS ~90-110 °C.
5. A temp above ~300 °C or below 0 is almost certainly a mistake.