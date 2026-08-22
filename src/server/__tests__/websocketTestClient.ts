type BunWebSocketConstructor = typeof WebSocket & {
  new (url: string | URL, options: Bun.WebSocketOptions): WebSocket
}

/** Create a Bun WebSocket client with the Origin header a browser would send. */
export function createBrowserWebSocket(url: string): WebSocket {
  const parsed = new URL(url)
  const originProtocol = parsed.protocol === 'wss:' ? 'https:' : 'http:'
  const Constructor = WebSocket as BunWebSocketConstructor
  return new Constructor(url, {
    headers: { Origin: `${originProtocol}//${parsed.host}` },
  })
}
