// Optional, single-owner companion. Only the operator configures destinations.
import { createPrivateKey, randomUUID, sign, timingSafeEqual } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:http2'
import { pathToFileURL } from 'node:url'

function validId(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
}

function validToken(token) {
  return typeof token === 'string' && /^(?:[0-9a-f]{2}){16,128}$/.test(token)
}

export function registrations(file, secret) {
  if (!file) throw new Error('Missing DEVICE_FILE')
  if (!/^[\w-]{32,128}$/.test(secret ?? '')) throw new Error('Invalid registration secret')
  const expected = Buffer.from('Bearer ' + secret)
  let device
  try {
    device = JSON.parse(readFileSync(file, 'utf8'))
    if (device !== null && (!validId(device.id) || !validToken(device.token))) throw new Error('Invalid DEVICE_FILE')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  const server = createServer({ requestTimeout: 10000, headersTimeout: 8000 }, async (req, res) => {
    const finish = code => { res.writeHead(code, { 'Cache-Control': 'no-store' }); res.end() }
    if (req.url !== '/v1/device' || !['PUT', 'DELETE'].includes(req.method)) return finish(404)
    const provided = Buffer.from(req.headers.authorization ?? '')
    if (provided.length !== expected.length || !timingSafeEqual(expected, provided)) return finish(401)
    if (req.headers['content-type'] !== 'application/json') return finish(415)
    let text = ''
    try {
      for await (const chunk of req) {
        if (text.length + chunk.length > 1024) return finish(413)
        text += chunk.toString('utf8')
      }
      const { id, token } = JSON.parse(text)
      if (!validId(id)) return finish(400)
      if (device && device.id !== id) return finish(409)
      if (req.method === 'PUT' && !validToken(token)) return finish(400)
      const next = req.method === 'PUT' ? { id, token } : null
      const pending = file + '.' + randomUUID()
      writeFileSync(pending, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
      renameSync(pending, file)
      device = next
      finish(204)
    } catch (error) {
      finish(error instanceof SyntaxError || error instanceof TypeError ? 400 : 500)
    }
  })
  return { server, current: () => device }
}

export function monitor(probe, notify) {
  let failures = 0
  let alerted = false
  let running = false
  return async () => {
    if (running) return
    running = true
    try {
      const ok = await probe()
      failures = ok ? 0 : failures + 1
      if ((!alerted && failures >= 3) || (alerted && ok)) {
        await notify(ok)
        alerted = !ok
      }
    } finally { running = false }
  }
}

function apple(env) {
  const { APNS_TEAM_ID: team, APNS_KEY_ID: keyId, APNS_ENV: environment } = env
  if (![team, keyId].every(v => /^[A-Z0-9]{10}$/.test(v ?? '')) || !['sandbox','production'].includes(environment)) {
    throw new Error('Check APNS_TEAM_ID, APNS_KEY_ID and APNS_ENV')
  }
  const key = createPrivateKey(readFileSync(env.APNS_KEY_FILE))
  const origin = environment === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
  const encoded = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  let issued = 0
  let jwt
  return (token, recovered) => {
    const now = Math.floor(Date.now()/1000)
    if (!jwt || now - issued >= 3000) {
      const input = encoded({ alg:'ES256', kid:keyId }) + '.' + encoded({ iss:team, iat:now })
      jwt = input + '.' + sign('sha256', Buffer.from(input), { key, dsaEncoding:'ieee-p1363' }).toString('base64url')
      issued = now
    }
    return new Promise((resolve, reject) => {
      const client = connect(origin)
      const done = error => {
        client.destroy()
        if (error) reject(error)
        else resolve()
      }
      client.on('error', done)
      client.setTimeout(15000, () => done(new Error('APNs timeout')))
      const stream = client.request({
        ':method':'POST', ':path':'/3/device/' + token, authorization:'bearer ' + jwt,
        'apns-topic':'com.ownshell.ios', 'apns-push-type':'alert', 'apns-priority':'10',
        'apns-expiration':String(now + 600), 'apns-collapse-id':'ownshell-health'
      })
      stream.on('error', done)
      stream.on('response', h => done(h[':status'] === 200 ? null : new Error('APNs rejected notification')))
      stream.end(JSON.stringify({ aps: {
        alert: { title:'OwnShell', 'loc-key': recovered ? 'alerts.recovered' : 'alerts.down' }, sound:'default'
      }, ownshell:'health' }))
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = new URL(process.env.HEALTH_URL)
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) throw new Error('Invalid HEALTH_URL')
  const send = apple(process.env)
  const { server, current } = registrations(process.env.DEVICE_FILE, process.env.REGISTRATION_SECRET)
  server.listen(Number(process.env.PORT ?? 8789), '127.0.0.1')
  let active, tick
  setInterval(async () => {
    const device = current()
    if (!device) { active = null; return }
    if (active !== device.id) {
      active = device.id
      tick = monitor(async () => {
        try {
          const res = await fetch(target, { redirect:'manual', signal:AbortSignal.timeout(10000) })
          await res.body?.cancel()
          return res.ok
        } catch { return false }
      }, async recovered => {
        const recipient = current()
        if (recipient?.id === device.id) await send(recipient.token, recovered)
      })
    }
    try { await tick() } catch { console.error('APNs delivery failed. Check credentials and device registration.') }
  }, 60000)
}
