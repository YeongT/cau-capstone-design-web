import { createDashboard } from './dashboard.js'

const host = process.env.HOST || '0.0.0.0'
const port = Number(process.env.PORT ?? 8080)
const discoveryPort = Number(process.env.DISCOVERY_PORT ?? 42108)
const allowManual = process.env.ALLOW_MANUAL_DEVICE === '1'
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT 값은 1~65535 사이의 정수여야 합니다.')
  process.exitCode = 1
} else if (!Number.isInteger(discoveryPort) || discoveryPort < 1 || discoveryPort > 65535) {
  console.error('DISCOVERY_PORT 값은 1~65535 사이의 정수여야 합니다.')
  process.exitCode = 1
} else {
  const app = createDashboard({ discoveryPort, allowManual })
  app.server.on('error', error => {
    console.error(error.message)
    process.exitCode = 1
  })
  app.server.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? 'localhost' : host
    const authority = displayHost.includes(':') ? '[' + displayHost + ']' : displayHost
    console.info('IMU 대시보드 http://' + authority + ':' + port)
  })
  process.once('SIGINT', () => app.close())
  process.once('SIGTERM', () => app.close())
}
