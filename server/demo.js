import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'
import { createDevice } from './device.js'
import { COMMAND_ID, DEFAULT_PERIOD_MS, SAMPLE_BYTES } from './protocol.js'

const name = Buffer.from('모의 장치')
const model = Buffer.from('IMU 데모')
const INIT = Buffer.concat([Buffer.of(1, 2, name.length), name, Buffer.of(0, model.length), model])

export function createDemo(options) {
  let peer
  let reconnectTimer
  const device = createDevice(options)

  function connect() {
    peer = new EventEmitter()
    peer.readyState = WebSocket.OPEN
    const clock = process.hrtime.bigint()
    let period = DEFAULT_PERIOD_MS
    let sequence = 0
    let stream

    function publish() {
      const time = (process.hrtime.bigint() - clock) / 1000n + 3000n
      const seconds = Number(time) / 1e6
      const sample = Buffer.alloc(SAMPLE_BYTES)
      sample[0] = 0x23
      sample.writeUInt32LE(sequence++ >>> 0, 1)
      sample.writeBigUInt64LE(time, 5)
      sample.writeBigUInt64LE(time - 150n, 13)
      sample.writeBigUInt64LE(time - 2200n, 21)
      sample.writeUInt32LE(Number(time * 32n / 1250n % 0x1000000n), 29)
      const motion = [
        0.7 * Math.sin(2 * seconds), 0.35 * Math.sin(3.7 * seconds), 1 + 0.15 * Math.cos(4 * seconds),
        95 * Math.sin(2.1 * seconds), 48 * Math.sin(3.5 * seconds - 0.8), 65 * Math.cos(3.8 * seconds),
      ]
      motion.forEach((value, axis) => sample.writeFloatLE(value, 33 + axis * 4))
      socket.emit('message', sample, true)
    }

    const socket = peer
    socket.terminate = () => {
      if (socket.readyState !== WebSocket.OPEN) return
      socket.readyState = WebSocket.CLOSED
      clearInterval(stream)
      socket.emit('close')
    }
    socket.send = (frame, callback) => {
      if (frame[0] !== 0x10) return
      const id = frame[1]
      queueMicrotask(() => {
        if (socket.readyState !== WebSocket.OPEN) return
        callback?.()
        socket.emit('message', Buffer.of(0x11, id, frame[2], 0), true)
        if (id === COMMAND_ID.start) {
          publish()
          stream = setInterval(publish, period)
        } else if (id === COMMAND_ID.stop) {
          clearInterval(stream)
          stream = undefined
        } else if (id === COMMAND_ID.setPeriod) {
          period = frame.readUInt16LE(3)
          if (stream) {
            clearInterval(stream)
            stream = setInterval(publish, period)
          }
        } else if (id === COMMAND_ID.reboot) {
          socket.terminate()
          reconnectTimer = setTimeout(connect, 700)
        }
      })
    }

    device.attach(socket)
    socket.emit('message', INIT, true)
  }

  return {
    start() {
      connect()
      device.command(null, Buffer.from('{"action":"start","requestId":1}'), false)
    },
    command: device.command,
    snapshot: device.snapshot,
    close() {
      clearTimeout(reconnectTimer)
      device.close()
      peer?.terminate()
    },
  }
}

