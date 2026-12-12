---
name: print-time-estimate
description: Estimate print time from a G-Code file's duration comments or move count.
category: 3d
---
Use when you want a rough print duration without slicing again.

1. Many slicers embed time estimates as comments: `grep -iE ';.*time' file.gcode` (Cura/PrusaSlicer add ";TIME:" or similar).
2. If no comment, estimate from extrusion: total filament length / feedrate.
3. Find max feedrate: `grep -oE 'F[0-9.]+' file.gcode | sort -rn | head -1` (mm/min).
4. Rough time (min) ≈ total E (mm) / feedrate (mm/min). Use the last E as total.
5. This is a rough estimate; actual time depends on acceleration and travel moves.