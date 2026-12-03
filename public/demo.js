export function demoAxes(seconds) {
  return [
    0.7 * Math.sin(2 * seconds), 0.35 * Math.sin(3.7 * seconds), 1 + 0.15 * Math.cos(4 * seconds),
    95 * Math.sin(2.1 * seconds), 48 * Math.sin(3.5 * seconds - 0.8), 65 * Math.cos(3.8 * seconds),
  ]
}

export function createBrowserDemo(publish) {
  const defaultPeriod = 100
  let enabled = false
  let periodMs = defaultPeriod
  let sessionId = 0
  let sampleSeq = 0
  let startedAt = 0
  let timer = null

  function publishState() {
    publish({
      type: 'state', demo: enabled, sessionId, periodMs: enabled ? periodMs : null,
      deviceState: enabled ? (timer === null ? 'idle' : 'streaming') : 'disconnected',
      deviceName: enabled ? '모의 장치' : null,
      sensorModel: enabled ? 'IMU 데모' : null,
      protocolVersion: enabled ? 2 : null,
    })
  }

  function tick() {
    const time = Math.floor((performance.now() - startedAt) * 1000) + 3000
    const axes = demoAxes(time / 1e6)
    publish({
      type: 'sample', demo: true, sessionId, sampleSeq: sampleSeq++,
      readTimeUs: String(time), accDrdyUs: String(time - 150), gyroDrdyUs: String(time - 2200),
      bmiTicks: Math.floor(time * 32 / 1250) % 0x1000000,
      accG: axes.slice(0, 3), gyroDegS: axes.slice(3),
    })
  }

  function stop() {
    clearInterval(timer)
    timer = null
  }

  function start() {
    stop()
    timer = setInterval(tick, periodMs)
    publishState()
    tick()
  }

  function beginSession() {
    sessionId++
    sampleSeq = 0
    startedAt = performance.now()
    periodMs = defaultPeriod
  }

  function command({ action, requestId, enabled: requested, periodMs: requestedPeriod }) {
    let error
    if (action === 'setDemo' && typeof requested === 'boolean') {
      enabled = requested
      if (enabled) {
        beginSession()
        start()
      } else {
        stop()
        publishState()
      }
    } else if (!enabled) {
      error = 'deviceUnavailable'
    } else if (action === 'start' && timer === null) {
      start()
    } else if (action === 'stop' && timer !== null) {
      stop()
      publishState()
    } else if (action === 'setPeriod' && Number.isInteger(requestedPeriod) && requestedPeriod >= 50 && requestedPeriod <= 1000) {
      periodMs = requestedPeriod
      if (timer === null) publishState()
      else start()
    } else if (action === 'reboot') {
      stop()
      beginSession()
      publishState()
    } else {
      error = 'invalidState'
    }
    publish({ type: 'result', action, requestId, success: !error, ...(error && { error }) })
  }

  return {
    send(message) {
      queueMicrotask(() => command(message))
      return true
    },
  }
}
