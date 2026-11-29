import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import capture from './fixtures/purchase-http-capture.json'

const session = { authenticated: true, csrf_token: 'capture-csrf', expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() }

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}

function installCaptureFetch(initialOverview: unknown, afterOverview: unknown = capture.overview_after_create.body) {
  let overviewCalls = 0
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
    if (url.includes('/overview')) {
      const body = overviewCalls++ === 0 ? initialOverview : afterOverview
      const etag = overviewCalls === 1 ? capture.overview_no_snapshot.headers.ETag : capture.overview_after_create.headers.ETag
      return Promise.resolve(jsonResponse(body, 200, { ETag: etag }))
    }
    if (url.endsWith('/holdings') && init?.method === 'POST') {
      const body = { ...capture.create.body, idempotency_key: new Headers(init.headers).get('Idempotency-Key') }
      return Promise.resolve(jsonResponse(body, capture.create.status, capture.create.headers))
    }
    if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
    if (url.includes('/activity')) return Promise.resolve(jsonResponse({ items: [], has_more: false }))
    return Promise.resolve(jsonResponse({}))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Purchase full-App HTTP capture seam', () => {
  it('decodes the real no-snapshot overview, posts the captured receipt, and targets the exact new lot', async () => {
    const fetchMock = installCaptureFetch(capture.overview_no_snapshot.body)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'No valuation snapshot' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    expect(screen.getByText('15.00')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))

    await waitFor(() => expect(document.querySelector('p.notice.success')?.textContent).toContain('Purchase recorded'))
    const post = fetchMock.mock.calls.find(([input, init]) => String(input).endsWith('/holdings') && init?.method === 'POST')
    expect(post).toBeTruthy()
    expect(post?.[1]?.body).toBe(capture.requests[2].body)
    const postHeaders = new Headers(post?.[1]?.headers as HeadersInit)
    expect(postHeaders.get('If-Match')).toBe(capture.requests[2].if_match)
    expect(postHeaders.get('Idempotency-Key')).toMatch(/^[0-9a-f]{32}$/)
    expect(capture.requests[2].origin).toBe('https://example.test')
    expect(capture.requests[2].csrf_token).toMatch(/\S+/)
    expect(JSON.parse(String(post?.[1]?.body))).toEqual(expect.objectContaining({ instrument: { instrument_id: 'instrument-api' }, quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00', currency: 'USD' }))

    expect(document.querySelector('p.notice.success')?.textContent).toContain(capture.durable.new_lot_id)
    expect(screen.getByRole('button', { name: 'Show recorded lot' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show recorded lot' }))
    const newRow = await waitFor(() => {
      const row = document.querySelector(`[data-holding-lot-id="${capture.durable.new_lot_id}"]`)
      expect(row).toBeTruthy()
      return row as HTMLElement
    })
    expect(document.activeElement).toBe(newRow)
    expect(screen.getByText('0.125')).toBeTruthy()
    expect(screen.getByText('1.5')).toBeTruthy()
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith('/holdings') && init?.method === 'POST')).toHaveLength(1)
  })

  it('decodes the real complete-snapshot overview without replacing source identity or decimals', async () => {
    const fetchMock = installCaptureFetch(capture.overview_snapshot.body, capture.overview_snapshot.body)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Complete' })).toBeTruthy()
    expect(screen.getByText('FIX')).toBeTruthy()
    expect(screen.getByText('0.125')).toBeTruthy()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/overview'))).toBe(true)
  })

  it('requires a recovered GET and explicit reviewed resave after stale revision', async () => {
    let overviewCalls = 0
    let postCalls = 0
    const posts: Array<{ body: string; key: string; etag: string }> = []
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return Promise.resolve(jsonResponse({ error: { code: 'capture_read_failed' } }, 503))
        const body = overviewCalls === 1 ? capture.overview_no_snapshot.body : capture.overview_after_create.body
        const etag = overviewCalls <= 2 ? capture.overview_no_snapshot.headers.ETag : `"portfolio-api-${overviewCalls - 2}"`
        return Promise.resolve(jsonResponse(body, 200, { ETag: etag }))
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        const headers = new Headers(init.headers)
        posts.push({ body: String(init.body), key: headers.get('Idempotency-Key') || '', etag: headers.get('If-Match') || '' })
        if (postCalls === 1) return Promise.resolve(jsonResponse({ error: { code: 'stale_revision' } }, 409))
        const receipt = { ...capture.create.body, idempotency_key: headers.get('Idempotency-Key'), portfolio_revision: 2 }
        return Promise.resolve(jsonResponse(receipt, 201, { ...capture.create.headers, ETag: '"portfolio-api-2"' }))
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/reload holdings failed/i))
    expect((screen.getByRole('button', { name: 'Save purchase' }) as HTMLButtonElement).disabled).toBe(true)
    expect(postCalls).toBe(1)

    fireEvent.click(screen.getByRole('button', { name: 'Reload holdings' }))
    await waitFor(() => expect(screen.getByText(/choose and review the investment again/i)).toBeTruthy())
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(document.querySelector('p.notice.success')?.textContent).toContain('Purchase recorded'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    const confirmedRow = document.querySelector(`[data-holding-lot-id="${capture.durable.new_lot_id}"]`)
    expect(confirmedRow).toBeTruthy()
    expect(confirmedRow?.textContent).toContain('FIX')
    expect(confirmedRow?.textContent).toContain('1.5')
    expect((screen.getByRole('button', { name: 'Show recorded lot' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Add purchase' }) as HTMLButtonElement).disabled).toBe(false)
    expect(postCalls).toBe(2)
    expect(posts[1].key).not.toBe(posts[0].key)
    expect(posts[0].body).toBe(posts[1].body)
    expect(posts[0].etag).toBe('"portfolio-api-0"')
    expect(posts[1].etag).toBe('"portfolio-api-1"')
    expect(overviewCalls).toBe(4)
  })

  it('uses GET-only identity revalidation after a definitive 404 and never auto-resubmits', async () => {
    let overviewCalls = 0
    let postCalls = 0
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.includes('/overview')) {
        overviewCalls += 1
        const body = capture.overview_no_snapshot.body
        return Promise.resolve(jsonResponse(body, 200, { ETag: `"portfolio-api-${overviewCalls - 1}"` }))
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        return Promise.resolve(jsonResponse({ error: { code: 'not_found' } }, 404))
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/no longer available.*reload holdings/i))
    expect(postCalls).toBe(1)
    expect(overviewCalls).toBe(1)
    expect((screen.getByRole('button', { name: 'Save purchase' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Reload holdings' }))
    await waitFor(() => expect(screen.getByText(/choose and review the investment again/i)).toBeTruthy())
    expect(postCalls).toBe(1)
    expect(overviewCalls).toBe(2)
  })

  it('retains an uncertain save through close and confirms the same attempt without a hidden POST on read recovery', async () => {
    let overviewCalls = 0
    let postCalls = 0
    const posts: Array<{ body: string; key: string; etag: string }> = []
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return Promise.resolve(jsonResponse({ error: { code: 'capture_read_failed' } }, 503))
        const body = overviewCalls === 1 ? capture.overview_no_snapshot.body : capture.overview_after_create.body
        return Promise.resolve(jsonResponse(body, 200, { ETag: overviewCalls === 1 ? '"portfolio-api-0"' : '"portfolio-api-1"' }))
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        const headers = new Headers(init.headers)
        posts.push({ body: String(init.body), key: headers.get('Idempotency-Key') || '', etag: headers.get('If-Match') || '' })
        if (postCalls === 1) return Promise.reject(new TypeError('capture connection lost'))
        const receipt = { ...capture.create.body, idempotency_key: headers.get('Idempotency-Key'), portfolio_revision: 1 }
        return Promise.resolve(jsonResponse(receipt, 201, { ...capture.create.headers, ETag: '"portfolio-api-1"' }))
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(screen.getByText(/Network uncertainty/i)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Retry same save' }))
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry same save' }))
    await waitFor(() => expect(document.querySelector('p.notice.success')?.textContent).toMatch(/confirmed on retry/i))
    expect(postCalls).toBe(2)
    expect(posts[1]).toEqual(posts[0])
    expect(document.querySelector('p.notice.success')?.textContent).toMatch(/Holdings could not be reloaded/i)
    expect(overviewCalls).toBe(2)
  })

  it('keeps a confirmed purchase when the follow-up GET fails and recovers with GET only', async () => {
    let overviewCalls = 0
    let postCalls = 0
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return Promise.resolve(jsonResponse({ error: { code: 'capture_read_failed' } }, 503))
        const body = overviewCalls === 1 ? capture.overview_no_snapshot.body : capture.overview_after_create.body
        return Promise.resolve(jsonResponse(body, 200, { ETag: overviewCalls === 1 ? '"portfolio-api-0"' : '"portfolio-api-1"' }))
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        const headers = new Headers(init.headers)
        const receipt = { ...capture.create.body, idempotency_key: headers.get('Idempotency-Key'), portfolio_revision: 1 }
        return Promise.resolve(jsonResponse(receipt, 201, { ...capture.create.headers, ETag: '"portfolio-api-1"' }))
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(screen.getByText(/Purchase recorded/i)).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Retry loading holdings' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading holdings' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry loading holdings' })).toBeNull())
    expect(screen.getByText(/Purchase recorded/i)).toBeTruthy()
    expect(postCalls).toBe(1)
    expect(overviewCalls).toBe(3)
  })

  it('keeps the unresolved purchase draft through an App overview loading transition before same-attempt recovery', async () => {
    let overviewCalls = 0
    let postCalls = 0
    let resolveLoadingRead: ((response: Response) => void) | undefined
    const recoveredOverviewSGD = { ...capture.overview_after_create.body, reporting_currency: 'SGD' }
    const recoveredOverviewMYR = capture.overview_after_create.body
    const posts: Array<{ body: string; key: string; etag: string }> = []
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return new Promise<Response>((resolve) => { resolveLoadingRead = resolve })
        const body = overviewCalls === 3 ? capture.overview_no_snapshot.body : overviewCalls === 1 ? capture.overview_no_snapshot.body : recoveredOverviewMYR
        const etag = overviewCalls === 3 || overviewCalls === 1 ? '"portfolio-api-0"' : '"portfolio-api-1"'
        return Promise.resolve(jsonResponse(body, 200, { ETag: etag }))
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        const headers = new Headers(init.headers)
        posts.push({ body: String(init.body), key: headers.get('Idempotency-Key') || '', etag: headers.get('If-Match') || '' })
        if (postCalls === 1) return Promise.reject(new TypeError('capture connection lost'))
        return Promise.resolve(jsonResponse({ ...capture.create.body, idempotency_key: headers.get('Idempotency-Key') }, 201, { ...capture.create.headers, ETag: '"portfolio-api-1"' }))
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      if (url.includes('/activity')) return Promise.resolve(jsonResponse({ items: [], has_more: false }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(screen.getByText(/Network uncertainty/i)).toBeTruthy())
    const pendingDialog = screen.getByRole('dialog')
    expect((within(pendingDialog).getByRole('combobox', { name: 'Investment already held' }) as HTMLSelectElement).value).toBe('lot-api')
    expect((within(pendingDialog).getByLabelText('Quantity (units)') as HTMLInputElement).value).toBe('1.5')
    expect((within(pendingDialog).getByLabelText('Unit cost (USD per unit)') as HTMLInputElement).value).toBe('10.00')
    expect((within(pendingDialog).getByLabelText('Quantity (units)') as HTMLInputElement).disabled).toBe(true)
    expect((within(pendingDialog).getByLabelText('Unit cost (USD per unit)') as HTMLInputElement).disabled).toBe(true)
    const reportingCurrency = document.querySelector<HTMLSelectElement>('#currency')
    expect(reportingCurrency).toBeTruthy()
    fireEvent.change(reportingCurrency as HTMLSelectElement, { target: { value: 'SGD' } })
    await waitFor(() => expect(overviewCalls).toBe(2))
    expect(resolveLoadingRead).toBeTypeOf('function')
    expect(screen.getByText(/unresolved holding change is retained in authorized memory/i)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Add purchase' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry same save' })).toBeNull()
    expect(postCalls).toBe(1)
    await act(async () => {
      resolveLoadingRead!(jsonResponse(recoveredOverviewSGD, 200, { ETag: '"portfolio-api-1"' }))
      await Promise.resolve()
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(screen.getByText(/unresolved holding change is retained in authorized memory/i)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Add purchase' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(postCalls).toBe(1)
    const returnedCurrency = document.querySelector<HTMLSelectElement>('#currency')
    fireEvent.change(returnedCurrency as HTMLSelectElement, { target: { value: 'MYR' } })
    await waitFor(() => expect(overviewCalls).toBe(3))
    fireEvent.click(screen.getByRole('button', { name: 'Retry same save' }))
    const retryDialog = await waitFor(() => screen.getByRole('dialog'))
    expect((within(retryDialog).getByRole('combobox', { name: 'Investment already held' }) as HTMLSelectElement).value).toBe('lot-api')
    expect((within(retryDialog).getByLabelText('Quantity (units)') as HTMLInputElement).value).toBe('1.5')
    expect((within(retryDialog).getByLabelText('Unit cost (USD per unit)') as HTMLInputElement).value).toBe('10.00')
    expect((within(retryDialog).getByLabelText('Quantity (units)') as HTMLInputElement).disabled).toBe(true)
    expect((within(retryDialog).getByLabelText('Unit cost (USD per unit)') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(within(retryDialog).getByRole('button', { name: 'Retry same save' }))
    await waitFor(() => expect(postCalls).toBe(2))
    await waitFor(() => expect(screen.getByText(/confirmed on retry/i)).toBeTruthy())
    expect(overviewCalls).toBe(4)
    expect(posts[1]).toEqual(posts[0])
    expect(document.querySelector(`[data-holding-lot-id="${capture.durable.new_lot_id}"]`)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Show recorded lot' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Add purchase' }) as HTMLButtonElement).disabled).toBe(false)
    expect(fetchMock.mock.calls.filter(([input, callInit]) => String(input).endsWith('/holdings') && callInit?.method === 'POST')).toHaveLength(2)
  })

  it('ignores a valid original App write when a replacement currency authority wins first', async () => {
    let overviewCalls = 0
    let postCalls = 0
    let resolvePost: ((response: Response) => void) | undefined
    const replacementOverview = { ...capture.overview_no_snapshot.body, reporting_currency: 'SGD', holdings: capture.overview_no_snapshot.body.holdings.map((holding) => ({ ...holding, quantity: '7.250', unit_cost: '2.00', cost_basis: '14.500' })) }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.includes('/overview')) { overviewCalls += 1; return Promise.resolve(jsonResponse(overviewCalls === 1 ? capture.overview_no_snapshot.body : replacementOverview, 200, { ETag: `\"portfolio-api-${overviewCalls - 1}\"` })) }
      if (url.endsWith('/holdings') && init?.method === 'POST') { postCalls += 1; return new Promise<Response>((resolve) => { resolvePost = resolve }) }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '\"capture-market-1\"', providers: [], instruments: [] }))
      if (url.includes('/activity')) return Promise.resolve(jsonResponse({ items: [], has_more: false }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(postCalls).toBe(1))
    fireEvent.change(document.querySelector<HTMLSelectElement>('#currency') as HTMLSelectElement, { target: { value: 'SGD' } })
    await waitFor(() => expect(overviewCalls).toBe(2))
    await waitFor(() => expect(screen.getByText('7.250')).toBeTruthy())
    const post = fetchMock.mock.calls.find(([input, callInit]) => String(input).endsWith('/holdings') && callInit?.method === 'POST')
    const key = new Headers(post?.[1]?.headers as HeadersInit).get('Idempotency-Key')
    const requestBody = JSON.parse(String(post?.[1]?.body))
    expect(requestBody).toEqual(expect.objectContaining({ instrument: { instrument_id: 'instrument-api' }, quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00', currency: 'USD' }))
    expect(capture.create.body.holding).toEqual(expect.objectContaining({ instrument_id: requestBody.instrument.instrument_id, quantity: requestBody.quantity, unit_cost: requestBody.unit_cost, cost_basis: requestBody.cost_basis, currency: requestBody.currency }))
    await act(async () => { resolvePost?.(jsonResponse({ ...capture.create.body, idempotency_key: key }, 201, { ...capture.create.headers, ETag: '\"portfolio-api-1\"' })); await Promise.resolve() })
    await act(async () => { await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(screen.getByText('7.250')).toBeTruthy()
    expect(screen.getByText(/Purchase recorded/i)).toBeTruthy()
    expect(postCalls).toBe(1)
  })

  it('does not let a valid original App write regain authority after sign-out and replacement sign-in', async () => {
    let overviewCalls = 0
    let postCalls = 0
    let originalPostInit: RequestInit | undefined
    let resolvePost: ((response: Response) => void) | undefined
    const replacementOverview = { ...capture.overview_no_snapshot.body, holdings: capture.overview_no_snapshot.body.holdings.map((holding) => ({ ...holding, quantity: '9.750', unit_cost: '4.00', cost_basis: '39.000' })) }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.endsWith('/auth/login')) return Promise.resolve(jsonResponse({ authenticated: true, csrf_token: 'replacement-csrf', expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() }))
      if (url.endsWith('/auth/logout')) return Promise.resolve(jsonResponse({ authenticated: false }))
      if (url.includes('/overview')) {
        overviewCalls += 1
        return Promise.resolve(jsonResponse(overviewCalls === 1 ? capture.overview_no_snapshot.body : replacementOverview, 200, { ETag: `"portfolio-api-${overviewCalls - 1}"` }))
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        originalPostInit = init
        return new Promise<Response>((resolve) => { resolvePost = resolve })
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      if (url.includes('/activity')) return Promise.resolve(jsonResponse({ items: [], has_more: false }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(postCalls).toBe(1))
    const originalPost = fetchMock.mock.calls.find(([input, callInit]) => String(input).endsWith('/holdings') && callInit?.method === 'POST')
    const originalKey = new Headers(originalPost?.[1]?.headers as HeadersInit).get('Idempotency-Key')
    expect(originalPostInit?.signal && (originalPostInit.signal as AbortSignal).aborted).toBe(false)
    expect(originalPost?.[1]?.body).toBe(capture.requests[2].body)
    expect(originalKey).toMatch(/^[0-9a-f]{32}$/)
    expect(JSON.parse(String(originalPost?.[1]?.body))).toEqual(expect.objectContaining({ instrument: { instrument_id: 'instrument-api' }, quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00', currency: 'USD' }))
    expect(capture.create.body.holding).toEqual(expect.objectContaining({ instrument_id: 'instrument-api', quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00', currency: 'USD' }))

    const signOut = document.querySelector<HTMLButtonElement>('.sign-out')
    expect(signOut).toBeTruthy()
    fireEvent.click(signOut as HTMLButtonElement)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(originalPostInit?.signal && (originalPostInit.signal as AbortSignal).aborted).toBe(true)
    expect(screen.queryByText(/Purchase recorded|Network uncertainty|Holdings changed/i)).toBeNull()

    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'replacement-user' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only-value' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(screen.getByText('9.750')).toBeTruthy())
    expect(screen.getByText('FIX')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '2.25' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '4.00' } })
    expect((screen.getByRole('button', { name: 'Save purchase' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByLabelText('Quantity (units)') as HTMLInputElement).value).toBe('2.25')
    expect((screen.getByLabelText('Unit cost (USD per unit)') as HTMLInputElement).value).toBe('4.00')

    expect(resolvePost).toBeTypeOf('function')
    await act(async () => {
      resolvePost!(jsonResponse({ ...capture.create.body, idempotency_key: originalKey }, 201, { ...capture.create.headers, ETag: '"portfolio-api-1"' }))
      await Promise.resolve()
    })
    await act(async () => { await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(screen.getByText('9.750')).toBeTruthy()
    expect(screen.getByText('FIX')).toBeTruthy()
    expect((screen.getByRole('combobox', { name: 'Investment already held' }) as HTMLSelectElement).value).toBe('lot-api')
    expect((screen.getByLabelText('Quantity (units)') as HTMLInputElement).value).toBe('2.25')
    expect((screen.getByLabelText('Unit cost (USD per unit)') as HTMLInputElement).value).toBe('4.00')
    expect((screen.getByRole('button', { name: 'Save purchase' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/Purchase recorded|Network uncertainty|Holdings changed/i)).toBeNull()
    expect(postCalls).toBe(1)
  })

  it('settles a valid original App read last after stale recovery is superseded by sign-out', async () => {
    let overviewCalls = 0
    let postCalls = 0
    let originalReadInit: RequestInit | undefined
    let resolveRecoveryRead: ((response: Response) => void) | undefined
    const originalOverview = capture.overview_after_create.body
    const replacementOverview = { ...capture.overview_no_snapshot.body, holdings: capture.overview_no_snapshot.body.holdings.map((holding) => ({ ...holding, lot_id: 'replacement-lot', instrument_id: 'replacement-instrument', symbol: 'NEW', quantity: '9.875', unit_cost: '4.00', cost_basis: '39.500' })) }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.endsWith('/auth/login')) return Promise.resolve(jsonResponse({ authenticated: true, csrf_token: 'replacement-csrf', expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() }))
      if (url.endsWith('/auth/logout')) return Promise.resolve(jsonResponse({}))
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) {
          originalReadInit = init
          return new Promise<Response>((resolve) => { resolveRecoveryRead = resolve })
        }
        return Promise.resolve(jsonResponse(overviewCalls === 1 ? capture.overview_no_snapshot.body : replacementOverview, 200, { ETag: overviewCalls === 1 ? capture.overview_no_snapshot.headers.ETag : '"portfolio-api-2"' }))
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        return Promise.resolve(jsonResponse({ error: { code: 'stale_revision' } }, 409))
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      if (url.includes('/activity')) return Promise.resolve(jsonResponse({ items: [], has_more: false }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-api' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(overviewCalls).toBe(2))
    expect(originalReadInit?.signal && (originalReadInit.signal as AbortSignal).aborted).toBe(false)
    expect(originalOverview.portfolio.id).toBe('portfolio-api')
    expect(originalOverview.reporting_currency).toBe('MYR')
    expect(originalOverview.holdings.some((holding) => holding.lot_id === capture.durable.new_lot_id)).toBe(true)
    const signOut = document.querySelector<HTMLButtonElement>('.sign-out')
    expect(signOut).toBeTruthy()
    fireEvent.click(signOut as HTMLButtonElement)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(originalReadInit?.signal && (originalReadInit.signal as AbortSignal).aborted).toBe(true)
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'replacement-user' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only-value' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(screen.getByText('9.875')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'replacement-lot' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '2.25' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '4.00' } })
    expect((screen.getByRole('button', { name: 'Save purchase' }) as HTMLButtonElement).disabled).toBe(false)
    expect(resolveRecoveryRead).toBeTypeOf('function')
    await act(async () => {
      resolveRecoveryRead!(jsonResponse(originalOverview, 200, { ETag: capture.overview_after_create.headers.ETag }))
      await Promise.resolve()
    })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(screen.getByText('9.875')).toBeTruthy()
    expect(screen.getAllByText('NEW').length).toBeGreaterThan(0)
    expect(document.querySelector('[data-holding-lot-id="replacement-lot"]')).toBeTruthy()
    expect(document.querySelector(`[data-holding-lot-id="${capture.durable.new_lot_id}"]`)).toBeNull()
    expect((screen.getByRole('combobox', { name: 'Investment already held' }) as HTMLSelectElement).value).toBe('replacement-lot')
    expect((screen.getByLabelText('Quantity (units)') as HTMLInputElement).value).toBe('2.25')
    expect((screen.getByLabelText('Unit cost (USD per unit)') as HTMLInputElement).value).toBe('4.00')
    expect((screen.getByRole('button', { name: 'Save purchase' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/Holdings changed|Purchase recorded|Network uncertainty/i)).toBeNull()
    expect(postCalls).toBe(1)
    expect(overviewCalls).toBe(3)
  })

  it('ignores a valid original App read after a newer replacement overview settles last', async () => {
    let overviewCalls = 0
    let originalReadInit: RequestInit | undefined
    let resolveOriginalRead: ((response: Response) => void) | undefined
    const originalOverview = { ...capture.overview_no_snapshot.body, reporting_currency: 'SGD' }
    const replacementOverview = { ...capture.overview_no_snapshot.body, reporting_currency: 'JPY', holdings: capture.overview_no_snapshot.body.holdings.map((holding) => ({ ...holding, quantity: '8.500', unit_cost: '3.00', cost_basis: '25.500' })) }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(jsonResponse(session))
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) {
          originalReadInit = init
          return new Promise<Response>((resolve) => { resolveOriginalRead = resolve })
        }
        return Promise.resolve(jsonResponse(overviewCalls === 1 ? capture.overview_no_snapshot.body : replacementOverview, 200, { ETag: `"portfolio-api-${overviewCalls - 1}"` }))
      }
      if (url.includes('/market-data')) return Promise.resolve(jsonResponse({ portfolio_id: 'portfolio-api', etag: '"capture-market-1"', providers: [], instruments: [] }))
      if (url.includes('/activity')) return Promise.resolve(jsonResponse({ items: [], has_more: false }))
      return Promise.resolve(jsonResponse({}))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add purchase' })).toBeTruthy())
    fireEvent.change(document.querySelector<HTMLSelectElement>('#currency') as HTMLSelectElement, { target: { value: 'SGD' } })
    await waitFor(() => expect(overviewCalls).toBe(2))
    expect(originalReadInit?.signal && (originalReadInit.signal as AbortSignal).aborted).toBe(false)
    fireEvent.change(document.querySelector<HTMLSelectElement>('#currency') as HTMLSelectElement, { target: { value: 'JPY' } })
    await waitFor(() => expect(overviewCalls).toBe(3))
    await waitFor(() => expect(screen.getByText('8.500')).toBeTruthy())
    expect(originalReadInit?.signal && (originalReadInit.signal as AbortSignal).aborted).toBe(true)
    expect(originalOverview.portfolio.id).toBe('portfolio-api')
    expect(originalOverview.reporting_currency).toBe('SGD')
    expect(originalOverview.holdings[0]).toEqual(expect.objectContaining({ lot_id: 'lot-api', instrument_id: 'instrument-api', quantity: '0.125', currency: 'USD' }))
    expect(resolveOriginalRead).toBeTypeOf('function')
    await act(async () => { resolveOriginalRead!(jsonResponse(originalOverview, 200, { ETag: '"portfolio-api-1"' })); await Promise.resolve() })
    await act(async () => { await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(screen.getByText('8.500')).toBeTruthy()
    expect(screen.getByText('FIX')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Add purchase' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/Invalid portfolio overview|stale portfolio scope/i)).toBeNull()
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith('/holdings') && init?.method === 'POST')).toHaveLength(0)
    expect(overviewCalls).toBe(3)
  })
})
