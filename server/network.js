import { networkInterfaces } from 'node:os'

const REFRESH_MS = 5000
let interfaces = []
let expires = 0

export function localIpv4Networks() {
  const now = performance.now()
  if (now >= expires) {
    interfaces = Object.values(networkInterfaces()).flat().filter(entry => entry.family === 'IPv4' && !entry.internal)
    expires = now + REFRESH_MS
  }
  return interfaces
}

