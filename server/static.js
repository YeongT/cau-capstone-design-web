import { readFileSync } from 'node:fs'

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/404.html', ['404.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/charts.js', ['charts.js', 'text/javascript; charset=utf-8']],
  ['/connection.js', ['connection.js', 'text/javascript; charset=utf-8']],
  ['/demo.js', ['demo.js', 'text/javascript; charset=utf-8']],
  ['/timeline.js', ['timeline.js', 'text/javascript; charset=utf-8']],
  ['/serial.js', ['serial.js', 'text/javascript; charset=utf-8']],
  ['/settings.js', ['settings.js', 'text/javascript; charset=utf-8']],
  ['/device-tools.js', ['device-tools.js', 'text/javascript; charset=utf-8']],
])

export function createStaticHandler() {
  const files = new Map([...assets].map(([path, [file, contentType]]) => [
    path, { contentType, content: readFileSync(new URL('../public/' + file, import.meta.url)) },
  ]))

  return (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }

    const path = request.url.split('?', 1)[0]
    if (path === '/favicon.ico') {
      response.writeHead(204).end()
      return
    }
    const asset = files.get(path)
    const { contentType, content } = asset ?? files.get('/404.html')
    response.writeHead(asset ? 200 : 404, { 'Content-Type': contentType, 'Content-Length': content.length })
    response.end(request.method === 'HEAD' ? undefined : content)
  }
}
