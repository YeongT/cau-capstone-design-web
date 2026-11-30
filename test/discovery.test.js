import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { networkInterfaces } from 'node:os'
import test from 'node:test'
import WebSocket from 'ws'
import { createDashboard } from '../server/dashboard.js'
import { receiverAddresses } from '../server/discovery.js'

test('selects every local IPv4 on the device subnet and honors a bound TCP interface', () => {
  const interfaces = ['172.20.50.10', '172.20.50.11', '172.20.50.12', '100.95.189.21']
    .map(address => ({ address, netmask: '255.255.255.0' }))
  assert.deepEqual(receiverAddresses({ address: '0.0.0.0' }, '172.20.50.21', interfaces),
    ['172.20.50.10', '172.20.50.11', '172.20.50.12'])
  assert.deepEqual(receiverAddresses({ address: '172.20.50.11' }, '172.20.50.21', interfaces), ['172.20.50.11'])
  assert.deepEqual(receiverAddresses({ address: '172.20.50.11' }, '172.20.12.21', interfaces), [])
  assert.deepEqual(receiverAddresses({ address: '0.0.0.0' }, '172.20.50.12', interfaces), ['172.20.50.12'])
})

function receiveMatching(socket, predicate) {
  return new Promise(resolve => {
    socket.on('message', function match(data, binary) {
      const message = binary ? data : JSON.parse(data)
      if (!predicate(message)) return
      socket.off('message', match)
      resolve(message)
    })
  })
}

function denied(url, status) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    socket.on('error', reject)
    socket.on('open', () => {
      socket.terminate()
      reject(new Error('An unapproved connection was accepted'))
    })
    socket.on('unexpected-response', (_, response) => {
      response.resume()
      if (response.statusCode !== status) reject(new Error('Unexpected status ' + response.statusCode))
      else resolve()
    })
  })
}

test('UDP discovery needs approval and a matching single-use WebSocket proof', { timeout: 15000 }, async t => {
  const interfaces = Object.values(networkInterfaces()).flat()
  const lan = interfaces.find(entry => entry.family === 'IPv4' && !entry.internal && !entry.cidr?.endsWith('/32'))?.address
    ?? '127.0.0.1'
  const app = createDashboard({ discoveryPort: 0 })
  t.after(() => app.close())
  await new Promise(resolve => app.server.listen(0, '0.0.0.0', resolve))
  const origin = 'http://127.0.0.1:' + app.server.address().port
  const ws = 'ws://' + lan + ':' + app.server.address().port
  const ui = new WebSocket(origin.replace('http', 'ws') + '/live', { origin })
  t.after(() => ui.terminate())
  const listening = await receiveMatching(ui, message => message.type === 'pairing' && message.status === 'listening')
  await denied(ws + '/imu', 401)

  const id = 'aabbccddeeff'
  const nonce = '01'.repeat(16)
  const key = 'a4'.repeat(32)
  const sensor = createSocket('udp4')
  t.after(() => sensor.close())
  await new Promise(resolve => sensor.bind(0, lan, resolve))
  const request = receiveMatching(ui, message => message.type === 'pairing' && message.devices.some(device => device.id === id && device.status === 'pending'))
  sensor.send('NF1 D ' + id + ' ' + nonce + ' ' + Buffer.from('팔뚝 IMU').toString('hex'), listening.port, lan)
  assert.equal((await request).devices[0].name, '팔뚝 IMU')

  const response = once(sensor, 'message')
  const confirmation = receiveMatching(ui, message => message.type === 'result' && message.requestId === 30)
  ui.send(JSON.stringify({ action: 'approvePairing', requestId: 30, deviceId: id, key }))
  assert.equal((await confirmation).success, true)
  const [accepted, info] = await response
  assert.equal(info.port, listening.port)
  assert.equal(info.address, lan)
  const [magic, type, actualId, actualNonce, receiverNonce, ip, port, signature] = accepted.toString().split(' ')
  assert.deepEqual([magic, type, actualId, actualNonce, ip, port],
    ['NF1', 'A', id, nonce, lan, String(app.server.address().port)])
  const mac = kind => createHmac('sha256', Buffer.from(key, 'hex'))
    .update(['NF1', kind, id, nonce, receiverNonce, ip, port].join(' ')).digest('hex')
  assert.equal(signature, mac('A'))

  const prefix = ws + '/pair/' + [id, nonce, receiverNonce].join('/') + '/'
  await denied(prefix + '0'.repeat(64), 401)
  const live = new WebSocket(prefix + mac('W'))
  t.after(() => live.terminate())
  await once(live, 'open')
  const ack = receiveMatching(live, Buffer.isBuffer)
  live.send(Buffer.from([1, 1, 3, 73, 77, 85]))
  assert.deepEqual(await ack, Buffer.from([2, 1]))
  const gone = receiveMatching(ui, message => message.type === 'state' && message.deviceState === 'disconnected')
  live.close()
  await gone
  await denied(prefix + mac('W'), 401)

  function statusReport(sequence, retry, valid = true) {
    const status = Buffer.alloc(47)
    status.set([0x20, 1, 5, 0x80])
    status.writeUInt32LE(retry, 6)
    const body = ['NF1', 'S', id, receiverNonce, sequence.toString(16).padStart(8, '0'),
      status.toString('hex')].join(' ')
    const signature = valid
      ? createHmac('sha256', Buffer.from(key, 'hex')).update(body).digest('hex')
      : '0'.repeat(64)
    sensor.send(body + ' ' + signature, listening.port, lan)
  }
  const firstStatus = receiveMatching(ui, message => message.diagnostics?.retryMs === 950)
  statusReport(2, 950)
  assert.equal((await firstStatus).diagnostics.phase, 'backoff')

  const early = receiveMatching(ui, message => [777, 999].includes(message.diagnostics?.retryMs))
  statusReport(1, 999)
  statusReport(3, 777, false)
  assert.equal(await Promise.race([early, delay(100, null)]), null)

  const nextNonce = '02'.repeat(16)
  const next = once(sensor, 'message')
  sensor.send('NF1 D ' + id + ' ' + nextNonce + ' 494d55', listening.port, lan)
  assert.match((await next)[0].toString(), new RegExp('^NF1 A ' + id + ' ' + nextNonce + ' '))
})
