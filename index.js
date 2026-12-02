'use strict'

// Koa middleware for Datacircle's open API: find the best GTM APIs. The API needs no key: https://api.datacircle.dev/v1
// (its spec: https://api.datacircle.dev/v1/openapi.json). More at https://datacircle.dev

/** The API's address. */
const BASE_URL = 'https://api.datacircle.dev/v1'

/** This package's version, sent in each call's User-Agent. */
const VERSION = '0.1.0'

/**
 * A call that failed, as Koa's errors are: thrown, Koa's error handler answers with its status, the API's own words
 * (expose) and its Retry-After (headers), as 404 "no API has the slug ...". An API that fails or can't be reached is a
 * 502, one that doesn't answer within the timeout a 504.
 */
class DatacircleError extends Error {
  constructor (message, status, apiStatus, body, cause) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'DatacircleError'
    this.code = 'DATACIRCLE_' + status
    this.status = status
    this.statusCode = status
    /** True for the API's own refusals (4xx): its words are meant for the caller, as http-errors' expose. */
    this.expose = status < 500
    /** The API's status, undefined when it didn't answer. */
    this.apiStatus = apiStatus
    /** The API's JSON answer, like {error, slugs} for an unknown API. */
    this.body = body
  }
}

/**
 * The four calls of Datacircle's open API. No key. Each gives the API's answer as it is; a call that fails throws a
 * DatacircleError in the API's words.
 */
class DatacircleClient {
  #base
  #fetch
  #timeout

  constructor (options = {}) {
    this.#base = (options.baseURL ?? BASE_URL).replace(/\/+$/, '')
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.#timeout = options.timeout
  }

  /** GET /apis: every API on the sheet, in its order, with its slug, its counts and its best plan. */
  listApis (options = {}) {
    return this.#get('/apis', {}, options.signal)
  }

  /** GET /apis/{slug}/best: the API's plans, best first by score, each with its rank. */
  bestPlans (slug, options = {}) {
    return this.#get(`/apis/${encodeURIComponent(slug)}/best`, { limit: options.limit }, options.signal)
  }

  /** GET /plans: every plan, or an API's, or those whose provider or plan name holds every word of query. */
  searchPlans (options = {}) {
    const { api, query, sort, limit, offset } = options
    return this.#get('/plans', { api, query, sort, limit, offset }, options.signal)
  }

  /** GET /providers/{slug}: one provider on each API it sells, with its rank there. */
  provider (slug, options = {}) {
    return this.#get(`/providers/${encodeURIComponent(slug)}`, { plans: options.plans }, options.signal)
  }

  /** Calls one path and gives its JSON. A 429 is waited for once, a minute at most. */
  async #get (path, query, signal) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
    }
    const search = params.toString()
    const url = this.#base + path + (search !== '' ? '?' + search : '')
    const { signal: callSignal, timedOut, done } = this.#link(signal)
    try {
      for (let attempt = 0; ; attempt++) {
        let response
        let text
        try {
          // Node's fetch asks for gzip and unpacks it: some answers are over 10 MB whole.
          response = await this.#fetch(url, { headers: { Accept: 'application/json', 'User-Agent': `datacircle-koa/${VERSION}` }, signal: callSignal })
          if (response.status === 429 && attempt === 0) {
            let wait = Number.parseInt(response.headers.get('Retry-After') ?? '', 10)
            if (!(wait >= 1 && wait <= 60)) wait = 60
            await response.body?.cancel()
            await sleep(wait * 1000, callSignal)
            continue
          }
          text = await response.text()
        } catch (error) {
          if (signal?.aborted) throw error
          if (timedOut()) throw new DatacircleError(`datacircle: no answer in ${this.#timeout} ms`, 504, undefined, undefined, error)
          throw new DatacircleError(`datacircle: ${error.message}`, 502, undefined, undefined, error)
        }
        let body
        try {
          body = JSON.parse(text)
        } catch {
          body = undefined
        }
        if (response.status >= 400 && response.status < 500) {
          const words = isObject(body) && typeof body.error === 'string' && body.error !== '' ? body.error : `${response.status} ${response.statusText}`.trim()
          const error = new DatacircleError(words, response.status, response.status, isObject(body) ? body : undefined)
          const retryAfter = response.headers.get('Retry-After')
          if (response.status === 429 && retryAfter) error.headers = { 'Retry-After': retryAfter }
          throw error
        }
        if (!response.ok || body === undefined) {
          throw new DatacircleError(`datacircle: ${response.status} ${response.statusText}`.trim(), 502, response.status)
        }
        return body
      }
    } finally {
      done()
    }
  }

  /** The call's signal: the caller's, and the client's timeout. */
  #link (signal) {
    if (this.#timeout === undefined && signal === undefined) return { signal: undefined, timedOut: () => false, done: () => {} }
    const controller = new AbortController()
    let expired = false
    const onAbort = () => controller.abort(signal?.reason)
    if (signal?.aborted) controller.abort(signal.reason)
    else signal?.addEventListener('abort', onAbort, { once: true })
    const timer = this.#timeout === undefined
      ? undefined
      : setTimeout(() => {
        expired = true
        controller.abort(new Error(`no answer in ${this.#timeout} ms`))
      }, this.#timeout)
    return {
      signal: controller.signal,
      timedOut: () => expired,
      done: () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
    }
  }
}

function isObject (value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sleep (ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** The options' client, or a new one on them. */
function clientOf (options = {}) {
  if (options.client !== undefined) return options.client
  const { baseURL, fetch, timeout } = options
  return new DatacircleClient({ baseURL, fetch, timeout })
}

/** Middleware that sets ctx.datacircle, one DatacircleClient for every request, then goes on. */
function datacircle (options) {
  const client = clientOf(options)
  return function datacircleMiddleware (ctx, next) {
    ctx.datacircle = client
    return next()
  }
}

/** The routes' paths, below the prefix, and the call each makes with the query parameters the API takes. */
const ROUTES = [
  [/^\/apis\/?$/, (client, slug, q, signal) => client.listApis({ signal })],
  [/^\/apis\/([^/]+)\/best\/?$/, (client, slug, q, signal) => client.bestPlans(slug, { limit: q.get('limit') ?? undefined, signal })],
  [/^\/plans\/?$/, (client, slug, q, signal) => client.searchPlans({
    api: q.get('api') ?? undefined,
    query: q.get('query') ?? undefined,
    sort: q.get('sort') ?? undefined,
    limit: q.get('limit') ?? undefined,
    offset: q.get('offset') ?? undefined,
    signal
  })],
  [/^\/providers\/([^/]+)\/?$/, (client, slug, q, signal) => client.provider(slug, { plans: q.get('plans') ?? undefined, signal })]
]

/** The prefix as the routes match it: '' or /a/b, with no slash at its end. */
function prefixOf (prefix = '') {
  if (typeof prefix !== 'string' || (prefix !== '' && !prefix.startsWith('/'))) {
    throw new TypeError(`datacircle: prefix must be a path starting with /, like '/datacircle', not ${JSON.stringify(prefix)}`)
  }
  return prefix.replace(/\/+$/, '')
}

/**
 * Middleware that answers GET /apis, /apis/:slug/best, /plans and /providers/:slug below its prefix with the API's JSON,
 * its query parameters passed on: app.use(datacircleRouter({ prefix: '/datacircle' })), or under koa-mount with no
 * prefix. A call that fails throws a DatacircleError with the API's status and words; any other path or method goes on
 * to the next middleware.
 */
function datacircleRouter (options = {}) {
  const client = clientOf(options)
  const prefix = prefixOf(options.prefix)
  return async function datacircleRoutes (ctx, next) {
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD') return next()
    let path = ctx.path
    if (prefix !== '') {
      if (!path.startsWith(prefix + '/')) return next()
      path = path.slice(prefix.length)
    }
    for (const [pattern, call] of ROUTES) {
      const match = pattern.exec(path)
      if (match === null) continue
      let slug
      try {
        slug = match[1] === undefined ? undefined : decodeURIComponent(match[1])
      } catch (error) {
        throw new DatacircleError(`datacircle: the slug ${match[1]} is not a valid address`, 400, undefined, undefined, error)
      }
      // A visitor gone before the answer stops the call: a provider's answer can be many megabytes.
      const controller = new AbortController()
      const onClose = () => {
        if (!ctx.res.writableFinished) controller.abort(new Error('the client closed the connection'))
      }
      ctx.res.once('close', onClose)
      try {
        ctx.body = await call(client, slug, new URLSearchParams(ctx.querystring), controller.signal)
      } catch (error) {
        // Nobody is left to answer: Koa writes nothing on a closed connection.
        if (controller.signal.aborted) return
        throw error
      } finally {
        ctx.res.removeListener('close', onClose)
      }
      return
    }
    return next()
  }
}

exports.datacircle = datacircle
exports.datacircleRouter = datacircleRouter
exports.DatacircleClient = DatacircleClient
exports.DatacircleError = DatacircleError
exports.BASE_URL = BASE_URL
exports.VERSION = VERSION
