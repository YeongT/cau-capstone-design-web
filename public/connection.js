const RETRY_INITIAL_MS = 750
const RETRY_LIMIT_MS = 5000
const CONNECT_DEADLINE_MS = 5000
const LIVE_DEADLINE_MS = 35000

export function connectLive(onConnection, onMessage) {
  const url = new URL('/live', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  let socket
  let nextDelay = RETRY_INITIAL_MS

  function connect() {
    const peer = new WebSocket(url)
    socket = peer
    let deadline = setTimeout(() => reconnect(), CONNECT_DEADLINE_MS)

    function renewDeadline() {
      clearTimeout(deadline)
      deadline = setTimeout(() => reconnect(), LIVE_DEADLINE_MS)
    }

    function reconnect() {
      if (socket !== peer) return
      socket = undefined
      clearTimeout(deadline)
      peer.close()
      onConnection(false)
      setTimeout(connect, nextDelay)
      nextDelay = Math.min(nextDelay * 2, RETRY_LIMIT_MS)
    }

    peer.addEventListener('open', () => {
      if (socket !== peer) return
      renewDeadline()
      nextDelay = RETRY_INITIAL_MS
      onConnection(true)
    })
    peer.addEventListener('message', event => {
      if (socket !== peer || typeof event.data !== 'string') return
      renewDeadline()
      try {
        const message = JSON.parse(event.data)
        if (message.type !== 'heartbeat') onMessage(message)
      } catch (error) {
        console.error(error)
      }
    })
    peer.addEventListener('close', reconnect)
    peer.addEventListener('error', reconnect)
  }

  connect()

  return {
    send(message) {
      if (socket?.readyState !== WebSocket.OPEN) return false
      socket.send(JSON.stringify(message))
      return true
    },
  }
}
