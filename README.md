# @datacircle/koa

Find the best GTM APIs. We benchmark all the GTM APIs and we put the results on our website. GTM means go-to-market. GTM APIs are the APIs sales and marketing teams use.

Our website: https://datacircle.dev

This package is Koa middleware. The middleware adds a `ctx.datacircle` object to each request. `ctx.datacircle` calls Datacircle's open API at https://api.datacircle.dev/v1. You need no key and no account.

| Method | What the method gives | Call |
| --- | --- | --- |
| `listApis()` | Every GTM API on Datacircle, with the API's slug, number of plans, number of providers and best plan | `GET /apis` |
| `bestPlans(slug, { limit })` | One API's plans, best score out of 100 first. Each plan comes with a rank and a price per 1,000 calls | `GET /apis/{slug}/best` |
| `searchPlans({ api, query, sort, limit, offset })` | Plans that match a provider or plan name, on all APIs or on one API. You can sort them by score, provider or price | `GET /plans` |
| `provider(slug, { plans })` | The APIs a provider sells, and the provider's rank on each API | `GET /providers/{slug}` |

The package also adds four routes to your app: `GET /apis`, `GET /apis/{slug}/best`, `GET /plans` and `GET /providers/{slug}`. The package works on Koa 2 and 3, with Node 20 or later.

## Install

```bash
npm install @datacircle/koa
```

## Add the middleware

```js
const Koa = require('koa')
const Router = require('@koa/router')
const { datacircle } = require('@datacircle/koa')

const app = new Koa()
app.use(datacircle())

const router = new Router()
router.get('/best/:slug', async (ctx) => {
  ctx.body = await ctx.datacircle.bestPlans(ctx.params.slug, { limit: 3 })
})
app.use(router.routes())

app.listen(3000)
```

`GET /best/email-finder` answers with the three best plans to find a person's work email. Each plan has a rank, a provider, a score, a price per 1,000 emails and a page on datacircle.dev.

## Add the routes

```js
const { datacircleRouter } = require('@datacircle/koa')

app.use(datacircleRouter({ prefix: '/datacircle' }))
```

| Path on your app | Datacircle API call |
| --- | --- |
| `GET /datacircle/apis` | `GET /apis` |
| `GET /datacircle/apis/:slug/best?limit=3` | `GET /apis/{slug}/best` |
| `GET /datacircle/plans?api=&query=&sort=&limit=&offset=` | `GET /plans` |
| `GET /datacircle/providers/:slug?plans=best` | `GET /providers/{slug}` |

The routes send the Datacircle API only the Datacircle API's own query parameters. Any other path or method goes on to your app's next middleware. With koa-mount, leave out the prefix: `app.use(mount('/datacircle', datacircleRouter()))`.

With ES modules or TypeScript:

```ts
import Koa from 'koa'
import Router from '@koa/router'
import { datacircle, datacircleRouter } from '@datacircle/koa'

const app = new Koa()
app.use(datacircle())
app.use(datacircleRouter({ prefix: '/datacircle' }))

const router = new Router()
router.get('/bright-data', async (ctx) => {
  const { plans } = await ctx.datacircle.searchPlans({ query: 'bright data', sort: 'price', limit: 5 })
  ctx.body = plans
})
app.use(router.routes())
```

In TypeScript, import the package to get the types of `ctx.datacircle`. The types need `@types/koa`. For an app with a context type of your own, add `DatacircleContext` to your context type: `new Koa<DefaultState, MyContext & DatacircleContext>()`.

## Errors

A call that fails throws a `DatacircleError`. A `DatacircleError` has a `status` and an `expose`, as Koa's errors have. Koa's error handler answers with the API's status and the API's message. With no error handler of your own, `GET /datacircle/apis/bright-data/best` answers with a 404 and the text `no API has the slug bright-data`.

To answer in JSON, add your own error handler before the other middleware:

```js
app.use(async (ctx, next) => {
  try {
    await next()
  } catch (err) {
    if (err.headers) ctx.set(err.headers)
    ctx.status = err.status ?? 500
    ctx.body = { error: err.message }
  }
})
```

With this error handler, `GET /datacircle/apis/bright-data/best` answers with a 404 and `{ "error": "no API has the slug bright-data" }`.

| Case | Status |
| --- | --- |
| The API refuses the call, like an unknown slug or a limit over 50 | The API's own 400 or 404 |
| More than 60 calls in a minute from your server | 429, after one retry at the API's wait time |
| The API fails or can't be reached | 502 |
| No answer within `timeout` | 504 |

`err.apiStatus` is the API's status. `err.body` is the API's answer. On an unknown slug, `err.body` holds the list of every API slug. On a 429, `err.headers` holds the API's `Retry-After`. Koa's error handler sends the header.

## Options

```js
app.use(datacircle({
  timeout: 10_000, // milliseconds per call, the wait on a 429 too
  fetch: myFetch, // your own fetch, for a proxy or a test
  baseURL: 'https://api.datacircle.dev/v1'
}))
```

`datacircleRouter()` takes the same options, and a `prefix`. To share one client, pass the client to `datacircle()` and to `datacircleRouter()`:

```js
const { DatacircleClient, datacircle, datacircleRouter } = require('@datacircle/koa')

const client = new DatacircleClient({ timeout: 10_000 })
app.use(datacircle({ client }))
app.use(datacircleRouter({ client, prefix: '/datacircle' }))
```

Each method takes `{ signal }`, an `AbortSignal`, to stop the call. The routes from `datacircleRouter()` stop the call for a visitor gone before the answer.

To call the API outside Koa, use the client alone:

```js
import { DatacircleClient } from '@datacircle/koa'

const datacircle = new DatacircleClient({ timeout: 10_000 })
const apis = await datacircle.listApis()
```

## Ask for less

`provider(slug)` gives every plan of the provider on each API. For a big provider, the answer is many megabytes. Pass `{ plans: 'best' }` to get the provider's best plan on each API. Pass `{ plans: 'none' }` to get the ranks alone. On the routes, add `?plans=best` or `?plans=none` to the URL.

## Links

- Datacircle: https://datacircle.dev
- The API's spec: https://api.datacircle.dev/v1/openapi.json
- The meaning of each key in a plan: https://datacircle.dev/fields

## License

MIT
