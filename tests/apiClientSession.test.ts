import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiRequestError, createApiClient } from '../src/apiClient'

function jsonResponse(body: unknown, init: { status?: number } = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** A stand-in for the app's CSRF store (in adulting: a module-level variable fed by
 * login responses). */
function csrfStore(initial: string | null = null) {
  let token = initial
  return {
    getCsrfToken: () => token,
    setCsrfToken: (value: string) => {
      token = value
    },
    current: () => token,
  }
}

const headersOf = (call: unknown[]) =>
  (call[1] as RequestInit).headers as Record<string, string>

describe('createApiClient — session mode', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
  })

  it('rejects being given both auth modes, or neither', () => {
    expect(() => createApiClient({ baseUrl: 'https://api.test' })).toThrow(/exactly one/)
  })

  it('sends cookies and no Authorization header', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'success', data: { id: 1 } }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })

    await client.request('/api/x')

    const [, init] = fetchMock.mock.calls[0]
    expect((init as RequestInit).credentials).toBe('include')
    expect(headersOf(fetchMock.mock.calls[0])['Authorization']).toBeUndefined()
  })

  it('does not send a CSRF token on safe methods', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })

    await client.request('/api/x')

    expect(headersOf(fetchMock.mock.calls[0])['X-CSRFToken']).toBeUndefined()
  })

  it('sends the CSRF token on unsafe methods', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })

    await client.request('/api/x', { method: 'POST' })

    expect(headersOf(fetchMock.mock.calls[0])['X-CSRFToken']).toBe('tok')
  })

  it('adds no headers to a read, so it needs no CORS preflight', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })

    await client.request('/api/x')

    expect(headersOf(fetchMock.mock.calls[0])).toEqual({})
    expect((fetchMock.mock.calls[0][1] as RequestInit).credentials).toBe('include')
  })

  it('adds no headers to the CSRF token request, and sends cookies with it', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ status: 'success', data: { csrf_token: 'fresh' } }))
      .mockResolvedValueOnce(jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore() })

    await client.request('/api/x', { method: 'POST', body: '{}' })

    expect(fetchMock.mock.calls[0]).toEqual([
      'https://api.test/api/auth/csrf',
      { credentials: 'include' },
    ])
  })

  it('labels a write that has a body as JSON', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })

    await client.request('/api/x', { method: 'POST', body: '{"a":1}' })

    expect(headersOf(fetchMock.mock.calls[0])).toEqual({
      'Content-Type': 'application/json',
      'X-CSRFToken': 'tok',
    })
  })

  it('sends a write without a body with its CSRF token and no Content-Type', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })

    await client.request('/api/x', { method: 'DELETE' })

    expect(headersOf(fetchMock.mock.calls[0])).toEqual({ 'X-CSRFToken': 'tok' })
    expect((fetchMock.mock.calls[0][1] as RequestInit).credentials).toBe('include')
  })

  it("keeps a caller's own Content-Type, with or without a body", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })
    const headers = { 'Content-Type': 'text/csv' }

    await client.request('/api/x', { method: 'POST', body: 'a,b', headers })
    await client.request('/api/x', { headers })

    expect(headersOf(fetchMock.mock.calls[0])['Content-Type']).toBe('text/csv')
    expect(headersOf(fetchMock.mock.calls[1])['Content-Type']).toBe('text/csv')
  })

  it('bootstraps a token before the first mutation when it has none', async () => {
    const store = csrfStore()
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ status: 'success', data: { csrf_token: 'fresh' } }))
      .mockResolvedValueOnce(jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: store })

    await client.request('/api/x', { method: 'POST' })

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/auth/csrf')
    expect(headersOf(fetchMock.mock.calls[1])['X-CSRFToken']).toBe('fresh')
    expect(store.current()).toBe('fresh')
  })

  it('never touches the CSRF endpoint for reads', async () => {
    // The zero-cookie property for anonymous visitors depends on this: a public page
    // that only reads must not trigger a session-creating bootstrap.
    fetchMock.mockResolvedValueOnce(jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore() })

    await client.request('/api/public')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/public')
  })

  it('re-bootstraps once and retries when the token is stale', async () => {
    const store = csrfStore('stale')
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ status: 'error', detail: 'CSRF Failed: token mismatch' }, { status: 403 })
      )
      .mockResolvedValueOnce(jsonResponse({ status: 'success', data: { csrf_token: 'fresh' } }))
      .mockResolvedValueOnce(jsonResponse({ status: 'success', data: { ok: true } }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: store })

    const result = await client.request('/api/x', { method: 'POST' })

    expect(result).toEqual({ ok: true })
    expect(headersOf(fetchMock.mock.calls[2])['X-CSRFToken']).toBe('fresh')
  })

  it('does not retry a 403 that is a genuine permission denial', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ status: 'error', detail: 'You do not have permission.' }, { status: 403 })
    )
    const client = createApiClient({ baseUrl: 'https://api.test', session: csrfStore('tok') })

    await expect(client.request('/api/x', { method: 'POST' })).rejects.toBeInstanceOf(
      ApiRequestError
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('treats a 401 as terminal — no refresh attempt, onAuthFailure fires', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ status: 'error', detail: 'Unauthorized' }, { status: 401 })
    )
    const onAuthFailure = vi.fn()
    const client = createApiClient({
      baseUrl: 'https://api.test',
      session: csrfStore('tok'),
      onAuthFailure,
    })

    const error = await client.request('/api/x').catch((err: unknown) => err)
    expect(error).toBeInstanceOf(ApiRequestError)
    expect(error).toMatchObject({
      status: 401,
      message: 'Unauthorized',
      body: { status: 'error', detail: 'Unauthorized' },
    })
    expect(onAuthFailure).toHaveBeenCalledOnce()
    expect(onAuthFailure).toHaveBeenCalledWith('/api/x')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("keeps a refused sign-in's answer so callers can tell it from an expired session", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { status: 'error', detail: 'No active account found with the given credentials.' },
        { status: 401 }
      )
    )
    const onAuthFailure = vi.fn()
    const client = createApiClient({
      baseUrl: 'https://api.test',
      session: csrfStore('tok'),
      onAuthFailure,
    })

    const error = await client
      .request('/api/auth/login', { method: 'POST', body: '{}' })
      .catch((err: unknown) => err)
    expect(error).toBeInstanceOf(ApiRequestError)
    expect(error).toMatchObject({
      status: 401,
      message: 'No active account found with the given credentials.',
      body: { status: 'error', detail: 'No active account found with the given credentials.' },
    })
    expect(onAuthFailure).toHaveBeenCalledWith('/api/auth/login')
  })

  it('falls back to "Session expired" for a 401 without a JSON detail', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(jsonResponse({ status: 'error' }, { status: 401 }))
    const onAuthFailure = vi.fn()
    const client = createApiClient({
      baseUrl: 'https://api.test',
      session: csrfStore('tok'),
      onAuthFailure,
    })

    const plain = await client.request('/api/x').catch((err: unknown) => err)
    expect(plain).toBeInstanceOf(ApiRequestError)
    expect(plain).toMatchObject({ status: 401, message: 'Session expired. Please login again.' })
    expect((plain as ApiRequestError).body).toBeUndefined()

    const bare = await client.request('/api/x').catch((err: unknown) => err)
    expect(bare).toMatchObject({
      status: 401,
      message: 'Session expired. Please login again.',
      body: { status: 'error' },
    })
    expect(onAuthFailure).toHaveBeenCalledTimes(2)
  })

  it('bootstraps once for concurrent mutations', async () => {
    const store = csrfStore()
    // A fresh Response per call: a body can only be read once, and both requests here
    // land on the same mock.
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ status: 'success', data: { csrf_token: 'fresh' } }))
      .mockImplementation(async () => jsonResponse({ status: 'success', data: null }))
    const client = createApiClient({ baseUrl: 'https://api.test', session: store })

    await Promise.all([
      client.request('/api/a', { method: 'POST' }),
      client.request('/api/b', { method: 'POST' }),
    ])

    const bootstraps = fetchMock.mock.calls.filter(
      ([url]) => url === 'https://api.test/api/auth/csrf'
    )
    expect(bootstraps).toHaveLength(1)
  })
})
