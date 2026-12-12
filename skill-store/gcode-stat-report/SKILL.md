---
name: gcode-stat-report
description: Report basic stats from a G-Code file (lines, moves, extrusion).
category: 3d
---
Use when you want a quick overview of a G-Code print file.

1. Line count: `wc -l < file.gcode`.
2. Count move commands: `grep -cE '^G[01] ' file.gcode` (G0 travel, G1 cut).
3. Count extrusion moves: `grep -cE '^G1 .*E[0-9]' file.gcode`.
4. Find layer changes (Z moves): `grep -cE '^G1 .*Z[0-9]' file.gcode` or count `;LAYER:` comments if the slicer adds them.
5. Max extrusion (filament used proxy): the last `E` value, `grep -oE 'E[0-9.]+' file.gcode | tail -1`.