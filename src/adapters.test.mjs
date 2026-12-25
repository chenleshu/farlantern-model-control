import { createServer } from 'node:http'
import { once } from 'node:events'
import { assert, test } from 'orca/testing'
import { createProbe, get } from './adapters.ts'

test('read-only adapter contract, queue gauges and counter reset', async () => {
  let counter = 20
  let health = 200
  let metricAuth = false
  const fixtures = {
    '/api/tags': { models: [{ name: 'Demo Local' }, { name: 'Demo:cloud', remote_model: 'Demo Remote' }] },
    '/api/ps': { models: [{ name: 'Demo Local', size_vram: 1000 }] },
    '/api/version': { version: '1.2.3' },
    '/v1/models': { data: [{ id: 'Demo Model' }] },
    '/v1/models/status': { models: [{ id: 'Demo Model', loaded: false, is_loading: true }] },
    '/api/v1/models': { models: [{ key: 'Demo LM', loaded_instances: [] }] },
    '/version': { version: '1.0.0' },
    '/engine-monitor/local/v1': { version: 1, prompt: 'fixture' },
  }
  const methods = []
  const service = createServer((req, res) => {
    methods.push(req.method ?? '')
    if (req.url === '/wait') return
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/v1/models' }).end()
    if (req.url === '/health') return res.writeHead(health).end()
    if (req.url === '/metrics') {
      if (metricAuth) return res.writeHead(401).end()
      return res.end([
        'llamacpp:requests_processing 0', 'llamacpp:requests_deferred 0', 'llamacpp:tokens_predicted_total ' + counter,
        'vllm:num_requests_running{model_name="demo"} 1', 'vllm:num_requests_waiting{model_name="demo"} 0',
        'vllm:generation_tokens_total{model_name="demo"} ' + counter,
        'sglang:num_running_reqs{worker="a"} 0', 'sglang:num_queue_reqs{worker="a"} 3',
        'sglang:generation_tokens_total{worker="a"} ' + counter,
      ].join('\n'))
    }
    const data = fixtures[req.url ?? '']
    if (!data) return res.writeHead(404).end()
    res.end(JSON.stringify(data))
  }).listen(0, '127.0.0.1')
  await once(service, 'listening')
  const address = service.address()
  if (!address || typeof address === 'string') throw new Error('no test address')
  const url = 'http://127.0.0.1:' + address.port
  const signal = new AbortController().signal
  const probe = adapter => createProbe({ id: 'demo', name: 'Demo', adapter, url })
  try {
    const cancel = new AbortController()
    const slow = get(url, '/wait', cancel.signal)
    const ollama = await probe('ollama')(signal)
    assert.equal(ollama.state, 'online')
    assert.deepEqual(ollama.installed.state === 'known' && ollama.installed.value, ['Demo Local'])
    assert.equal(ollama.queued.state, 'unsupported')
    cancel.abort()
    assert.equal((await slow).ok, false)
    assert.equal((await get(url, '/redirect', signal)).ok, false)
    const lm = await probe('lmstudio')(signal)
    assert.deepEqual(lm.loaded.state === 'known' && lm.loaded.value, [])
    assert.equal((await probe('omlx')(signal)).state, 'loading')
    assert.equal((await probe('mlx-lm')(signal)).loaded.state, 'unsupported')
    assert.equal((await probe('openai-compatible')(signal)).published.state, 'known')
    const llama = probe('llama-cpp')
    const first = await llama(signal)
    assert.equal(first.running.state === 'known' && first.running.value, 0)
    assert.equal(first.throughput.state, 'unknown')
    counter += 10
    assert.equal((await llama(signal)).throughput.state, 'known')
    counter = 1
    assert.equal((await llama(signal)).throughput.state, 'unknown')
    assert.equal((await probe('vllm')(signal)).state, 'busy')
    assert.equal((await probe('sglang')(signal)).state, 'busy')
    health = 503
    assert.equal((await llama(signal)).state, 'loading')
    health = 200
    metricAuth = true
    assert.equal((await probe('vllm')(signal)).running.state, 'auth')
    assert.equal((await probe('telemetry')(signal)).reason, 'invalid')
    assert.deepEqual([...new Set(methods)], ['GET'])
  } finally {
    service.closeAllConnections()
    service.close()
  }
})
