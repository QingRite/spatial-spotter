# Tier 3 — Optional IoT Thermal Wake-Up Pod

Reserved for the loosely coupled Tier 3 hardware extension (`firmware/pod/pod.ino`):
- TinyScreen+ + AMG8833 8×8 IR thermal sensor + BLE TinyShield + Wireling Adapter.
- Connects to the laptop dashboard via Web Serial (115200 baud) or Web Bluetooth (≤20 B payloads).
- On disconnect or absence, the core web app stays fully functional with a non-blocking "IoT unavailable" notice.
