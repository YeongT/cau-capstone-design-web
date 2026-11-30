import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import WebSocket from 'ws'
import { createDashboard } from '../server/dashboard.js'

function inbox(socket) {
  const messages = []
  let wake
  socket.on('message', (data, binary) => {
    messages.push(binary ? data : JSON.parse(data))
    wake?.()
  })
  return async () => {
    while (messages.length === 0) {
      await new Promise(resolve => { wake = resolve })
    }
    return messages.shift()
  }
}

async function connect(t, url, options) {
  const socket = new WebSocket(url, options)
  t.after(() => socket.terminate())
  const receive = inbox(socket)
  await once(socket, 'open')
  return { socket, receive }
}

async function fixture(t, options) {
  const app = createDashboard({ allowManual: true, ...options })
  t.after(() => app.close())
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve))
  const host = '127.0.0.1:' + app.server.address().port
  const browser = await connect(t, 'ws://' + host + '/live', { origin: 'http://' + host })
  return { browser, host, deviceUrl: 'ws://' + host + '/imu' }
}

async function init(device, browser, state = 'handshake') {
  assert.equal((await browser.receive()).deviceState, state)
  device.socket.send(Buffer.from([1, 1, 3, 73, 77, 85]))
  assert.deepEqual(await device.receive(), Buffer.from([2, 1]))
  const ready = await browser.receive()
  assert.equal(ready.deviceState, 'idle')
  assert.equal(ready.periodMs, 100)
  assert.equal(ready.deviceName, 'IMU')
  assert.equal(ready.deviceAddress, '127.0.0.1')
  return ready.sessionId
}

function command(browser, action, requestId, periodMs) {
  browser.socket.send(JSON.stringify({ action, requestId, periodMs }))
}

function reply(device, frame, status = 0) {
  device.socket.send(Buffer.from([0x11, frame[1], frame[2], status]))
}

test('validates connection ownership, commands, samples and reconnect state', { timeout: 15000 }, async t => {
  const { browser, host, deviceUrl } = await fixture(t)
  const offline = await browser.receive()
  assert.equal(offline.deviceState, 'disconnected')
  assert.deepEqual(offline.receiver, { port: Number(host.split(':')[1]), addresses: [], manual: true })
  assert.equal((await fetch('http://' + host)).status, 200)
  assert.equal((await fetch('http://' + host + '/server/dashboard.js')).status, 404)

  async function denied(url, status, options) {
    const socket = new WebSocket(url, options)
    socket.on('error', () => {})
    const [, response] = await once(socket, 'unexpected-response')
    assert.equal(response.statusCode, status)
    response.destroy()
    socket.terminate()
  }

  await denied('ws://' + host + '/live', 403, { origin: 'http://example.test' })
  await denied('ws://' + host + '/live', 403, {
    origin: 'http://example.test', headers: { Host: 'example.test' },
  })
  await denied(deviceUrl + '?unexpected=1', 404)
  await denied(deviceUrl, 403, { origin: 'http://' + host })

  const device = await connect(t, deviceUrl)
  const firstSession = await init(device, browser)
  await denied(deviceUrl, 409)

  const sample = Buffer.alloc(57)
  sample[0] = 0x23
  sample.writeBigUInt64LE(123n, 5)
  sample.writeBigUInt64LE(100n, 13)
  sample.writeBigUInt64LE(101n, 21)
  device.socket.send(sample)

  command(browser, 'setPeriod', 1, 49)
  assert.equal((await browser.receive()).error, 'invalidRequest')
  command(browser, 'setPeriod', 2, 250)
  const period = await device.receive()
  assert.deepEqual(period.subarray(0, 2), Buffer.from([0x10, 7]))
  assert.equal(period.readUInt16LE(3), 250)
  device.socket.send(Buffer.from([0x11, 7, (period[2] + 1) % 256, 0]))
  device.socket.send(Buffer.from([0x11, 5, period[2], 0]))
  reply(device, period, 1)
  assert.deepEqual(await browser.receive(), { type: 'result', requestId: 2, action: 'setPeriod', success: false, status: 1 })
  command(browser, 'setPeriod', 3, 250)
  reply(device, await device.receive())
  assert.equal((await browser.receive()).periodMs, 250)
  assert.equal((await browser.receive()).requestId, 3)

  command(browser, 'start', 4)
  const start = await device.receive()
  assert.equal(start[1], 5)
  command(browser, 'stop', 5)
  assert.equal((await browser.receive()).error, 'busy')
  reply(device, start)
  assert.equal((await browser.receive()).deviceState, 'streaming')
  assert.equal((await browser.receive()).requestId, 4)
  device.socket.send(sample.subarray(0, 56))
  device.socket.send(sample)
  const data = await browser.receive()
  assert.equal(data.type, 'sample')
  assert.equal(data.sessionId, firstSession)
  assert.equal(data.accDrdyUs, '100')
  assert.equal(data.gyroDrdyUs, '101')

  command(browser, 'stop', 6)
  reply(device, await device.receive())
  assert.equal((await browser.receive()).deviceState, 'idle')
  assert.equal((await browser.receive()).requestId, 6)

  command(browser, 'reboot', 7)
  const reboot = await device.receive()
  assert.equal(reboot[1], 0x0a)
  reply(device, reboot)
  assert.equal((await browser.receive()).deviceState, 'restarting')
  assert.equal((await browser.receive()).requestId, 7)
  device.socket.close()
  const rebooting = await browser.receive()
  assert.equal(rebooting.deviceState, 'restarting')
  assert.equal(rebooting.deviceName, null)
  const next = await connect(t, deviceUrl)
  next.socket.send(Buffer.from([1, 1, 3, 73, 77, 85]))
  assert.deepEqual(await next.receive(), Buffer.from([2, 1]))
  const reconnected = await browser.receive()
  assert.equal(reconnected.periodMs, 100)
  assert.equal(reconnected.deviceState, 'idle')
  assert.notEqual(reconnected.sessionId, firstSession)
})

test('fails a timed-out command, closes the uncertain transport, and accepts a fresh idle session', { timeout: 15000 }, async t => {
  const { browser, deviceUrl } = await fixture(t, { commandTimeoutMs: 60 })
  await browser.receive()
  const device = await connect(t, deviceUrl)
  await init(device, browser)
  command(browser, 'start', 1)
  await device.receive()
  assert.equal((await browser.receive()).error, 'ackTimeout')
  assert.equal((await browser.receive()).deviceState, 'disconnected')
  await init(await connect(t, deviceUrl), browser)
})

test('defaults to hardware and keeps its socket connected while a browser uses demo', { timeout: 15000 }, async t => {
  const { browser, host, deviceUrl } = await fixture(t)
  assert.equal((await browser.receive()).demo, false)
  const observer = await connect(t, 'ws://' + host + '/live', { origin: 'http://' + host })
  assert.equal((await observer.receive()).demo, false)
  browser.socket.send(JSON.stringify({ action: 'setDemo', requestId: 90, enabled: true }))
  async function until(predicate) {
    while (true) {
      const message = await browser.receive()
      if (predicate(message)) return message
    }
  }
  const demo = await until(message => message.demo && message.deviceState === 'streaming')
  assert.equal(demo.sensorModel, 'IMU 데모')
  assert.equal((await until(message => message.type === 'sample')).demo, true)

  const device = await connect(t, deviceUrl)
  assert.equal((await observer.receive()).deviceState, 'handshake')
  device.socket.send(Buffer.from([1, 2, 3, 73, 77, 85, 2, 6, ...Buffer.from('BMI088')]))
  assert.deepEqual(await device.receive(), Buffer.of(2, 2))
  assert.equal((await observer.receive()).sensorBus, 'I2C')

  browser.socket.send(JSON.stringify({ action: 'setDemo', requestId: 91, enabled: false }))
  const real = await until(message => message.demo === false && message.deviceState === 'idle')
  assert.equal(real.deviceName, 'IMU')
  assert.equal(real.sensorModel, 'BMI088')
  assert.equal(real.protocolVersion, 2)
  command(browser, 'start', 92)
  const start = await device.receive()
  assert.equal(start[1], 5)
  reply(device, start)
  assert.equal((await until(message => message.requestId === 92)).success, true)
})

test('registers monitor capabilities, reports diagnostics, calibrates and translates device time', { timeout: 15000 }, async t => {
  const { browser, deviceUrl } = await fixture(t)
  await browser.receive()
  const device = await connect(t, deviceUrl)
  assert.equal((await browser.receive()).deviceState, 'handshake')
  device.socket.send(Buffer.of(1, 2, 3, 73, 77, 85, 1, 6, 66, 77, 73, 48, 56, 56))
  assert.deepEqual(await device.receive(), Buffer.of(2, 2))
  assert.equal((await browser.receive()).capabilities, null)

  const calibrate = (requestId, calibrationAction) =>
    browser.socket.send(JSON.stringify({ type: 'command', action: 'calibrate', requestId, calibrationAction }))
  calibrate(1, 0)
  assert.equal((await browser.receive()).error, 'unsupported')
  device.socket.send(Buffer.of(0x28, 1, 0x0f))
  assert.deepEqual((await browser.receive()).capabilities, ['heartbeat', 'diagnostics', 'clockSync', 'calibration'])

  const probe = await device.receive()
  assert.deepEqual(probe.subarray(0, 2), Buffer.of(0x12, 1))
  const clockReply = Buffer.alloc(22)
  clockReply.set([0x22, 1])
  clockReply.writeUInt32LE((probe.readUInt32LE(2) + 1) >>> 0, 2)
  clockReply.writeBigUInt64LE(1_000_000n, 6)
  clockReply.writeBigUInt64LE(1_000_000n, 14)
  device.socket.send(clockReply)
  clockReply.writeUInt32LE(probe.readUInt32LE(2), 2)
  device.socket.send(clockReply)
  const clock = (await browser.receive()).clockSync
  assert.ok(clock.rttUs >= 0 && clock.rttUs <= 250_000)
  assert.ok(Math.abs(clock.offsetUs + 1_000_000 - Date.now() * 1000) < 1_000_000)

  const heartbeat = Buffer.alloc(47)
  heartbeat.set([0x20, 1, 4, 0xc4])
  heartbeat.writeUInt16LE(201, 4)
  heartbeat.writeUInt32LE(3, 10)
  heartbeat.writeBigUInt64LE(3210n, 14)
  heartbeat.writeUInt32LE(100_000, 22)
  heartbeat[42] = 4
  heartbeat.writeUInt32LE(500, 43)
  device.socket.send(heartbeat.subarray(0, 46))
  device.socket.send(heartbeat)
  const state = await browser.receive()
  assert.equal(state.diagnostics.phase, 'connected')
  assert.equal(state.diagnostics.rssiDbm, -60)
  assert.equal(state.diagnostics.wifiReason, 201)
  assert.equal(state.diagnostics.reconnects, 3)
  assert.equal(state.diagnostics.freeHeap, 100_000)
  assert.equal(state.diagnostics.lastLinkError, 'wifiLost')
  assert.equal(state.diagnostics.lastBackoffMs, 500)
  assert.equal(state.diagnostics.receiverGaps, 0)

  calibrate(2, 9)
  assert.equal((await browser.receive()).error, 'invalidRequest')
  calibrate(3, 1)
  const request = await device.receive()
  assert.deepEqual(request, Buffer.of(0x10, 0x50, 0, 1))
  reply(device, request)
  assert.equal((await browser.receive()).success, true)
  device.socket.send(Buffer.of(0x29, 1, 1, 1, 0, 0, 42, 0, 100, 0, 0))
  assert.deepEqual((await browser.receive()).calibration,
    { state: 1, action: 1, facesMask: 0, flags: 0, samples: 42, targetSamples: 100, error: 0 })

  command(browser, 'start', 4)
  const start = await device.receive()
  reply(device, start)
  assert.equal((await browser.receive()).deviceState, 'streaming')
  assert.equal((await browser.receive()).success, true)

  const sample = Buffer.alloc(57)
  sample[0] = 0x23
  sample.writeBigUInt64LE(1_234_567n, 5)
  sample.writeBigUInt64LE(289n, 13)
  sample.writeBigUInt64LE(290n, 21)
  for (const sequence of [0, 2]) {
    sample.writeUInt32LE(sequence, 1)
    device.socket.send(sample)
    const message = await browser.receive()
    assert.equal(message.readTimeUs, '1234567')
    assert.equal(message.accDrdyUs, '289')
    assert.equal(message.hostTimeUs, String(clock.offsetUs + 1_234_567))
  }
  device.socket.send(heartbeat)
  assert.equal((await browser.receive()).diagnostics.receiverGaps, 1)
  device.socket.close()
  const disconnected = await browser.receive()
  assert.equal(disconnected.clockSync, null)
  assert.equal(disconnected.capabilities, null)
})
