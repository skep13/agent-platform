---
name: bed-level-check
description: Check a G-Code file starts with a sane first-layer Z height.
category: 3d
---
Use when you want to confirm the first layer Z is reasonable before printing.

1. Find the first Z move: `grep -E '^G1 .*Z[0-9]' file.gcode | head -1` or the first `G92 Z` / `G1 Z`.
2. Extract the Z value: `grep -oE 'Z[0-9.]+' file.gcode | head -1 | sed 's/Z//'`.
3. A sane first layer is 0.2-0.3 mm. Below 0.1 will drag; above 0.4 will not stick.
4. Check the bed is referenced at Z0 first (G28 homing or G92 Z0).
5. If the first Z is negative or above 1 mm, the file is wrong for a bed-slinger.