import { createServer } from 'node:http'
import { createTargetController } from './controller.mjs'

export async function serveTarget(config,{port = 0,beforeReply} = {}) {
  const controller = createTargetController(config)
  const server = createServer(async (req,res) => {
    const send = (status,value) => {
      if (!res.destroyed) res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(value))
    }
    const reject = (status,code) => send(status,{status,code})
    if (req.headers.origin || req.headers.referer ||
        Object.keys(req.headers).some(key=>key.startsWith('sec-fetch-'))) return reject(403,'transport-denied')
    if (req.method === 'GET' && req.url === '/v1/control/info') {
      return send(200,{protocol:'farlantern-signed-control/v1',target:config.target,epoch:controller.epoch})
    }
    if (req.method !== 'POST' || req.url !== '/v1/control/operation' ||
        req.headers['content-type'] !== 'application/json') return reject(404,'target-unsupported')
    let envelope
    try {
      const parts = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 4096) return reject(413,'request-too-large')
        parts.push(chunk)
      }
      envelope = JSON.parse(Buffer.concat(parts).toString('utf8'))
    } catch { return reject(400,'invalid-request') }
    try {
      const outcome = await controller.dispatch(envelope)
      if (await beforeReply?.(envelope,outcome,req.socket)) return
      send(outcome.status,outcome)
    } catch { reject(503,'manual-recovery-required') }
  })
  server.requestTimeout = 5000
  server.headersTimeout = 4000
  await new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(port,'127.0.0.1',resolve)
  })
  return { controller,url:'http://127.0.0.1:'+server.address().port,
    async close() { await new Promise(resolve => { server.close(resolve); server.closeAllConnections() }) } }
}
