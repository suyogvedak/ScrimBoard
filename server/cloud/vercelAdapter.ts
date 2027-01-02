import type { IncomingMessage, ServerResponse } from 'node:http'
type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
export function createVercelHandler(load: () => Promise<{ handle: Handler }>, origin: () => string) {
    return async (req: IncomingMessage, res: ServerResponse) => {
        try {
            const base = origin()
            if (!base) throw Error('No cloud origin')
            if (!req.url?.startsWith('/') || req.url.startsWith('//')) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid path.' })); return }
            const url = new URL(req.url, base)
            const route = url.searchParams.get('__scrim_route')
            if (url.pathname === '/api/index' || url.pathname === '/api') {
                if (!route || !/^[a-zA-Z0-9-]+(?:\/[a-zA-Z0-9-]+)*$/.test(route)) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found.' })); return }
                url.pathname = '/api/' + route
            }
            url.searchParams.delete('__scrim_route')
            req.url = url.pathname + url.search
            const app = await load()
            await app.handle(req, res)
        } catch {
            if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
            if (!res.writableEnded) res.end(JSON.stringify({ error: 'Cloud service could not start. Check deployment configuration.' }))
        }
    }
}
