import { decodeClockReply, encodeClockProbe } from './monitor-protocol.js'

const INTERVAL_MS = 5000
const WINDOW_US = 30_000_000n
const MAX_RTT_US = 250_000n
const monotonicUs = () => process.hrtime.bigint() / 1000n

export function createClock(send, publish) {
  let next = 0
  let probe = null
  let timer = null
  let samples = []
  let selected = null
  let epochOffsetUs = 0n

  function measure() {
    const nonce = next
    next = (next + 1) >>> 0
    probe = { nonce, hostSendUs: monotonicUs() }
    send(encodeClockProbe(nonce))
  }

  return {
    start() {
      if (timer !== null) return
      measure()
      timer = setInterval(measure, INTERVAL_MS).unref()
    },
    receive(frame) {
      const hostReceiveUs = monotonicUs()
      const reply = decodeClockReply(frame)
      if (reply === null || reply.nonce !== probe?.nonce) return
      const { hostSendUs } = probe
      probe = null

      const rtt = (hostReceiveUs - hostSendUs) - (reply.sentUs - reply.receivedUs)
      if (rtt < 0n || rtt > MAX_RTT_US) return
      const offset = ((hostSendUs - reply.receivedUs) + (hostReceiveUs - reply.sentUs)) / 2n
      const fromEpochUs = BigInt(Date.now()) * 1000n - hostReceiveUs
      if (!Number.isSafeInteger(Number(offset + fromEpochUs))) return
      epochOffsetUs = fromEpochUs
      samples = [...samples.filter(sample => hostReceiveUs - sample.measuredAtUs <= WINDOW_US),
        { offset, rttUs: Number(rtt), measuredAtUs: hostReceiveUs }]
      selected = samples.reduce((best, sample) => sample.rttUs <= best.rttUs ? sample : best)
      publish({
        offsetUs: Number(selected.offset + epochOffsetUs), rttUs: selected.rttUs,
        syncedAtMs: Number((selected.measuredAtUs + epochOffsetUs) / 1000n),
      })
    },
    hostTime(readTimeUs) {
      return selected !== null && monotonicUs() - selected.measuredAtUs <= WINDOW_US
        ? (BigInt(readTimeUs) + selected.offset + epochOffsetUs).toString() : null
    },
    stop() {
      clearInterval(timer)
      timer = null
      probe = null
      selected = null
      samples = []
    },
  }
}
