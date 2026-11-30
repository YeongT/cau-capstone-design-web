import { createServer, STATUS_CODES } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { createDevice } from './device.js'
import { createDemo } from './demo.js'
import { createDiscovery } from './discovery.js'
import { localIpv4Networks } from './network.js'
import { SAMPLE_BYTES } from './protocol.js'
import { createStaticHandler } from './static.js'

const MAX_BROWSER_COUNT = 16
const MAX_BROWSER_FRAME_BYTES = 512
const MAX_QUEUE_BYTES = 64 * 1024
const SAMPLE_QUEUE_LIMIT = 8 * 1024
const HEARTBEAT_MS = 15000
const LOOPBACK_ADDRESS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\]|\[::ffff:7f00:1\])(?::\d{1,5})?$/

function send(browser, message, kind) {
  if (browser.readyState !== WebSocket.OPEN) return
  if (browser.bufferedAmount > MAX_QUEUE_BYTES) {
    browser.terminate()
    return
  }
  if (kind === 'sample' && browser.bufferedAmount > SAMPLE_QUEUE_LIMIT) return
  browser.send(message, error => {
    if (error) browser.terminate()
  })
}

function dashboardRequest(frame) {
  try {
    const request = JSON.parse(frame)
    if (!Number.isSafeInteger(request?.requestId) || request.requestId < 1) return null
    if (request.action === 'setDemo' && typeof request.enabled === 'boolean') return request
    if (request.action === 'approvePairing' || request.action === 'denyPairing') return request
  } catch {
    // The device command path returns the standard invalid-request response.
  }
  return null
}

function deny(socket, status) {
  socket.end('HTTP/1.1 ' + status + ' ' + STATUS_CODES[status] + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
}

function receiverInfo(server, preferred) {
  const listener = server.address()
  if (!listener || typeof listener === 'string') return null
  const wildcard = listener.address === '0.0.0.0' || listener.address === '::'
  const lan = localIpv4Networks()
    .filter(entry => wildcard || entry.address === listener.address)
    .sort((left, right) => Number(left.cidr?.endsWith('/32')) - Number(right.cidr?.endsWith('/32')))
    .map(entry => entry.address)
  const addresses = [...new Set(lan)]
  const preferredIndex = addresses.indexOf(preferred)
  if (preferredIndex > 0) addresses.unshift(...addresses.splice(preferredIndex, 1))
  return { port: listener.port, addresses }
}

const ipv4Address = address => address?.replace(/^::ffff:/, '') ?? null

export function createDashboard({ commandTimeoutMs = 2500, discoveryPort = null, allowManual = false } = {}) {
  const server = createServer(createStaticHandler())
  const deviceServer = new WebSocketServer({ noServer: true, maxPayload: SAMPLE_BYTES })
  const browserServer = new WebSocketServer({ noServer: true, maxPayload: MAX_BROWSER_FRAME_BYTES })
  const awaitingPong = new WeakSet()
  const demos = new Map()
  let deviceAddress = null
  let receiverAddress = null
  function liveState(message, demo = false) {
    const receiver = receiverInfo(server, receiverAddress)
    return { ...message, demo, receiver: receiver && { ...receiver, manual: allowManual },
      deviceAddress: device.snapshot().deviceName ? deviceAddress : null }
  }
  const respond = (socket, message) => {
    if (socket) send(socket, JSON.stringify(message), message.type)
  }
  const device = createDevice({
    commandTimeoutMs,
    respond,
    publish: message => {
      const packet = message.type === 'state' ? liveState(message) : { ...message, demo: false }
      const json = JSON.stringify(packet)
      for (const browser of browserServer.clients) {
        const demo = demos.get(browser)
        if (!demo) send(browser, json, message.type)
        else if (message.type === 'state') respond(browser, liveState(demo.snapshot(), true))
      }
    },
  })

  const discovery = discoveryPort === null ? null : createDiscovery({
    server, port: discoveryPort,
    isBusy: device.hasPeer,
    report: device.report,
    publish: message => {
      const json = JSON.stringify(message)
      for (const browser of browserServer.clients) send(browser, json, message.type)
    },
  })

  server.on('upgrade', (request, socket, head) => {
    const { origin, host } = request.headers
    if (request.url === '/imu' || request.url.startsWith('/pair/')) {
      if (origin !== undefined) return deny(socket, 403)
      const manual = request.url === '/imu'
      if (manual && !allowManual) return deny(socket, 401)
      if (device.hasPeer()) return deny(socket, 409)
      const identity = manual ? null : discovery?.consume(request)
      if (!manual && !identity) return deny(socket, 401)
      deviceServer.handleUpgrade(request, socket, head, (connection, upgrade) => acceptDevice(connection, upgrade, identity))
    } else if (request.url === '/live') {
      if (!LOOPBACK_ADDRESS.has(socket.remoteAddress) || !LOOPBACK_HOST.test(host)
        || origin !== 'http://' + host) return deny(socket, 403)
      if (browserServer.clients.size >= MAX_BROWSER_COUNT) return deny(socket, 503)
      browserServer.handleUpgrade(request, socket, head, acceptBrowser)
    } else {
      deny(socket, 404)
    }
  })

  function acceptDevice(socket, request, identity) {
    socket.on('pong', () => awaitingPong.delete(socket))
    deviceAddress = ipv4Address(request.socket.remoteAddress)
    receiverAddress = ipv4Address(request.socket.localAddress)
    device.attach(socket, identity)
  }

  function acceptBrowser(socket) {
    socket.on('pong', () => awaitingPong.delete(socket))
    socket.on('error', () => socket.terminate())
    socket.on('close', () => removeDemo(socket))
    socket.on('message', (frame, binary) => {
      const request = binary ? null : dashboardRequest(frame)
      if (request?.action === 'setDemo') {
        selectDemo(socket, request)
      } else if (request) {
        const error = discovery ? discovery.command(request) : 'deviceUnavailable'
        respond(socket, { type: 'result', requestId: request.requestId, action: request.action,
          success: !error, ...(error && { error }) })
      } else {
        const source = demos.get(socket) ?? device
        source.command(socket, frame, binary)
      }
    })
    respond(socket, liveState(device.snapshot()))
    if (discovery) respond(socket, discovery.snapshot())
  }

  function removeDemo(socket) {
    const demo = demos.get(socket)
    if (!demo) return
    demos.delete(socket)
    demo.close()
  }

  function selectDemo(socket, { enabled, requestId }) {
    if (enabled && !demos.has(socket)) {
      const demo = createDemo({
        commandTimeoutMs,
        respond,
        publish: message => {
          if (demos.get(socket) === demo) {
            respond(socket, message.type === 'state' ? liveState(message, true) : { ...message, demo: true })
          }
        },
      })
      demos.set(socket, demo)
      demo.start()
    } else if (!enabled) {
      removeDemo(socket)
      respond(socket, liveState(device.snapshot()))
    }
    respond(socket, { type: 'result', requestId, action: 'setDemo', success: true })
  }

  const heartbeat = setInterval(() => {
    for (const sockets of [deviceServer.clients, browserServer.clients]) {
      for (const socket of sockets) {
        if (awaitingPong.has(socket)) {
          socket.terminate()
        } else if (socket.readyState === WebSocket.OPEN) {
          awaitingPong.add(socket)
          socket.ping()
          if (sockets === browserServer.clients) send(socket, '{"type":"heartbeat"}', 'state')
        }
      }
    }
  }, HEARTBEAT_MS).unref()

  return {
    server,
    async close() {
      clearInterval(heartbeat)
      device.close()
      for (const socket of demos.keys()) removeDemo(socket)
      for (const endpoint of [deviceServer, browserServer]) {
        for (const socket of endpoint.clients) socket.terminate()
        endpoint.close()
      }
      await Promise.all([discovery?.close(), new Promise(resolve => server.close(resolve))])
    },
  }
}
