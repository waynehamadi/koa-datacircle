'use strict'

// The middleware and the routes on the live API, https://api.datacircle.dev/v1, in Koa 2 and Koa 3 apps called over
// HTTP: one real call of each method, and the API's own refusals.
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { Router } = require('@koa/router')
const { datacircle, datacircleRouter, DatacircleClient, DatacircleError } = require('..')

for (const [name, Koa] of Object.entries({ 'Koa 2': require('koa2'), 'Koa 3': require('koa') })) {
  test(`live on ${name}: the four calls and two refusals, through ctx.datacircle and through the routes`, async () => {
    const client = new DatacircleClient({ timeout: 60_000 })
    const app = new Koa()
    app.use(async (ctx, next) => {
      try {
        await next()
      } catch (error) {
        ctx.status = error.status ?? 500
        ctx.body = { error: error.message, slugs: error.body?.slugs }
      }
    })
    app.use(datacircle({ client }))
    const router = new Router()
    router.get('/client/apis', async (ctx) => {
      ctx.body = await ctx.datacircle.listApis()
    })
    app.use(router.routes())
    app.use(datacircleRouter({ client, prefix: '/datacircle' }))
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
    const get = async (path) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`)
      return [res.status, await res.json()]
    }
    try {
      const [, apis] = await get('/client/apis')
      assert.ok(apis.length > 50 && apis.some((api) => api.slug === 'email-finder'))
      const [, routed] = await get('/datacircle/apis')
      assert.deepEqual(routed.map((api) => api.slug), apis.map((api) => api.slug))

      const [, best] = await get('/datacircle/apis/email-finder/best?limit=3')
      assert.equal(best.slug, 'email-finder')
      assert.equal(best.plans.length, 3)
      assert.equal(best.plans[0].rank, 1)
      assert.ok(best.plans[0].score > 0 && best.plans[0].page.startsWith('https://datacircle.dev/'))

      const [, found] = await get('/datacircle/plans?api=email-finder&query=hunter&sort=price&limit=2')
      assert.ok(found.total >= 1 && found.plans.length <= 2 && found.plans.every((plan) => /hunter/i.test(plan.provider + plan.plan)))
      assert.ok(found.plans.every((plan, i) => i === 0 || plan.perThousand >= found.plans[i - 1].perThousand), 'by price')

      const [, provider] = await get('/datacircle/providers/hunter?plans=best')
      assert.equal(provider.slug, 'hunter')
      assert.ok(provider.apis.length > 0 && provider.apis.every((api) => (api.plans ?? []).length <= 1 && api.planCount >= 1))
      const none = await client.provider('hunter', { plans: 'none' })
      assert.ok(none.apis.every((api) => api.plans === undefined))

      const [status404, missing] = await get('/datacircle/apis/not-an-api/best')
      assert.equal(status404, 404)
      assert.match(missing.error, /no API has the slug not-an-api/)
      assert.ok(missing.slugs.includes('email-finder'))
      const [status400, refused] = await get('/datacircle/plans?limit=99')
      assert.deepEqual([status400, refused.error], [400, 'limit must be 1 or more and 50 or less'])
      await assert.rejects(client.bestPlans('not-an-api'), (e) => e instanceof DatacircleError && e.status === 404)
      console.log(`live on ${name}: ${apis.length} APIs; best for email-finder: ${best.plans[0].provider} ${best.plans[0].plan} ${best.plans[0].score}; hunter on ${provider.apis.length} APIs`)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
}
