# 캡스톤 웨어러블 대시보드

A local Node.js receiver and browser dashboard for the ESP32 BMI088 wearable. Use it to view live acceleration and angular velocity and control wireless streaming.

Use Node.js 20 or later.

```shell
npm ci
npm start
```

Open [http://localhost:8080/](http://localhost:8080/). See the [local runbook](docs/runbooks/local-dashboard.md) to connect the ESP32 and check the controls. The [documentation index](docs/README.md) links to the receiver contract and the firmware-owned wire protocol.

GitHub Pages serves the dashboard at `capstone.kanduit.site` for browser-based USB and demo mode. Wi-Fi device discovery and streaming require the local receiver.
