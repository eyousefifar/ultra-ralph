import { spawn } from 'node:child_process'
import path from 'node:path'

function startFixture(): Promise<{ port: number; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [path.resolve('scripts/local-embed.mjs'), '--fixture', '--port', '0'], {
    cwd: path.resolve('.'),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('fixture embed server did not start')), 10_000)
    child.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      const match = buf.match(/embed ready 127\.0\.0\.1:(\d+)/)
      if (!match) return
      clearTimeout(timer)
      resolve({
        port: Number(match[1]),
        stop: () =>
          new Promise((done) => {
            child.once('exit', () => done())
            child.kill('SIGTERM')
          }),
      })
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`fixture embed server exited ${code}: ${buf}`))
    })
  })
}

describe('local embed fixture', () => {
  it('serves a deterministic 384-d vector without a model download', async () => {
    const server = await startFixture()
    try {
      const models = await fetch(`http://127.0.0.1:${server.port}/v1/models`)
      expect(models.ok).toBe(true)
      const embedded = await fetch(`http://127.0.0.1:${server.port}/v1/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'fixture', input: 'x' }),
      })
      const body = (await embedded.json()) as { data: Array<{ embedding: number[] }> }
      expect(body.data[0]?.embedding).toHaveLength(384)
      const again = await fetch(`http://127.0.0.1:${server.port}/v1/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'fixture', input: 'x' }),
      })
      const second = (await again.json()) as { data: Array<{ embedding: number[] }> }
      expect(second.data[0]?.embedding).toEqual(body.data[0]?.embedding)
    } finally {
      await server.stop()
    }
  })
})
