---
name: wifi-signal-report
description: Report Wi-Fi signal strength (RSSI) from a log and flag weak links.
category: esp32
---
Use when you log RSSI and want to know if the Wi-Fi link is strong enough.

1. Extract RSSI values: `grep -oE 'rssi=-?[0-9]+' wifi.log | grep -oE '\-?[0-9]+'`.
2. RSSI is in dBm: closer to 0 is better. Typical: -30 excellent, -50 good, -60 okay, -70 weak, -80 unusable.
3. Average RSSI: `awk '{s+=$1; n++} END{print s/n}'` over the extracted values.
4. Weakest reading: `sort -n | head -1` (most negative).
5. Below -75 dBm the link will drop packets; move the device or add an AP.