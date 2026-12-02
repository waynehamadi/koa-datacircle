// The types as an app's TypeScript sees them: tsc -p test/tsconfig.json fails on any line that doesn't hold.
import Koa, { type Context, type DefaultState, type ParameterizedContext } from 'koa'
import { Router } from '@koa/router'
import mount from 'koa-mount'
import { datacircle, datacircleRouter, DatacircleClient, DatacircleError } from '@datacircle/koa'
import type { Api, BestPlans, PlanSearch, Provider, DatacircleOptions, DatacircleContext } from '@datacircle/koa'

const app = new Koa()
app.use(datacircle())
app.use(datacircle({ timeout: 10_000, baseURL: 'https://api.datacircle.dev/v1', fetch: globalThis.fetch }))
app.use(datacircleRouter({ prefix: '/datacircle', client: new DatacircleClient({ timeout: 10_000 }) }))
app.use(mount('/mounted', datacircleRouter()))
// @ts-expect-error: no such option
datacircle({ key: 'x' })
// @ts-expect-error: a timeout is a number
const wrong: DatacircleOptions = { timeout: '10' }
// @ts-expect-error: a prefix is a path
datacircleRouter({ prefix: 1 })

app.use(async (ctx, next) => {
  try {
    await next()
  } catch (error) {
    if (error instanceof DatacircleError) {
      if (error.headers) ctx.set(error.headers)
      ctx.status = error.status
      ctx.body = { error: error.message, apiStatus: error.apiStatus, body: error.body }
    } else throw error
  }
})

const router = new Router()
router.get('/best/:slug', async (ctx) => {
  const best: BestPlans = await ctx.datacircle.bestPlans(ctx.params.slug, { limit: 3 })
  const score: number | null = best.plans[0].score
  // @ts-expect-error: ctx.datacircle is typed on @koa/router's context, never any
  await ctx.datacircle.bestPlans(1)
  ctx.body = { best, score }
})
router.get('/apis', async (ctx) => {
  const apis: Api[] = await ctx.datacircle.listApis()
  ctx.body = apis.map((api) => api.best?.provider ?? null)
})
app.use(router.routes()).use(router.allowedMethods())

// Koa.Context, as koa-session and others type it.
async function rest (ctx: Context) {
  const found: PlanSearch = await ctx.datacircle.searchPlans({ query: 'bright data', sort: 'price', limit: 5 })
  // @ts-expect-error: no such sort
  await ctx.datacircle.searchPlans({ sort: 'cheapest' })
  const provider: Provider = await ctx.datacircle.provider('hunter', { plans: 'best' })
  // @ts-expect-error: no such plans
  await ctx.datacircle.provider('hunter', { plans: 'some' })
  // @ts-expect-error: a slug is a string
  await ctx.datacircle.bestPlans(1)
  return { found, provider }
}

// An app whose context type is its own: DatacircleContext adds ctx.datacircle to it.
interface Mine { user: string }
const typed = new Koa<DefaultState, Mine & DatacircleContext>()
typed.use(datacircle())
typed.use(datacircleRouter({ prefix: '/datacircle' }))
typed.use(async (ctx: ParameterizedContext<DefaultState, Mine & DatacircleContext>) => {
  const user: string = ctx.user
  // @ts-expect-error: typed through DatacircleContext
  await ctx.datacircle.provider(1)
  ctx.body = { user, apis: await ctx.datacircle.listApis() }
})
void rest
void wrong
