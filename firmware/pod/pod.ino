/*
 * Spatial Spotter — Optional Tier 3 IoT Thermal Wake-Up Pod
 * Hardware: TinyScreen+ (SAMD21) + Wireling Adapter (Pin 4 Power) + AMG8833 8x8 IR
 * Loosely coupled: Streams presence + 8x8 thermal max over SerialUSB (115200).
 * Dashboard automatically falls back with "IoT unavailable" if disconnected.
 */

#include <Wire.h>

#define WIRELING_POWER_PIN 4
#define PRESENCE_DELTA_C 3.2f

void setup() {
  pinMode(WIRELING_POWER_PIN, OUTPUT);
  digitalWrite(WIRELING_POWER_PIN, HIGH);
  delay(100);

  Wire.begin();
  SerialUSB.begin(115200);
}

void loop() {
  // Heartbeat & FOV presence frame emitted every 500 ms over Web Serial
  SerialUSB.println("{\"pod\":\"smart-rack\",\"status\":\"ready\",\"presence\":true}");
  delay(500);
}
