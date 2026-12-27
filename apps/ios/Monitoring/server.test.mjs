import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registrations, monitor } from './server.mjs'

test('only the paired device can update or remove its token', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ownshell-monitor-'))
  const file = join(dir, 'device')
  const secret = randomBytes(32).toString('hex')
  const { server, current } = registrations(file, secret)
  t.after(() => { server.close(); rmSync(dir, { recursive:true }) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const device = { id:randomUUID(), token:randomBytes(32).toString('hex') }
  async function send(method, data, key = secret) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/v1/device', {
      method, body:JSON.stringify(data), headers:{ authorization:'Bearer ' + key, 'content-type':'application/json' }
    })
    return response.status
  }
  assert.equal(await send('PUT', device, 'wrong'), 401)
  assert.equal(await send('PUT', { ...device, token:'invalid' }), 400)
  assert.equal(await send('PUT', device), 204)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(registrations(file, secret).current(), device)
  assert.equal(await send('PUT', { ...device, id:randomUUID() }), 409)
  const refreshed = { ...device, token:randomBytes(32).toString('hex') }
  assert.equal(await send('PUT', refreshed), 204)
  assert.equal(await send('DELETE', { id:randomUUID() }), 409)
  assert.deepEqual(current(), refreshed)
  assert.equal(await send('DELETE', { id:device.id }), 204)
  assert.equal(current(), null)
})

test('three consecutive failures alert once and successful recovery clears the incident', async () => {
  const events = []
  const checks = [false,false,true,false,false,false,false,true,true]
  const tick = monitor(async () => checks.shift(), async ok => events.push(ok))
  while (checks.length) await tick()
  assert.deepEqual(events, [false,true])
})

test('a failed delivery retries while the endpoint remains down', async () => {
  let attempts = 0
  const tick = monitor(async () => false, async () => {
    if (++attempts === 1) throw new Error('delivery unavailable')
  })
  await tick()
  await tick()
  await assert.rejects(tick, /delivery unavailable/)
  await tick()
  await tick()
  assert.equal(attempts, 2)
})
