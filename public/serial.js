const MAX_LINE_LENGTH = 512
const MAX_TIMESTAMP = (1n << 64n) - 1n
const NUMBER = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?'
const AXES = 'X=(' + NUMBER + ') Y=(' + NUMBER + ') Z=(' + NUMBER + ')'
const SAMPLE = new RegExp('^t_us=(\\d{1,20}) \\| ACC \\[g\\] ' + AXES +
  ' \\| GYRO \\[deg/s\\] ' + AXES + ' \\| bmi_ticks=(\\d{1,8}) acc_drdy_us=(\\d{1,20}|NA) gyro_drdy_us=(\\d{1,20}|NA)$')
const IDENTITY = /(?:^| )imu: ([A-Za-z0-9_-]{1,16}) ready via (SPI|I2C)\b/

export function createUartDecoder(onLine) {
  const decoder = new TextDecoder()
  let remainder = ''
  let skipping = false
  let sequence = 0

  return function decode(bytes) {
    const lines = (remainder + decoder.decode(bytes, { stream: true })).split('\n')
    remainder = lines.pop()
    if (skipping && lines.length) {
      lines.shift()
      skipping = false
    }
    if (remainder.length > MAX_LINE_LENGTH) {
      remainder = ''
      skipping = true
    }

    const events = []
    for (const line of lines) {
      if (line.length > MAX_LINE_LENGTH) continue
      onLine?.(line.endsWith('\r') ? line.slice(0, -1) : line)
      const identity = IDENTITY.exec(line)
      if (identity) {
        events.push({ type: 'identity', sensorModel: identity[1], sensorBus: identity[2] })
        continue
      }
      const data = SAMPLE.exec(line.trimEnd())
      if (!data) continue

      const [, readTimeUs, ax, ay, az, gx, gy, gz, ticks, accelStamp, gyroStamp] = data
      const accG = [Number(ax), Number(ay), Number(az)]
      const gyroDegS = [Number(gx), Number(gy), Number(gz)]
      const bmiTicks = Number(ticks)
      const accDrdyUs = accelStamp === 'NA' ? null : accelStamp
      const gyroDrdyUs = gyroStamp === 'NA' ? null : gyroStamp
      if (bmiTicks > 0xffffff || ![...accG, ...gyroDegS].every(Number.isFinite) ||
        [readTimeUs, accDrdyUs, gyroDrdyUs].some(value => value !== null && BigInt(value) > MAX_TIMESTAMP)) continue

      events.push({
        type: 'sample', sampleSeq: sequence++, readTimeUs, accG, gyroDegS, bmiTicks,
        accDrdyUs, gyroDrdyUs,
      })
    }
    return events
  }
}

export function createSerialInput(serial, { onStatus, onSample, onIdentity, onLine }) {
  let session

  async function read(current) {
    let port
    let opened = false
    let status = 'idle'
    const decode = createUartDecoder(onLine)
    try {
      port = await serial.requestPort()
      if (current.stopping) return
      await port.open({ baudRate: 115200, flowControl: 'none' })
      opened = true
      if (current.stopping) return

      current.reader = port.readable.getReader()
      onStatus('waiting')
      let receiving = false
      while (!current.stopping) {
        const { value, done } = await current.reader.read()
        if (done || current.stopping) break
        for (const packet of decode(value)) {
          if (packet.type === 'identity') {
            onIdentity(packet)
          } else {
            if (!receiving) {
              receiving = true
              onStatus('receiving')
            }
            onSample(packet)
          }
        }
      }
      if (!current.stopping) status = 'disconnected'
    } catch (error) {
      if (!current.stopping && error?.name !== 'NotFoundError') {
        status = opened ? 'disconnected' : 'openFailed'
      }
    } finally {
      current.reader?.releaseLock()
      if (opened) {
        try {
          await port.close()
        } catch {
          if (!current.stopping) status = 'disconnected'
        }
      }
      session = undefined
      onStatus(status)
    }
  }

  return {
    available: Boolean(serial?.requestPort),
    connect() {
      if (session || !serial?.requestPort) return
      session = { stopping: false }
      onStatus('selecting')
      session.done = read(session)
      return session.done
    },
    disconnect() {
      if (!session || session.stopping) return session?.done
      session.stopping = true
      onStatus('closing')
      session.reader?.cancel().catch(() => {})
      return session.done
    },
  }
}

