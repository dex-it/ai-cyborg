import type { Register } from 'claude-code'

// Сервер Cyborg этой сессии и её токен лежат в её --mcp-config; без него мод молчит.
type Server = { url: string; headers: Record<string, string> }

const PAUSE_MS = 5_000
const ALIVE_MS = 1_000

type Current = { id: string; stop: AbortController; checkAt: number; checking: boolean }

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const file = await $.env.get('CYBORG_MCP')
    const server = file ? await $.fs.read(file).then((t) => (JSON.parse(String(t)) as { mcpServers?: Record<string, Server> }).mcpServers?.cyborg, () => undefined) : undefined
    if (!server) return next(e)
    const base = server.url.replace(/\/mcp$/, '/side')
    const headers = { ...server.headers, 'Content-Type': 'application/json' }
    let busy = false
    let pauseUntil = 0
    let current: Current | null = null
    // Окно сняло вопрос - сервер отвечает 410, форк прерывается; другой ответ (и старый сервер без маршрута) форк не трогает.
    const watch = async (c: Current, now: number): Promise<void> => {
      if (c.checking || now < c.checkAt) return
      c.checking = true
      try {
        const r = await $.http.fetch(base + '/alive', { method: 'POST', headers, body: JSON.stringify({ id: c.id }) })
        if (r.status === 410) c.stop.abort()
      } catch {
        // Связь пропала: форк доживёт до ответа, сервер его не примет.
      } finally {
        c.checking = false
        c.checkAt = (await $.clock.now()) + ALIVE_MS
      }
    }
    // Такты не ждут друг друга: пока идёт форк, следующие проверяют, нужен ли ещё ответ.
    $.clock.every(250, async () => {
      const now = await $.clock.now()
      if (current) return watch(current, now)
      if (busy || now < pauseUntil) return
      busy = true
      try {
        const asked = await $.http.fetch(base + '/next', { method: 'POST', headers, body: '{}' })
        if (asked.status === 204) return
        if (asked.status !== 200) {
          pauseUntil = now + PAUSE_MS
          return
        }
        const ask = JSON.parse(asked.text) as { id: string; prompt: string }
        const t0 = await $.clock.now()
        const stop = new AbortController()
        current = { id: ask.id, stop, checkAt: t0 + ALIVE_MS, checking: false }
        // Без effort: на модели без уровня на сообщение другой уровень записал бы весь разговор в кэш заново.
        const result = await $.model.fork({ prompt: ask.prompt }, { signal: stop.signal })
        current = null
        if (stop.signal.aborted) return
        const ms = (await $.clock.now()) - t0
        await $.http.fetch(base + '/answer', { method: 'POST', headers, body: JSON.stringify({ ...result, id: ask.id, ms }) })
      } catch {
        pauseUntil = (await $.clock.now()) + PAUSE_MS
      } finally {
        current = null
        busy = false
      }
    })
    return next(e)
  })
}
