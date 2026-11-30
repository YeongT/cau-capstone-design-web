# IMU Dashboard

This repository owns the local Node.js receiver and browser dashboard for the ESP32 BMI088 wearable. The receiver connects the device's binary WebSocket session to the browser's live controls and motion charts.

Start with [the documentation index](docs/README.md), then read [TODO.md](TODO.md) and the document that owns the current change.

| Document | Owns |
|---|---|
| [Receiver contract](docs/spec/01-receiver.md) | Local server, WebSocket endpoints, device slot, and browser behavior |
| [Firmware WebSocket protocol](../firmware-esp-idf/docs/spec/02-websocket-protocol.md) | Device-side frame layout and command semantics |
| [Local runbook](docs/runbooks/local-dashboard.md) | Node.js startup, checks, and recovery |
| [TODO.md](TODO.md) | Pending verification |

Keep `firmware-esp-idf` and `imu-dashboard` next to each other in a local checkout so the cross-repository links resolve.
