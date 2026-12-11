---
name: ota-update-check
description: Check an ESP32 OTA update log for success or failure.
category: esp32
---
Use when you push an OTA update and want to know if it landed.

1. Look for the result line: `grep -iE 'ota.*(success|fail|error|done)' ota.log`.
2. Success markers: "Update success", "ota_end OK", "rebooting".
3. Failure markers: "Update fail", "flash write error", "abort", "checksum mismatch".
4. Check the version after update: `grep -iE 'version|app' ota.log | tail -1`.
5. If the log ends mid-update with no success line, the device may be bricked; re-flash over USB.