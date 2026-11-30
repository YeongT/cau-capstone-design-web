import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { decodeDiagnostics } from './monitor-protocol.js'
import { localIpv4Networks } from './network.js'

const PRESENCE_MS = 6000
const APPROVAL_MS = 15000
const REJECT_MS = 15000
const MAX_DEVICES = 16
const HELLO = /^NF1 D ([0-9a-f]{12}) ([0-9a-f]{32}) ((?:[0-9a-f]{2}){1,32})$/
const STATUS = /^NF1 S ([0-9a-f]{12}) ([0-9a-f]{32}) ([0-9a-f]{8}) ([0-9a-f]{94}) ([0-9a-f]{64})$/
const UPGRADE = /^\/pair\/([0-9a-f]{12})\/([0-9a-f]{32})\/([0-9a-f]{32})\/([0-9a-f]{64})$/
const KEY = /^[0-9a-f]{64}$/
const DEVICE_ID = /^[0-9a-f]{12}$/
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function ipv4(address) {
  return address?.replace(/^::ffff:/, '')
}

function integer(address) {
  return address.split('.').reduce((result, part) => (result << 8) | Number(part), 0)
}

export function receiverAddresses(listener, sender, interfaces = localIpv4Networks()) {
  if (!listener || typeof listener === 'string') return []
  const bound = ipv4(listener.address)
  if (sender.startsWith('127.')) return ['0.0.0.0', '::', '127.0.0.1'].includes(bound)
    ? ['127.0.0.1'] : []

  const wildcard = bound === '0.0.0.0' || bound === '::'
  const senderNumber = integer(sender)
  const networks = interfaces.filter(entry => (wildcard || entry.address === bound) &&
    (senderNumber & integer(entry.netmask)) === (integer(entry.address) & integer(entry.netmask)))
  if (networks.some(entry => entry.address === sender)) return [sender]
  return [...new Set(networks.map(entry => entry.address))].slice(0, 8)
}

function parseHello(packet) {
  if (packet.length > 116) return null
  const match = HELLO.exec(packet.toString('latin1'))
  if (!match || match[0].length !== packet.length) return null
  try {
    const name = decoder.decode(Buffer.from(match[3], 'hex'))
    if (!name.trim() || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return null
    return { id: match[1], nonce: match[2], name }
  } catch {
    return null
  }
}

function signed(key, message) {
  return createHmac('sha256', key).update(message, 'ascii').digest()
}

function closeSocket(socket) {
  return new Promise(resolve => {
    try { socket.close(resolve) } catch { resolve() }
  })
}

export function createDiscovery({ server, port, publish, isBusy, report }) {
  const udp = createSocket({ type: 'udp4', reuseAddr: true })
  const replies = new Map()
  const present = new Map()
  const known = new Map()
  let status = 'starting'
  let boundPort = null
  let closed = false

  function snapshot() {
    const devices = [...present.values()]
      .filter(record => !record.rejectedUntil && !known.has(record.id))
      .map(({ id, name, address, phase }) => ({ id, name, address, status: phase }))
    return { type: 'pairing', status, port: boundPort, devices }
  }

  function refresh() {
    publish(snapshot())
  }

  function replySocket(address) {
    const existing = replies.get(address)
    if (existing) return existing.ready

    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    const ready = new Promise(resolve => {
      socket.on('message', receivePacket)
      socket.once('listening', () => resolve(socket))
      socket.on('error', () => {
        if (replies.get(address)?.socket === socket) replies.delete(address)
        resolve(null)
        closeSocket(socket)
      })
      socket.bind(boundPort, address)
    })
    replies.set(address, { socket, ready })
    return ready
  }

  function sendApproval(record) {
    const ticket = record.ticket
    if (!ticket || status !== 'listening') return
    for (const [address, endpoint] of ticket.endpoints) {
      // The ESP32 checks the signed receiver IP against the datagram's source.
      replySocket(address).then(socket => {
        if (!socket || closed || present.get(record.id) !== record || record.ticket !== ticket
          || performance.now() >= ticket.deadline) return
        try { socket.send(endpoint.message, record.sourcePort, record.address, () => {}) } catch {}
      })
    }
  }

  function grant(record, key, now) {
    const nonce = randomBytes(16).toString('hex')
    const endpoints = new Map(record.receivers.map(address => {
      const parts = [record.id, record.nonce, nonce, address, record.tcpPort].join(' ')
      const approval = 'NF1 A ' + parts
      return [address, {
        message: approval + ' ' + signed(key, approval).toString('hex'),
        proof: signed(key, 'NF1 W ' + parts),
      }]
    }))
    record.ticket = { nonce, key, deadline: now + APPROVAL_MS, endpoints }
    record.phase = 'approving'
    sendApproval(record)
  }

  udp.on('error', error => {
    status = 'unavailable'
    boundPort = null
    if (!closed) console.error('UDP 검색을 시작할 수 없습니다 (' + error.code + ')')
    refresh()
    try { udp.close() } catch {}
  })
  udp.on('listening', () => {
    if (closed) return
    status = 'listening'
    boundPort = udp.address().port
    refresh()
  })
  function receiveStatus(packet, source) {
    if (packet.length !== 220) return
    const text = packet.toString('latin1')
    const match = STATUS.exec(text)
    if (!match || match[0] !== text) return
    const [, id, nonce, sequenceHex, payload, signature] = match
    const approved = known.get(id)
    const sequence = Number.parseInt(sequenceHex, 16)
    if (!approved || approved.nonce !== nonce || approved.address !== source.address
      || sequence <= approved.statusSequence
      || !timingSafeEqual(signed(approved.key, text.slice(0, -65)), Buffer.from(signature, 'hex'))) return
    const diagnostics = decodeDiagnostics(Buffer.from(payload, 'hex'))
    if (!diagnostics || diagnostics.phase === 'connected') return
    approved.statusSequence = sequence
    report(id, diagnostics)
  }

  function receivePacket(packet, source) {
    if (packet.subarray(0, 6).toString('latin1') === 'NF1 S ') {
      receiveStatus(packet, source)
      return
    }
    const hello = parseHello(packet)
    if (!hello) return
    const listener = server.address()
    const receivers = receiverAddresses(listener, source.address)
    if (receivers.length === 0) return
    const receiverKey = receivers.join(',')
    const now = performance.now()
    let record = present.get(hello.id)
    if (record && record.address === source.address && record.sourcePort === source.port &&
      record.nonce === hello.nonce && record.receiverKey === receiverKey) {
      record.seen = now
      if (record.ticket && record.ticket.deadline > now && !isBusy()) sendApproval(record)
      else if (!record.ticket && known.has(record.id) && !record.rejectedUntil && !isBusy()) grant(record, known.get(record.id).key, now)
      return
    }
    if (record?.ticket?.deadline > now || record?.rejectedUntil > now) return
    if (!record && present.size >= MAX_DEVICES) return

    record = { ...hello, seen: now, address: source.address, sourcePort: source.port,
      receivers, receiverKey, tcpPort: listener.port, phase: 'pending' }
    present.set(hello.id, record)
    if (known.has(hello.id) && !isBusy()) grant(record, known.get(hello.id).key, now)
    refresh()
  }
  udp.on('message', receivePacket)

  const sweep = setInterval(() => {
    const now = performance.now()
    let changed = false
    for (const [id, record] of present) {
      if (now - record.seen > PRESENCE_MS) {
        present.delete(id)
        changed = true
      } else if (record.ticket && now >= record.ticket.deadline) {
        delete record.ticket
        if (known.delete(id)) record.phase = 'pending'
        else record.phase = 'failed'
        changed = true
      } else if (record.rejectedUntil && now >= record.rejectedUntil) {
        delete record.rejectedUntil
        changed = true
      }
    }
    if (changed) refresh()
    const activeAddresses = new Set(['127.0.0.1', ...localIpv4Networks().map(entry => entry.address)])
    for (const [address, reply] of replies) {
      if (!activeAddresses.has(address)) {
        replies.delete(address)
        closeSocket(reply.socket)
      }
    }
  }, 500).unref()

  udp.bind(port, '0.0.0.0')

  return {
    snapshot,
    command({ action, deviceId, key }) {
      if (typeof deviceId !== 'string' || deviceId.length !== 12 || !DEVICE_ID.test(deviceId) ||
        (action === 'approvePairing' && (typeof key !== 'string' || !KEY.test(key) || key.length !== 64))) return 'invalidRequest'
      const record = present.get(deviceId)
      const now = performance.now()
      if (!record || status !== 'listening' || record.rejectedUntil || now - record.seen > PRESENCE_MS) return 'deviceUnavailable'

      if (action === 'denyPairing') {
        delete record.ticket
        known.delete(deviceId)
        record.phase = 'pending'
        record.rejectedUntil = now + REJECT_MS
      } else {
        if (isBusy()) return 'busy'
        grant(record, Buffer.from(key, 'hex'), now)
      }
      refresh()
      return null
    },
    consume(request) {
      const match = UPGRADE.exec(request.url)
      if (!match || match[0] !== request.url) return false
      const [, id, nonce, receiverNonce, proof] = match
      const record = present.get(id)
      const ticket = record?.ticket
      const endpoint = ticket?.endpoints.get(ipv4(request.socket.localAddress))
      const now = performance.now()
      if (!endpoint || now >= ticket.deadline || now - record.seen > PRESENCE_MS ||
        record.address !== ipv4(request.socket.remoteAddress) || record.nonce !== nonce ||
        ticket.nonce !== receiverNonce || !timingSafeEqual(endpoint.proof, Buffer.from(proof, 'hex'))) return false

      known.delete(id)
      if (known.size >= MAX_DEVICES) known.delete(known.keys().next().value)
      known.set(id, { key: ticket.key, nonce: ticket.nonce, address: record.address, statusSequence: -1 })
      present.delete(id)
      refresh()
      return { id }
    },
    close() {
      closed = true
      status = 'unavailable'
      clearInterval(sweep)
      known.clear()
      present.clear()
      const sockets = [...replies.values()].map(reply => reply.socket)
      replies.clear()
      return Promise.all([udp, ...sockets].map(closeSocket))
    },
  }
}
