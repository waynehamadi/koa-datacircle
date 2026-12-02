'use strict'

// The middleware and the routes in Koa 2 and Koa 3 apps, on a stand-in of the API (gzip, 4xx, 429, 5xx, a server that
// never answers), called over HTTP as a browser would.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { after, before, describe, test } = require('node:test')
const { gzipSync } = require('node:zlib')
const { Router } = require('@koa/router')
const mount = require('koa-mount')
const { datacircle, datacircleRouter, DatacircleClient, DatacircleError, BASE_URL, VERSION } = require('..')

const KOAS = { 'Koa 2': require('koa2'), 'Koa 3': require('koa') }

const seen = []
let tooMany = 0
let slowClosed = 0
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  seen.push({ path: url.pathname, query: url.search, gzip: /gzip/.test(req.headers['accept-encoding'] ?? ''), agent: req.headers['user-agent'] })
  const json = (status, body, headers = {}) => {
    let data = Buffer.from(JSON.stringify(body))
    if (/gzip/.test(req.headers['accept-encoding'] ?? '')) {
      data = gzipSync(data)
      headers['Content-Encoding'] = 'gzip'
    }
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
    res.end(data)
  }
  if (url.pathname === '/v1/apis') return json(200, [{ api: 'Employee email', slug: 'email-finder', plans: 3, providers: 2, sheetPage: null, bestPage: null, best: null }])
  if (url.pathname === '/v1/apis/nope/best') return json(404, { error: 'no API has the slug nope', slugs: ['email-finder'] })
  if (url.pathname === '/v1/apis/email-finder/best') return json(200, { api: 'Employee email', slug: 'email-finder', total: 3, plans: [{ provider: 'A', plan: 'B', rank: 1 }], q: url.search })
  if (url.pathname === '/v1/plans' && url.searchParams.get('limit') === '99') return json(400, { error: 'limit must be 1 or more and 50 or less' })
  if (url.pathname === '/v1/plans') return json(200, { total: 0, offset: 0, plans: [], q: url.search })
  if (url.pathname === '/v1/providers/once') {
    if (tooMany++ % 2 === 0) return json(429, { error: 'More than 60 calls in a minute' }, { 'Retry-After': '1' })
    return json(200, { provider: 'Once', slug: 'once', apis: [] })
  }
  if (url.pathname === '/v1/providers/always') return json(429, { error: 'More than 60 calls in a minute' }, { 'Retry-After': '1' })
  if (url.pathname === '/v1/providers/boom') return json(500, { error: 'internal' })
  if (url.pathname === '/v1/providers/html') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>') }
  if (url.pathname === '/v1/providers/never') return // never answers
  if (url.pathname === '/v1/providers/slow') return req.on('close', () => slowClosed++) // never answers, counts the calls stopped
  if (url.pathname.startsWith('/v1/providers/')) return json(200, { provider: 'X', slug: decodeURIComponent(url.pathname.split('/')[3]), apis: [], q: url.search })
  json(404, { error: 'not found' })
})
let base
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}/v1`
})
// Every app still open when its test fails is closed too, so the run ends.
const open = new Set()
after(async () => {
  await Promise.all([...open].map((close) => close()))
  server.closeAllConnections()
  server.close()
})

/**
 * A Koa app as a user writes one: a JSON error middleware first, the middleware, a route of its own on @koa/router, the
 * routes under /datacircle and again under koa-mount's /mounted, a route of its own below /datacircle.
 */
async function app (Koa, options, errors = true) {
  const koa = new Koa()
  if (errors) {
    koa.use(async (ctx, next) => {
      try {
        await next()
      } catch (error) {
        if (error.headers) ctx.set(error.headers)
        ctx.status = error.status ?? 500
        ctx.body = { error: error.message, code: error.code }
      }
    })
  }
  koa.use(datacircle(options))
  const router = new Router()
  router.get('/best/:slug', async (ctx) => {
    ctx.body = await ctx.datacircle.bestPlans(ctx.params.slug, { limit: 3 })
  })
  koa.use(router.routes())
  koa.use(datacircleRouter({ ...options, prefix: '/datacircle' }))
  koa.use(mount('/mounted', datacircleRouter(options)))
  koa.use(async (ctx, next) => {
    if (ctx.path === '/datacircle/other') ctx.body = { other: true }
    else await next()
  })
  const listening = await new Promise((resolve) => { const s = koa.listen(0, '127.0.0.1', () => resolve(s)) })
  const at = `http://127.0.0.1:${listening.address().port}`
  const get = async (path, init) => {
    const res = await fetch(at + path, init)
    const text = await res.text()
    let body
    try { body = JSON.parse(text) } catch { body = text }
    return { status: res.status, headers: res.headers, body }
  }
  const close = () => new Promise((resolve) => {
    open.delete(close)
    listening.closeAllConnections()
    listening.close(resolve)
  })
  open.add(close)
  return { get, at, close }
}

test('the package: its exports, CommonJS and ES modules alike', async () => {
  assert.equal(BASE_URL, 'https://api.datacircle.dev/v1')
  assert.equal(VERSION, require('../package.json').version)
  const esm = await import('@datacircle/koa')
  for (const name of ['datacircle', 'datacircleRouter', 'DatacircleClient', 'DatacircleError', 'BASE_URL', 'VERSION']) {
    assert.equal(esm[name], require('..')[name], name)
  }
  assert.throws(() => datacircleRouter({ prefix: 'datacircle' }), TypeError)
})

test('the client: each call, gzip asked and unpacked, the parameters sent', async () => {
  const client = new DatacircleClient({ baseURL: base + '/' })
  const apis = await client.listApis()
  assert.equal(apis[0].slug, 'email-finder')
  const last = seen.at(-1)
  assert.ok(last.gzip, 'asked for gzip')
  assert.equal(last.agent, `datacircle-koa/${VERSION}`)
  assert.equal((await client.bestPlans('email-finder', { limit: 3 })).q, '?limit=3')
  assert.equal((await client.bestPlans('email-finder')).q, '')
  assert.equal((await client.searchPlans({ api: 'Employee email', query: 'bright data', sort: 'price', limit: 5, offset: 10 })).q,
    '?api=Employee+email&query=bright+data&sort=price&limit=5&offset=10')
  assert.equal((await client.searchPlans()).q, '')
  assert.equal((await client.provider('bright-data', { plans: 'best' })).q, '?plans=best')
  assert.equal((await client.provider('a/b')).slug, 'a/b', 'the slug is sent encoded')
})

test('a failed or missing answer: 502; a slow one past the timeout: 504; the caller\'s signal: its own reason', async () => {
  const client = new DatacircleClient({ baseURL: base, timeout: 500 })
  await assert.rejects(client.bestPlans('nope'), (e) => {
    assert.ok(e instanceof DatacircleError)
    assert.deepEqual([e.status, e.statusCode, e.apiStatus, e.expose, e.code, e.message], [404, 404, 404, true, 'DATACIRCLE_404', 'no API has the slug nope'])
    assert.deepEqual(e.body.slugs, ['email-finder'])
    return true
  })
  await assert.rejects(client.provider('boom'), (e) => e instanceof DatacircleError && e.status === 502 && e.apiStatus === 500 && e.expose === false)
  await assert.rejects(client.provider('html'), (e) => e instanceof DatacircleError && e.status === 502 && e.apiStatus === 200)
  await assert.rejects(client.provider('never'), (e) => e instanceof DatacircleError && e.status === 504 && /500 ms/.test(e.message))
  // The timeout cuts a 429's wait too.
  await assert.rejects(client.provider('always'), (e) => e instanceof DatacircleError && e.status === 504)
  const controller = new AbortController()
  setTimeout(() => controller.abort(new Error('mine')), 100)
  await assert.rejects(client.provider('never', { signal: controller.signal }), { message: 'mine' })
  const down = new DatacircleClient({ baseURL: 'http://127.0.0.1:9/v1' })
  await assert.rejects(down.listApis(), (e) => e instanceof DatacircleError && e.status === 502 && e.apiStatus === undefined && e.cause !== undefined)
})

for (const [name, Koa] of Object.entries(KOAS)) {
  describe(name, () => {
    test('ctx.datacircle: one client for each request, through the app\'s own route', async () => {
      const shared = new DatacircleClient({ baseURL: base })
      const seenClients = new Set()
      const koa = new Koa()
      koa.use(datacircle({ client: shared }))
      koa.use((ctx) => { seenClients.add(ctx.datacircle); ctx.body = {} })
      const s = await new Promise((resolve) => { const l = koa.listen(0, '127.0.0.1', () => resolve(l)) })
      await fetch(`http://127.0.0.1:${s.address().port}/`)
      await fetch(`http://127.0.0.1:${s.address().port}/`)
      s.close()
      assert.deepEqual([...seenClients], [shared])

      const { get, close } = await app(Koa, { baseURL: base })
      const best = await get('/best/email-finder')
      assert.equal(best.status, 200)
      assert.equal(best.body.q, '?limit=3')
      await close()
    })

    test('the routes: each call from the app\'s own address, only the parameters the API takes passed on', async () => {
      const { get, close } = await app(Koa, { baseURL: base })
      for (const at of ['/datacircle', '/mounted']) {
        let r = await get(at + '/apis')
        assert.equal(r.status, 200)
        assert.equal(r.body[0].slug, 'email-finder')
        assert.match(r.headers.get('content-type'), /application\/json/)
        r = await get(at + '/apis/email-finder/best?limit=2&extra=1')
        assert.equal(r.body.q, '?limit=2')
        r = await get(at + '/apis/email-finder/best/')
        assert.equal(r.body.q, '', 'a trailing slash')
        r = await get(at + '/plans?api=email-finder&query=bright%20data&sort=price&limit=5&offset=10&page=3')
        assert.equal(r.body.q, '?api=email-finder&query=bright+data&sort=price&limit=5&offset=10')
        r = await get(at + '/plans?query=a&query=b')
        assert.equal(r.body.q, '?query=a', 'the first of a repeated parameter')
        r = await get(at + '/providers/bright-data?plans=best')
        assert.deepEqual([r.body.slug, r.body.q], ['bright-data', '?plans=best'])
        r = await get(at + '/providers/a%2Fb')
        assert.equal(r.body.slug, 'a/b')
        r = await get(at + '/apis', { method: 'HEAD' })
        assert.equal(r.status, 200)
      }
      // What the routes don't answer goes on to the app's own middleware, then to Koa's 404.
      let r = await get('/datacircle/other')
      assert.deepEqual(r.body, { other: true })
      r = await get('/datacircle/apis', { method: 'POST' })
      assert.equal(r.status, 404)
      r = await get('/datacircle/apis/x/y/best')
      assert.equal(r.status, 404)
      r = await get('/datacircleapis')
      assert.equal(r.status, 404, 'only below the prefix')
      r = await get('/apis')
      assert.equal(r.status, 404, 'nothing outside the prefix')
      await close()
    })

    test('the API\'s 4xx: thrown with its status and words, to the app\'s error middleware and to Koa\'s own', async (t) => {
      // What Koa's own error handler prints.
      const log = t.mock.method(console, 'error', () => {})
      const logged = () => log.mock.calls.map((call) => call.arguments.join(' '))
      const { get, close } = await app(Koa, { baseURL: base })
      let r = await get('/datacircle/apis/nope/best')
      assert.deepEqual([r.status, r.body], [404, { error: 'no API has the slug nope', code: 'DATACIRCLE_404' }])
      r = await get('/best/nope')
      assert.deepEqual([r.status, r.body], [404, { error: 'no API has the slug nope', code: 'DATACIRCLE_404' }])
      r = await get('/mounted/plans?limit=99')
      assert.deepEqual([r.status, r.body.error], [400, 'limit must be 1 or more and 50 or less'])
      r = await get('/datacircle/providers/%E0%A4%A')
      assert.equal(r.status, 400, 'a slug that is no valid address')
      assert.deepEqual(logged(), [], 'caught by the app, nothing for Koa to log')
      await close()

      // Koa's own error handler: the API's status and words as text, its Retry-After, a 5xx's words kept from the visitor.
      const plain = await app(Koa, { baseURL: base, timeout: 3000 }, false)
      r = await plain.get('/datacircle/apis/nope/best')
      assert.deepEqual([r.status, r.body], [404, 'no API has the slug nope'])
      r = await plain.get('/datacircle/plans?limit=99')
      assert.deepEqual([r.status, r.body], [400, 'limit must be 1 or more and 50 or less'])
      r = await plain.get('/datacircle/providers/always')
      assert.deepEqual([r.status, r.body, r.headers.get('retry-after')], [429, 'More than 60 calls in a minute', '1'])
      r = await plain.get('/datacircle/providers/boom')
      assert.deepEqual([r.status, r.body], [502, 'Bad Gateway'])
      assert.equal(logged().length, 1, 'Koa logs the 502 alone, the API\'s refusals being exposed')
      assert.match(logged()[0], /DatacircleError: datacircle: 500 Internal Server Error/)
      await plain.close()
    })

    test('a 429 is waited for once, then given with its Retry-After', async () => {
      const { get, close } = await app(Koa, { baseURL: base })
      const t0 = Date.now()
      let r = await get('/datacircle/providers/once')
      assert.equal(r.body.provider, 'Once')
      assert.ok(Date.now() - t0 >= 900, 'waited for Retry-After')
      r = await get('/datacircle/providers/always')
      assert.equal(r.status, 429)
      assert.equal(r.body.error, 'More than 60 calls in a minute')
      assert.equal(r.headers.get('retry-after'), '1')
      await close()
    })

    test('the API down or slow: 502 and 504', async () => {
      const { get, close } = await app(Koa, { baseURL: base, timeout: 500 })
      let r = await get('/datacircle/providers/boom')
      assert.deepEqual([r.status, r.body.code], [502, 'DATACIRCLE_502'])
      r = await get('/datacircle/providers/never')
      assert.deepEqual([r.status, r.body.code], [504, 'DATACIRCLE_504'])
      await close()
    })

    test('a visitor gone before the answer stops the routes\' call, and nothing is logged', async (t) => {
      const log = t.mock.method(console, 'error', () => {})
      const { at, close } = await app(Koa, { baseURL: base }, false)
      const before = slowClosed
      const controller = new AbortController()
      const call = fetch(at + '/datacircle/providers/slow', { signal: controller.signal }).catch(() => 'gone')
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.equal(slowClosed, before)
      controller.abort()
      assert.equal(await call, 'gone')
      for (let i = 0; i < 50 && slowClosed === before; i++) await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(slowClosed, before + 1, 'the call to the API was stopped')
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(log.mock.callCount(), 0, 'Koa\'s own error handler had nothing to log')
      await close()
    })

    test('the app\'s fetch', async () => {
      const called = []
      const fetchOf = (input, init) => { called.push(String(input)); return globalThis.fetch(input, init) }
      const { get, close } = await app(Koa, { baseURL: base, fetch: fetchOf })
      await get('/datacircle/apis')
      await get('/mounted/apis')
      assert.deepEqual(called, [base + '/apis', base + '/apis'])
      await close()
    })
  })
}
