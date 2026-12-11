---
name: filament-usage-estimate
description: Estimate filament used by a G-Code print from its extrusion values.
category: 3d
---
Use when you want to know how much filament a print will consume.

1. Find the final extruder value: `grep -oE 'E[0-9.]+' file.gcode | tail -1` (millimetres of filament pushed, cumulative).
2. That last E is total filament length in mm (for a direct/retraction-aware slicer output).
3. Convert to metres: divide by 1000.
4. Filament volume: length (mm) x cross-section area. For 1.75 mm filament, area = pi * (1.75/2)^2 ≈ 2.405 mm².
5. Weight ≈ volume x density (PLA ≈ 1.24 g/cm³). 1 m of 1.75 mm PLA ≈ 3.0 g.