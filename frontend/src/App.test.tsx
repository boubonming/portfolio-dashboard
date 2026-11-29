import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-ignore Vitest runs this test in Node, whose built-in module is available at runtime.
import { createServer } from 'node:http'
import App, { compareDecimalStrings, formatDecimalForDisplay, formatMoneyForDisplay, isCSVContentType, safeCSVFilename, type PortfolioOverview } from './App'
import * as api from './api'
import { committedStyleRules, committedStyleSelectors, hasMatchingDeclaration, matchingStyleRules, installCommittedStyles } from './cssTestUtils'

const completeOverview: PortfolioOverview = {
  portfolio: { id: 'portfolio-default', name: 'Personal Portfolio', default_reporting_currency: 'MYR' },
  reporting_currency: 'MYR',
  snapshot: { state: 'complete', complete: true, as_of: '2026-01-02T12:00:00.000000000Z', calculation_version: 'test.v1', reporting_total: '100.5', subtotals: [] },
  holdings: [
    { lot_id: 'lot-a', symbol: 'AAA', name: 'AAA Fund', description: 'Distinct AAA instrument description', quantity: '2', currency: 'USD', unit_cost: '5', cost_basis: '10', latest_price: '50.5', latest_value: '101', reporting_value: '100.5', quote_source: 'fixture', freshness: { status: 'fresh' }, data_quality: [], missing_broker: false, missing_acquisition_date: false },
    { lot_id: 'lot-b', symbol: 'BBB', name: 'BBB Fund', quantity: '10', currency: 'SGD', unit_cost: '1', latest_price: '2', latest_value: '20', reporting_value: '20', freshness: { status: 'stale' }, data_quality: ['stale_dependency'], missing_broker: true, missing_acquisition_date: true },
  ],
}

const marketSetup = {
  portfolio_id: 'portfolio-default',
  etag: '\"setup-1\"',
  providers: [{ name: 'finnhub', configured: true, public: false }],
  instruments: [],
}

const strictMarketSetup = {
  portfolio_id: 'portfolio-default',
  etag: '\"strict-setup-1\"',
  providers: [{ name: 'coingecko', configured: true, public: true }, { name: 'open_exchange_rates', configured: true, public: false }],
  instruments: [{ instrument_id: 'instrument-a', symbol: 'AAA', currency: 'USD', mappings: [{ provider: 'coingecko', provider_symbol: 'aaa', quote_currency: 'USD', active_from: '2026-01-01T00:00:00.000000000Z' }] }],
}

function strictCompleteRefresh(): any {
  return {
    refresh: { refresh_id: 'refresh-1', portfolio_id: 'portfolio-default', status: 'complete', started_at: '2026-01-01T00:00:00.000000000Z', ended_at: '2026-01-01T00:00:01.000000000Z', observation_ids: ['quote-observation', 'fx-observation'], quote_observations: [{ id: 'quote-observation', instrument_id: 'instrument-a', symbol: 'AAA', currency: 'USD', source: 'coingecko' }], fx_observations: [{ id: 'fx-observation', base_currency: 'USD', quote_currency: 'MYR', source: 'open_exchange_rates' }], providers: [
      { provider: 'coingecko', status: 'complete', request_count: 1, succeeded_count: 1, failed_count: 0, missing_mapping_count: 0, observation_ids: ['quote-observation'], quote_observations: [{ id: 'quote-observation', instrument_id: 'instrument-a', symbol: 'AAA', currency: 'USD', source: 'coingecko' }], fx_observations: [], errors: [] },
      { provider: 'open_exchange_rates', status: 'complete', request_count: 1, succeeded_count: 1, failed_count: 0, missing_mapping_count: 0, observation_ids: ['fx-observation'], quote_observations: [], fx_observations: [{ id: 'fx-observation', base_currency: 'USD', quote_currency: 'MYR', source: 'open_exchange_rates' }], errors: [] },
    ] },
    snapshot: { snapshot_id: 'snapshot-1', portfolio_id: 'portfolio-default', calculation_version: 'phase-b.decimal.v1', created_at: '2026-01-01T00:00:02.000000000Z', as_of: '2026-01-01T00:00:01.000000000Z', complete: true, reporting_currency: 'MYR', reporting_total: '12', currencies: ['USD'], subtotals: [{ currency: 'USD', market_value: '10', cost_basis: '8', unrealised_pnl: '2' }], missing_count: 0, stale_count: 0, future_count: 0, invalid_count: 0, missing_dependencies: [], stale_dependencies: [], future_dependencies: [], invalid_dependencies: [], quote_ids: ['quote-observation'], fx_ids: ['fx-observation'], quote_observations: [{ id: 'quote-observation', instrument_id: 'instrument-a', symbol: 'AAA', currency: 'USD', source: 'coingecko' }], fx_observations: [{ id: 'fx-observation', base_currency: 'USD', quote_currency: 'MYR', source: 'open_exchange_rates' }], source_timestamps: ['2026-01-01T00:00:00.000000000Z', '2026-01-01T00:00:00.000000000Z'], presentation_timezone: 'Asia/Singapore' },
    complete: true, freshness_policy: 'quotes and FX must be no older than the configured 36h freshness window; incomplete data never becomes zero', missing_instruments: [],
  }
}

function strictIncompleteRefresh(): any {
  const response = strictCompleteRefresh()
  response.complete = false
  response.refresh.status = 'incomplete'
  response.refresh.providers[0].status = 'incomplete'
  response.refresh.providers[0].failed_count = 1
  response.refresh.providers[0].succeeded_count = 0
  response.refresh.providers[0].observation_ids = []
  response.refresh.providers[0].quote_observations = []
  response.refresh.providers[0].errors = ['missing mapping']
  response.refresh.observation_ids = ['fx-observation']
  response.refresh.quote_observations = []
  response.snapshot.complete = false
  delete response.snapshot.reporting_total
  response.snapshot.missing_count = 1
  response.snapshot.missing_dependencies = ['missing quote:instrument-a']
  response.snapshot.quote_ids = []
  response.snapshot.quote_observations = []
  response.snapshot.source_timestamps = ['2026-01-01T00:00:00.000000000Z']
  return response
}

const appReview = {
  review_id: 'review-app', portfolio_id: 'portfolio-default', snapshot_id: 'snap-1', calculation_version: 'test.v1',
  scope: { type: 'holding' as const, holding_ids: ['lot-c'], instrument_ids: ['instrument-c'] }, status: 'complete' as const, recommendation: 'hold' as const,
  rationale: 'App integration review', risks: [], counterarguments: [], conditions: [], metrics: [], sourced_facts: [{ statement: 'Fact', evidence_ids: ['evidence-app'] }], model_opinion: 'Opinion',
  evidence: [{ evidence_id: 'evidence-app', url: 'https://example.test/app', title: 'App source', published_at: null, accessed_at: '2026-01-02T12:00:00.000000000Z', availability: 'available' as const, freshness: 'current' as const, excerpt: 'Excerpt' }],
  model: { provider: 'local-ai', model: 'review-model', version: '1', runtime: 'hermes-environment' as const }, generated_at: '2026-01-02T12:00:00.000000000Z', submitted_at: '2026-01-02T12:00:00.000000000Z',
  submitted_by: { principal_id: 'machine-1', principal_type: 'machine' as const, permissions: ['reviews:write' as const] }, lifecycle: { historical_status: 'complete' as const, current_snapshot_id: 'snap-1', outdated: false },
}

const decimalSortOverview: PortfolioOverview = {
  ...completeOverview,
  holdings: [
    { ...completeOverview.holdings[0], lot_id: 'lot-two', symbol: 'TWO', latest_price: '2', latest_value: '2.004', unrealised_pnl: '2.004', reporting_value: '10.1' },
    { ...completeOverview.holdings[0], lot_id: 'lot-ten', symbol: 'TEN', latest_price: '10', latest_value: '10.02', unrealised_pnl: '10.02', reporting_value: '10.02' },
    { ...completeOverview.holdings[0], lot_id: 'lot-ten02', symbol: 'TEN02', latest_price: '10.02', latest_value: '10.101', unrealised_pnl: '10.101', reporting_value: '10' },
    { ...completeOverview.holdings[0], lot_id: 'lot-ten1', symbol: 'TEN1', latest_price: '10.1', latest_value: '10.100', unrealised_pnl: '10.100', reporting_value: '2' },
  ],
}

const pnlOverview: PortfolioOverview = {
  ...completeOverview,
  holdings: [
    { ...completeOverview.holdings[0], lot_id: 'lot-gain', symbol: 'GAIN', latest_price: undefined, unrealised_pnl: '10.1' },
    { ...completeOverview.holdings[0], lot_id: 'lot-loss', symbol: 'LOSS', unrealised_pnl: '-10' },
    { ...completeOverview.holdings[0], lot_id: 'lot-zero', symbol: 'ZERO', unrealised_pnl: '0.00' },
    { ...completeOverview.holdings[0], lot_id: 'lot-unavailable', symbol: 'UNAVAILABLE', unrealised_pnl: undefined, freshness: { status: 'missing' } },
  ],
}

const allocationOverview: PortfolioOverview = {
  ...completeOverview,
  allocation: {
    state: 'complete',
    coverage: { total_lots: 2, valued_lots: 2, missing_dependencies: 0, stale_dependencies: 0, invalid_dependencies: 0 },
    by_instrument: [
      { instrument_id: 'instrument-a', symbol: 'AAA', value: '80.25', percentage: '80.25' },
      { instrument_id: 'instrument-b', symbol: 'BBB', value: '20.25', percentage: '19.75' },
    ],
    by_source_currency: [
      { currency: 'MYR', value: '80.25', percentage: '80.25' },
      { currency: 'USD', value: '20.25', percentage: '19.75' },
    ],
  },
}

const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
const authenticatedSession = { ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'fixture-token', expires_at: expiresAt }) } as Response
function authenticatedFetch(handler: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).includes('/api/v1/auth/session') ? Promise.resolve(authenticatedSession) : handler(input, init))
}
function appResponse(body: unknown, status = 200) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response)
}

function appReviewFor(reviewID: string, overrides: Record<string, unknown> = {}) {
  return {
    ...appReview,
    review_id: reviewID,
    scope: { type: 'holding' as const, holding_ids: ['lot-a'], instrument_ids: ['instrument-a'] },
    ...overrides,
  }
}

function appThesis(lotId = 'lot-a', overrides: Record<string, unknown> = {}) {
  return {
    id: `thesis-${lotId}`, portfolio_id: 'portfolio-default', holding_id: lotId, instrument_id: `instrument-${lotId}`,
    summary: `Summary ${lotId}`, intended_holding_period: 'Long term', allocation_limit: null,
    reasons_to_hold: [], risks: [], reasons_to_sell: [], conditions_to_change: [], sources: [],
    revision: 1, revision_id: `revision-${lotId}`, updated_at: '2026-01-02T12:00:00.000000000Z', ...overrides,
  }
}

const activityCursor = 'Y3Vyc29yLW9uZS0xMjM'
function activityItem(id: string, occurredAt = '2026-01-02T11:00:00.000000000Z', overrides: Record<string, unknown> = {}) {
  return { id, portfolio_id: 'portfolio-default', action: 'market.quote.added', category: 'market', actor_category: 'administrative', occurred_at: occurredAt, summary: `Activity ${id}`, ...overrides }
}
function activityResponse(items: unknown[], hasMore = false, nextCursor?: string, status = 200) {
  const body = hasMore ? { items, has_more: true, next_cursor: nextCursor } : { items, has_more: false }
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response)
}
async function openActivity(fetchMock: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
  render(<App />)
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
  fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Activity' })).toBeTruthy())
}

async function flushEffects() {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve()
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Portfolio Dashboard', () => {
	it('accepts the exact backend CSV filename and falls back for malformed values', () => {
		expect(safeCSVFilename('attachment; filename="portfolio-export-MYR.csv"', 'USD')).toBe('portfolio-export-MYR.csv')
		expect(safeCSVFilename(String.raw`attachment; filename=\"portfolio-export-MYR.csv\"`, 'USD')).toBe('portfolio-export-USD.csv')
		expect(safeCSVFilename('attachment; filename="../../private.csv"', 'USD')).toBe('portfolio-export-USD.csv')
		expect(safeCSVFilename('attachment; filename="nested/private.csv"', 'USD')).toBe('portfolio-export-USD.csv')
		expect(safeCSVFilename(String.raw`attachment; filename="nested\private.csv"`, 'USD')).toBe('portfolio-export-USD.csv')
		expect(safeCSVFilename('attachment; filename="evil\r\nX.csv"', 'USD')).toBe('portfolio-export-USD.csv')
		expect(safeCSVFilename(`attachment; filename="${'a'.repeat(129)}.csv"`, 'USD')).toBe('portfolio-export-USD.csv')
	})

	it('downloads the selected reporting currency using the server filename and revokes its blob URL', async () => {
		let downloadedFilename = ''
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloadedFilename = this.download })
		const createObjectURL = vi.fn(() => 'blob:fixture')
		const revokeObjectURL = vi.fn()
		Object.assign(URL, { createObjectURL, revokeObjectURL })
		const fetchMock = vi.fn((input: RequestInfo | URL) => {
			const url = String(input)
			if (url.includes('/api/v1/portfolios/') && url.includes('/export.csv')) return Promise.resolve({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="portfolio-export-USD-20261014.csv"' }), blob: async () => new Blob(['portfolio_id\n']) } as Response)
			return Promise.resolve({ ok: true, status: 200, json: async () => url.includes('currency=USD') ? { ...completeOverview, reporting_currency: 'USD' } : completeOverview } as Response)
		})
		vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
		render(<App />)
		await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
		fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
		await waitFor(() => expect(screen.getByRole('button', { name: /download csv/i })).toBeTruthy())
		fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
		await waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce())
		const exportCall = fetchMock.mock.calls.find(([input]) => String(input).includes('/export.csv'))
		expect(String(exportCall?.[0])).toContain('currency=USD')
		expect(downloadedFilename).toBe('portfolio-export-USD-20261014.csv')
		await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:fixture'))
	})

	it('uses the rendered overview portfolio id and advertises CSV', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
	  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
	    const url = String(input)
	    if (url.includes('/export.csv')) return Promise.resolve({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/csv' }), blob: async () => new Blob(['ok']) } as unknown as Response)
	    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ...completeOverview, portfolio: { ...completeOverview.portfolio, id: 'portfolio-current' } }) } as Response)
	  })
	  vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
	  render(<App />)
	  await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
	  fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
	  await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/portfolios/portfolio-current/export.csv'))).toBe(true))
	  const exportCall = fetchMock.mock.calls.find(([input]) => String(input).includes('/export.csv'))
	  expect(new Headers(exportCall?.[1]?.headers as HeadersInit).get('Accept')).toBe('text/csv')
	})

	it('rejects a successful non-CSV response before blob creation', async () => {
	  const blob = vi.fn(async () => new Blob(['not csv']))
	  const createObjectURL = vi.fn(() => 'blob:invalid')
	  Object.assign(URL, { createObjectURL })
	  const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).includes('/export.csv')
	    ? Promise.resolve({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/html' }), blob } as unknown as Response)
	    : Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response))
	  vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
	  render(<App />)
	  await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
	  fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
	  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/CSV response/i))
	  expect(blob).not.toHaveBeenCalled()
	  expect(createObjectURL).not.toHaveBeenCalled()
	  })

	  it('fails closed without a valid rendered overview portfolio', async () => {
	  let resolveOverview: ((response: Response) => void) | undefined
	  const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).includes('/overview')
	    ? new Promise<Response>((resolve) => { resolveOverview = resolve })
	    : Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response))
	  vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
	  render(<App />)
	  await waitFor(() => expect(screen.getByRole('button', { name: /download csv/i })).toBeTruthy())
	  fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
	  expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/export.csv'))).toBe(false)
	  expect(screen.getByRole('alert').textContent).toMatch(/no valid portfolio overview/i)
	  resolveOverview?.({ ok: true, status: 200, json: async () => completeOverview } as Response)
	  })

	  it('keeps CSV download keyboard-accessible and announces preparation', async () => {
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
	  let resolveExport: ((response: Response) => void) | undefined
	  const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).includes('/export.csv')
	    ? new Promise<Response>((resolve) => { resolveExport = resolve })
	    : Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response))
	  vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
	  render(<App />)
	  await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
	  const button = screen.getByRole('button', { name: /download csv/i })
	  expect(button.getAttribute('type')).toBe('button')
	  button.focus()
	  fireEvent.keyDown(button, { key: 'Enter' })
	  fireEvent.keyUp(button, { key: 'Enter' })
	  button.click()
	  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/preparing csv/i))
	  resolveExport?.({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/csv' }), blob: async () => new Blob(['ok']) } as unknown as Response)
	  })

	  it('accepts CSV media type parameters only when syntactically valid', () => {
	  expect(isCSVContentType('TEXT/CSV; charset=utf-8')).toBe(true)
	  expect(isCSVContentType('text/csv; charset="utf-8"')).toBe(true)
	  expect(isCSVContentType('text/csv; charset')).toBe(false)
	  expect(isCSVContentType('text/csv; =utf-8')).toBe(false)
	  expect(isCSVContentType('text/html')).toBe(false)
	  expect(isCSVContentType(null)).toBe(false)
	  })

	  it.each([400, 403, 404, 500])('offers a retry after CSV HTTP %s and downloads once after success', async (status) => {
	  let exportAttempts = 0
	  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
	  const createObjectURL = vi.fn(() => 'blob:retry')
	  Object.assign(URL, { createObjectURL })
	  const fetchMock = vi.fn((input: RequestInfo | URL) => {
	    const url = String(input)
	    if (!url.includes('/export.csv')) return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
	    exportAttempts += 1
	    return exportAttempts === 1
	      ? Promise.resolve({ ok: false, status, headers: new Headers() } as Response)
	      : Promise.resolve({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/csv' }), blob: async () => new Blob(['ok']) } as Response)
	  })
	  vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
	  render(<App />)
	  await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
	  fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
	  await waitFor(() => expect(screen.getByRole('button', { name: /retry download/i })).toBeTruthy())
	  fireEvent.click(screen.getByRole('button', { name: /retry download/i }))
	  await waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce())
	  expect(exportAttempts).toBe(2)
	  expect(click).toHaveBeenCalledOnce()
	  })

	  it('offers a retry after a network failure and cleans up when click throws', async () => {
	  let exportAttempts = 0
	  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('download blocked') })
	  const createObjectURL = vi.fn(() => 'blob:throwing-download')
	  const revokeObjectURL = vi.fn()
	  Object.assign(URL, { createObjectURL, revokeObjectURL })
	  const fetchMock = vi.fn((input: RequestInfo | URL) => {
	    const url = String(input)
	    if (!url.includes('/export.csv')) return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
	    exportAttempts += 1
	    if (exportAttempts === 1) return Promise.reject(new Error('network unavailable'))
	    return Promise.resolve({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/csv' }), blob: async () => new Blob(['ok']) } as Response)
	  })
	  vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
	  render(<App />)
	  await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
	  fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
	  await waitFor(() => expect(screen.getByRole('button', { name: /retry download/i })).toBeTruthy())
	  fireEvent.click(screen.getByRole('button', { name: /retry download/i }))
	  await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:throwing-download'))
	  expect(document.querySelector('a[href="blob:throwing-download"]')).toBeNull()
	  expect(click).toHaveBeenCalledOnce()
	  })

	  it('prevents duplicate CSV requests while an export is pending', async () => {
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
		let resolveExport: ((response: Response) => void) | undefined
		const fetchMock = vi.fn((input: RequestInfo | URL) => {
			if (String(input).includes('/export.csv')) return new Promise<Response>((resolve) => { resolveExport = resolve })
			return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
		})
		vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
		render(<App />)
		await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
		const button = screen.getByRole('button', { name: /download csv/i })
		fireEvent.click(button)
		fireEvent.click(button)
		expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/export.csv'))).toHaveLength(1)
		expect(button.getAttribute('aria-busy')).toBe('true')
		expect(screen.getByRole('status').textContent).toMatch(/preparing csv/i)
		resolveExport?.({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/csv' }), blob: async () => new Blob(['ok']) } as Response)
	})

	it('aborts a pending export on unmount and ignores its late response', async () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
		const createObjectURL = vi.fn(() => 'blob:late-export')
		Object.assign(URL, { createObjectURL })
		let resolveExport: ((response: Response) => void) | undefined
		let exportSignal: AbortSignal | undefined
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).includes('/export.csv')
			? (exportSignal = init?.signal as AbortSignal, new Promise<Response>((resolve) => { resolveExport = resolve }))
			: Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response))
		vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
		render(<App />)
		await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
		fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
		expect(resolveExport).toBeDefined()
		cleanup()
		expect(exportSignal?.aborted).toBe(true)
		resolveExport?.({ ok: true, status: 200, headers: new Headers({ 'Content-Disposition': 'attachment; filename="portfolio-export-MYR.csv"' }), blob: async () => new Blob(['late']) } as Response)
		await flushEffects()
		expect(createObjectURL).not.toHaveBeenCalled()
		expect(click).not.toHaveBeenCalled()
	})

	it('clears private data and focuses login when CSV export returns 401', async () => {
		const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).includes('/export.csv')
			? Promise.resolve({ ok: false, status: 401, headers: new Headers(), blob: async () => new Blob() } as Response)
			: Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response))
		vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
		render(<App />)
		await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
		fireEvent.click(screen.getByRole('button', { name: /download csv/i }))
		await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
		expect(document.activeElement).toBe(screen.getByLabelText('Username'))
	})

  it('restores focus to the exact remounted same-symbol lot button after closing its thesis', async () => {
    const sameSymbolOverview = {
      ...completeOverview,
      holdings: [
        { ...completeOverview.holdings[0], lot_id: 'lot-a', symbol: 'SAME' },
        { ...completeOverview.holdings[0], lot_id: 'lot-c', symbol: 'SAME' },
      ],
    }
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).includes('/thesis')
      ? Promise.resolve({ ok: false, status: 404, json: async () => ({}) } as Response)
      : Promise.resolve({ ok: true, status: 200, json: async () => sameSymbolOverview } as Response))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const lotAButton = screen.getByRole('button', { name: 'Open thesis for SAME lot lot-a' })
    const lotCButton = screen.getByRole('button', { name: 'Open thesis for SAME lot lot-c' })
    fireEvent.click(lotCButton)
    await waitFor(() => expect(screen.getByRole('heading', { name: /investment thesis.*same/i })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Close thesis' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open thesis for SAME lot lot-c' })))
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Open thesis for SAME lot lot-a' }))
  })

  it('loads top-level reviews unfiltered, sends the exact same-symbol lot, and restores Back focus', async () => {
    const sameSymbolOverview = {
      ...completeOverview,
      holdings: [
        { ...completeOverview.holdings[0], lot_id: 'lot-a', symbol: 'SAME' },
        { ...completeOverview.holdings[0], lot_id: 'lot-c', symbol: 'SAME' },
      ],
    }
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/reviews')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [appReview], has_more: false }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => sameSymbolOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'View review details' })).toBeTruthy())
    const globalReviewsCall = fetchMock.mock.calls.find(([input]) => String(input).includes('/reviews'))
    expect(String(globalReviewsCall?.[0])).not.toContain('holding_id=')
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    const lotC = screen.getByRole('button', { name: 'View reviews for SAME lot lot-c' })
    fireEvent.click(lotC)
    await waitFor(() => expect(screen.getByText('Filtered to exact lot lot-c')).toBeTruthy())
    const filteredCall = fetchMock.mock.calls.filter(([input]) => String(input).includes('/reviews')).at(-1)
    expect(String(filteredCall?.[0])).toContain('holding_id=lot-c')
    fireEvent.click(screen.getByRole('button', { name: 'Back to holdings' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View reviews for SAME lot lot-c' }))
  })

  it('changes server-backed review status and lifecycle filters from the full authenticated App', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).includes('/reviews')
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [appReview], has_more: false }) } as Response)
      : Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'View review details' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Review status'), { target: { value: 'complete' } })
    fireEvent.change(screen.getByLabelText('Review lifecycle'), { target: { value: 'false' } })
    await waitFor(() => {
      const url = String(fetchMock.mock.calls.filter(([input]) => String(input).includes('/reviews')).at(-1)?.[0])
      expect(url).toContain('status=complete')
      expect(url).toContain('outdated=false')
      expect(url).not.toContain('cursor=')
    })
  })

  it('clears an old review lot filter when clean thesis navigation opens global Reviews', async () => {
    const filteredReview = { ...appReview, scope: { type: 'holding' as const, holding_ids: ['lot-a'], instrument_ids: ['instrument-a'] } }
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/reviews')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [filteredReview], has_more: false }) } as Response)
      if (url.includes('/thesis')) return Promise.resolve({ ok: false, status: 404, json: async () => ({}) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View reviews for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByText('Filtered to exact lot lot-a')).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /Investment thesis/ })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reviews' })).toBeTruthy())
    expect(screen.queryByText(/Filtered to exact lot/)).toBeNull()
    const globalCall = fetchMock.mock.calls.filter(([input]) => String(input).includes('/reviews')).at(-1)
    expect(String(globalCall?.[0])).not.toContain('holding_id=')
    fireEvent.click(screen.getByRole('button', { name: 'Back to holdings' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Holdings' })))
  })

  it('does not replay a pending thesis tab exit after sign-out and session retry', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(authenticatedSession)
      if (url.includes('/api/v1/auth/logout')) return Promise.resolve({ ok: false, status: 503, json: async () => ({}) } as Response)
      if (url.includes('/api/v1/auth/login')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'fixture-token-2', expires_at: expiresAt }) } as Response)
      if (url.includes('/thesis')) return Promise.resolve({ ok: true, status: 200, json: async () => appThesis() } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Draft before sign-out' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep editing' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Retry session check' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /Investment thesis/ })).toBeTruthy())
    expect(screen.getByRole('heading', { name: /Investment thesis/ })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Activity' })).toBeNull()
  })

  it('shows a loading state while the typed API request is pending', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    render(<App />)
    expect(screen.getByRole('status').textContent).toMatch(/loading portfolio/i)
  })

  it('opens on the first-class Holdings destination and keeps Overview focused on valuation', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => completeOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    expect(screen.getByRole('tab', { name: 'Holdings' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByText('Overview', { selector: '.eyebrow' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Add holding' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Holdings' })).toBeNull()
  })

  it('does not treat untouched provider suggestions as unsaved navigation work', async () => {
    const suggestionSetup = {
      ...marketSetup,
      instruments: [{ instrument_id: 'instrument-a', symbol: 'AAA', description: 'AAA mapping fixture', currency: 'USD', mappings: [] }],
    }
    const fetchMock = authenticatedFetch((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data/discover')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ portfolio_id: 'portfolio-default', etag: '"setup-1"', results: [{ instrument_id: 'instrument-a', status: 'candidates', provider: 'finnhub', attempted_providers: ['finnhub'], candidates: [{ provider: 'finnhub', identifier: 'AAA', symbol: 'AAA', name: 'AAA provider listing', currency: 'USD' }], diagnostic: 'candidate' }] }) } as Response)
      if (url.includes('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => suggestionSetup } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Market data' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByText(/Suggested by finnhub/)).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    expect(screen.queryByRole('alertdialog', { name: /Unsaved Market Data mapping/i })).toBeNull()
  })

  it('guards navigation while a committed mapping save is pending even without owner edits', async () => {
    const committedSetup = {
      ...marketSetup,
      instruments: [{ instrument_id: 'instrument-a', symbol: 'AAA', description: 'AAA mapping fixture', currency: 'USD', mappings: [{ provider: 'finnhub', provider_symbol: 'AAA', quote_currency: 'USD', active_from: '2026-01-01T00:00:00.000000000Z', provenance: 'fixture' }] }],
    }
    let resolveSave: ((response: Response) => void) | undefined
    const fetchMock = authenticatedFetch((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data/mappings')) return new Promise<Response>((resolve) => { resolveSave = resolve })
      if (url.includes('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => committedSetup } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Market data' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save all mappings' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Save all mappings' }))
    await waitFor(() => expect(resolveSave).toBeDefined())
    await waitFor(() => expect(screen.getByText('Saving mappings…')).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    await waitFor(() => expect(screen.getByRole('alertdialog', { name: /Unsaved Market Data mapping/i }).textContent).toMatch(/pending/i))
    resolveSave?.({ ok: true, status: 200, json: async () => ({ status: 'saved', etag: '"setup-2"', outcomes: [{ instrument_id: 'instrument-a', status: 'saved', mapping: { id: 'mapping-a', instrument_id: 'instrument-a', provider: 'finnhub', provider_symbol: 'AAA', quote_currency: 'USD', active_from: '2026-01-01T00:00:00.000000000Z', provenance: 'fixture', created_at: '2026-01-01T00:00:00.000000000Z' } }] }) } as Response)
  })

  it('does not call a confirmed current-read mapping unsaved after its receipt is visible', async () => {
    const initialSetup = {
      ...marketSetup,
      instruments: [{ instrument_id: 'instrument-a', symbol: 'AAA', description: 'AAA mapping fixture', currency: 'USD', mappings: [] }],
    }
    const committedSetup = {
      ...initialSetup,
      etag: '"setup-2"',
      instruments: [{ ...initialSetup.instruments[0], mappings: [{ provider: 'finnhub', provider_symbol: 'AAA', quote_currency: 'USD', active_from: '2026-01-01T00:00:00.000000000Z', provenance: 'fixture' }] }],
    }
    let marketReads = 0
    const fetchMock = authenticatedFetch((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data/mappings')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ status: 'saved', etag: '"setup-2"', outcomes: [{ instrument_id: 'instrument-a', status: 'saved', mapping: { id: 'mapping-a', instrument_id: 'instrument-a', provider: 'finnhub', provider_symbol: 'AAA', quote_currency: 'USD', active_from: '2026-01-01T00:00:00.000000000Z', provenance: 'fixture', created_at: '2026-01-01T00:00:00.000000000Z' } }] }) } as Response)
      if (url.endsWith('/market-data/discover')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ portfolio_id: 'portfolio-default', etag: '"setup-1"', results: [] }) } as Response)
      if (url.includes('/market-data')) { marketReads += 1; return Promise.resolve({ ok: true, status: 200, json: async () => marketReads === 1 ? initialSetup : committedSetup } as Response) }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Market data' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByPlaceholderText('Exact listing / coin ID')).toBeTruthy())
    const row = screen.getAllByRole('row')[1]
    fireEvent.change(within(row).getByRole('combobox'), { target: { value: 'finnhub' } })
    fireEvent.change(within(row).getByPlaceholderText('Exact listing / coin ID'), { target: { value: 'AAA' } })
    fireEvent.change(within(row).getByPlaceholderText('Where you verified it'), { target: { value: 'fixture' } })
    fireEvent.click(within(row).getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Save all mappings' }))
    await waitFor(() => expect(screen.getByText('Mappings saved')).toBeTruthy())
    await waitFor(() => expect(marketReads).toBeGreaterThan(1))
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    expect(screen.queryByRole('alertdialog', { name: /Unsaved Market Data mapping/i })).toBeNull()
  })

  it('protects an edited Market Data mapping when navigation is requested', async () => {
    const marketDraftSetup = {
      ...marketSetup,
      instruments: [{ instrument_id: 'instrument-a', symbol: 'AAA', description: 'AAA mapping fixture', currency: 'USD', mappings: [] }],
    }
    const fetchMock = authenticatedFetch((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data/discover')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ portfolio_id: 'portfolio-default', etag: '"setup-1"', results: [{ instrument_id: 'instrument-a', status: 'no_result', attempted_providers: ['finnhub'], candidates: [], diagnostic: 'No candidate' }] }) } as Response)
      if (url.includes('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => marketDraftSetup } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByPlaceholderText('Exact listing / coin ID')).toBeTruthy())
    const identifier = screen.getByPlaceholderText('Exact listing / coin ID')
    fireEvent.change(identifier, { target: { value: 'owner-edited-id' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    expect(screen.getByRole('heading', { name: /unsaved market data mapping/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByDisplayValue('owner-edited-id')).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits and leave' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByPlaceholderText('Exact listing / coin ID')).toBeTruthy())
    expect(screen.queryByDisplayValue('owner-edited-id')).toBeNull()
  })

  it('clears a stale lot scope when global Reviews navigation is deferred by Market Data', async () => {
    const marketDraftSetup = {
      ...marketSetup,
      instruments: [{ instrument_id: 'instrument-a', symbol: 'AAA', description: 'AAA mapping fixture', currency: 'USD', mappings: [] }],
    }
    const fetchMock = authenticatedFetch((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/reviews')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [appReview], has_more: false }) } as Response)
      if (url.endsWith('/market-data/discover')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ portfolio_id: 'portfolio-default', etag: '"setup-1"', results: [] }) } as Response)
      if (url.includes('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => marketDraftSetup } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'View reviews for AAA lot lot-a' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View reviews for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByText('Filtered to exact lot lot-a')).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByPlaceholderText('Exact listing / coin ID')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText('Exact listing / coin ID'), { target: { value: 'owner-edited-id' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(screen.getByRole('alertdialog', { name: /Unsaved Market Data mapping/i })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits and leave' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reviews' })).toBeTruthy())
    expect(screen.queryByText(/Filtered to exact lot/)).toBeNull()
    const globalCall = fetchMock.mock.calls.filter(([input]) => String(input).includes('/reviews')).at(-1)
    expect(String(globalCall?.[0])).not.toContain('holding_id=')
    fireEvent.click(screen.getByRole('button', { name: 'Back to holdings' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Holdings' })))
  })

  it('keeps the holdings table and actions in one compact surface', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => completeOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('table', { name: 'Holdings' })).toBeTruthy())
    const table = screen.getByRole('table', { name: 'Holdings' })
    expect(table.closest('.holdings-surface')?.querySelector('button[aria-label="Actions for AAA lot lot-a"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Archive lot/i })).toBeNull()
  })

  it('keeps the committed stylesheet scoped and selector-aware', () => {
    const removeStyles = installCommittedStyles()
    try {
      const selectors = committedStyleSelectors()
      expect(selectors.some((selector) => /^(?:table|thead|tbody|tr|th|td)$/.test(selector.trim()))).toBe(false)
      expect(committedStyleRules().some(({ selectorText, cssText }) => /^(?:button|input|select|textarea)$/.test(selectorText.trim()) && /(?:background|border|padding|outline)\s*:/.test(cssText))).toBe(false)
      expect(selectors.some((selector) => selector.includes('.activity-card') && selector.includes(':not(.MuiButtonBase-root)'))).toBe(true)
      expect(selectors.some((selector) => selector.includes('.allocation-table') && selector.includes(':is(th, td)'))).toBe(true)
      expect(selectors.some((selector) => selector.includes('.market-data-table') && selector.includes(':is(th, td)'))).toBe(true)
      const allocationTable = document.createElement('table')
      allocationTable.className = 'allocation-table'
      const allocationRules = matchingStyleRules(allocationTable)
      expect(allocationRules.some(({ cssText }) => cssText.includes('border-collapse'))).toBe(true)
      expect(allocationRules.some(({ cssText }) => cssText.includes('table-layout'))).toBe(false)
    } finally {
      removeStyles()
    }
  })

  it('binds raw controls and long allocation values to scoped rules while excluding MUI primitives', async () => {
    const removeStyles = installCommittedStyles()
    const allocation = allocationOverview.allocation!
    const fetchMock = authenticatedFetch((input) => String(input).includes('/activity')
      ? activityResponse([activityItem('style-activity')], true, activityCursor)
      : Promise.resolve({ ok: true, status: 200, json: async () => ({ ...allocationOverview, allocation: { ...allocation, by_instrument: [{ ...allocation.by_instrument![0]!, symbol: 'LONG-SYMBOL-'.repeat(12), value: '1234567890.123456789012345678901234567890', percentage: '80.250000000000000000000000000000' }], by_source_currency: [{ ...allocation.by_source_currency![0]!, value: '9876543210.987654321098765432109876543210', percentage: '19.750000000000000000000000000000' }] } }) } as Response))
    vi.stubGlobal('fetch', fetchMock)
    try {
      render(<App />)
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
      fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
      await waitFor(() => expect(screen.getAllByRole('table', { name: 'Allocation detail, also available without color' })).toHaveLength(1))
      const allocationTables = document.querySelectorAll<HTMLTableElement>('.allocation-table')
      expect(allocationTables).toHaveLength(2)
      const allocationCells = Array.from(document.querySelectorAll('.allocation-table th, .allocation-table td'))
      expect(allocationCells.some((cell) => cell.textContent?.includes('LONG-SYMBOL-'.repeat(12)))).toBe(true)
      expect(allocationCells.filter((cell) => cell.classList.contains('numeric')).every((cell) => hasMatchingDeclaration(cell, 'overflow-wrap', 'anywhere'))).toBe(true)
      expect(allocationCells.filter((cell) => cell.classList.contains('numeric')).every((cell) => hasMatchingDeclaration(cell, 'white-space', 'normal'))).toBe(true)
      expect(allocationCells.every((cell) => hasMatchingDeclaration(cell, 'border', '1px'))).toBe(true)

      fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Activity' })).toBeTruthy())
      const activityButton = screen.getByRole('button', { name: 'Load more activity' })
      expect(hasMatchingDeclaration(activityButton, 'background', '#172322')).toBe(true)
      activityButton.focus()
      expect(hasMatchingDeclaration(activityButton, 'outline', '3px', 'focus-visible')).toBe(true)

      fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
      await waitFor(() => expect(screen.getByRole('table', { name: 'Holdings' })).toBeTruthy())
      const reportingCurrency = screen.getByRole('combobox', { name: /reporting currency/i })
      expect(reportingCurrency.classList).toContain('MuiNativeSelect-select')
      expect(reportingCurrency.classList).toContain('MuiInputBase-input')
      const legacyControlScopes = /(?:activity-card|reviews-card|review-detail|thesis-surface|market-data-card|holding-mutation-card|confirmation-dialog)/
      expect(matchingStyleRules(reportingCurrency).some(({ selectorText }) => legacyControlScopes.test(selectorText))).toBe(false)
      expect(hasMatchingDeclaration(reportingCurrency, 'background', '#172322')).toBe(false)
      expect(hasMatchingDeclaration(reportingCurrency, 'border', '1px solid #41615d')).toBe(false)
      expect(hasMatchingDeclaration(reportingCurrency, 'padding', '.55rem .7rem')).toBe(false)
      reportingCurrency.focus()
      expect(hasMatchingDeclaration(reportingCurrency, 'border-color', '#75d5c7', 'focus-visible')).toBe(false)
      expect(hasMatchingDeclaration(reportingCurrency, 'outline', '3px solid #75d5c7', 'focus-visible')).toBe(false)
      const muiElements = [
        document.querySelector('.MuiToolbar-root'),
        screen.getByRole('button', { name: 'Add holding' }),
        screen.getByRole('tab', { name: 'Holdings' }),
        screen.getByRole('textbox', { name: /filter holdings/i }),
        screen.getByRole('table', { name: 'Holdings' }).querySelector('td'),
      ].filter((element): element is Element => Boolean(element))
      expect(muiElements.every((element) => matchingStyleRules(element).every(({ selectorText }) => !/(?:activity-card|reviews-card|review-detail|thesis-surface|market-data-card|holding-mutation-card|confirmation-dialog|allocation-table|market-data-table)/.test(selectorText)))).toBe(true)
    } finally {
      removeStyles()
    }
  })

  it('uses the compact authenticated header and binds each row menu to its lot identity', async () => {
    const duplicateLots = { ...completeOverview, holdings: [
      { ...completeOverview.holdings[0], lot_id: 'lot-first', symbol: 'SAME' },
      { ...completeOverview.holdings[0], lot_id: 'lot-second', symbol: 'SAME' },
    ] }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => duplicateLots } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Actions for SAME lot/ })).toHaveLength(2))
    expect(screen.queryByText('Private workspace')).toBeNull()
    expect(screen.queryByText('Read-only holdings and immutable valuation snapshots.')).toBeNull()
    const header = document.querySelector('.app-header')
    expect(header).toBeTruthy()
    const headerElement = header as HTMLElement
    expect(within(headerElement).getByRole('navigation', { name: 'Portfolio views' }).className).toContain('view-nav')
    const signOut = within(headerElement).getByRole('button', { name: 'Sign out' })
    expect(signOut.className).toContain('sign-out')
    expect(headerElement.className).toContain('MuiAppBar-root')
    expect(headerElement.querySelector('.MuiToolbar-dense')).toBeTruthy()
    expect(headerElement.querySelector('.MuiTabs-root')).toBeTruthy()
    expect(headerElement.querySelectorAll('.MuiTab-root')).toHaveLength(6)
    expect(within(headerElement).getAllByRole('tab')).toHaveLength(6)
    expect(headerElement.querySelectorAll('.nav-compat-button')).toHaveLength(0)
    expect(within(headerElement).queryAllByRole('button', { name: /^(Overview|Holdings|Activity|Reviews|Market data)$/ })).toHaveLength(0)
    expect(screen.getByRole('tab', { name: 'Holdings' }).getAttribute('aria-selected')).toBe('true')
    const triggers = screen.getAllByRole('button', { name: /Actions for SAME lot/ })
    fireEvent.click(triggers[1])
    expect(screen.getByRole('menu').getAttribute('data-archive-menu-lot-id')).toBe('lot-second')
    expect(screen.getByRole('menuitem', { name: 'Archive holding' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(triggers[1]))
  })

  it('routes Market Data without schedule requests and Settings to the portfolio schedule surface', async () => {
    const schedule = { portfolio_id: 'portfolio-default', enabled: true, cron: '0 5 * * *', timezone: 'Asia/Singapore', reporting_currency: '', revision: 0, updated_at: null, source: 'environment', etag: `"${'a'.repeat(64)}"`, effective: true, degraded: false, runtime_status: 'active' }
    const fetchMock = authenticatedFetch((input) => {
      const url = String(input)
      if (url.endsWith('/market-data/schedule')) return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => schedule } as Response)
      if (url.endsWith('/market-data/discover')) return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => ({ portfolio_id: 'portfolio-default', etag: '"setup-1"', results: [] }) } as Response)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => marketSetup } as Response)
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Market data' })).toBeTruthy())
    expect(screen.queryByRole('heading', { name: 'Market refresh schedule' })).toBeNull()
    expect(document.querySelectorAll('#portfolio-content')).toHaveLength(1)
    expect(document.querySelector('#portfolio-content')?.tagName).toBe('H1')
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/market-data/schedule'))).toHaveLength(0)
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy())
    expect(document.querySelectorAll('#portfolio-content')).toHaveLength(1)
    expect(document.querySelector('#portfolio-content')?.tagName).toBe('H1')
    expect(screen.getByRole('tab', { name: 'Settings' }).getAttribute('aria-selected')).toBe('true')
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Market refresh schedule' })).toBeTruthy())
    expect(screen.getByLabelText('Schedule revision').classList.contains('schedule-revision')).toBe(true)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/market-data/schedule'))).toHaveLength(1)
    expect(String(fetchMock.mock.calls.find(([input]) => String(input).endsWith('/market-data/schedule'))?.[0])).toContain('/portfolios/portfolio-default/market-data/schedule')
    for (const tabName of ['Activity', 'Reviews']) {
      fireEvent.click(screen.getByRole('tab', { name: tabName }))
      await waitFor(() => expect(screen.getByRole('tab', { name: tabName }).getAttribute('aria-selected')).toBe('true'))
      expect(document.querySelectorAll('#portfolio-content')).toHaveLength(1)
      expect(document.querySelector('#portfolio-content')?.tagName).toBe('H1')
    }
  })

  it('renders the migrated Holdings controls and table with MUI semantics', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => pnlOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('table', { name: 'Holdings' })).toBeTruthy())
    expect(document.querySelector('.MuiPaper-root.toolbar')).toBeTruthy()
    expect(document.querySelector('.MuiFormControl-root')).toBeTruthy()
    expect(document.querySelector('.MuiTableContainer-root')).toBeTruthy()
    const holdingsRegion = screen.getByRole('region', { name: 'Holdings table horizontal scroll region' })
    expect(holdingsRegion).toHaveProperty('tabIndex', 0)
    expect(holdingsRegion.querySelector('.holding-identity-cell')).toBeTruthy()
    expect(document.querySelector('.skip-link')?.getAttribute('href')).toBe('#portfolio-content')
    expect(document.getElementById('portfolio-content')?.tagName).toBe('H1')
    expect(document.querySelectorAll('.MuiTableSortLabel-root')).toHaveLength(9)
    expect(document.querySelectorAll('.direction-icon .MuiSvgIcon-root').length).toBeGreaterThan(0)
    expect(screen.queryByText('Gain', { selector: ':not(.visually-hidden)' })).toBeNull()
    const holdingsTab = screen.getByRole('tab', { name: 'Holdings' })
    const overviewTab = screen.getByRole('tab', { name: 'Overview' })
    holdingsTab.focus()
    fireEvent.keyDown(holdingsTab, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(overviewTab)
    await waitFor(() => expect(overviewTab.getAttribute('aria-selected')).toBe('true'))
    await waitFor(() => expect(screen.getByText('Overview', { selector: '.eyebrow' })).toBeTruthy())
    fireEvent.keyDown(overviewTab, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(holdingsTab)
    await waitFor(() => expect(holdingsTab.getAttribute('aria-selected')).toBe('true'))
    await waitFor(() => expect(screen.getByRole('table', { name: 'Holdings' })).toBeTruthy())
  })

  it('tears down holding mutation controls when navigating away and remounts them on Holdings', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => completeOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
    expect(screen.getByRole('heading', { name: 'Add one holding' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(screen.queryByRole('heading', { name: 'Add one holding' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Add one holding' })).toBeNull()
  })

  it('opens Add holding in a transient dialog and restores focus on Escape', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => completeOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
    const add = screen.getByRole('button', { name: 'Add holding' })
    fireEvent.click(add)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Add one holding' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(add))
  })

  it('renders every inline validation key with a scoped field and full-toolbar label/help associations', async () => {
    const invalidCases: Array<{ label: string; value: string }> = [
      { label: 'Symbol', value: '' },
      { label: 'Instrument currency', value: 'usd' },
      { label: 'Description (optional)', value: 'x'.repeat(257) },
      { label: 'Asset type (optional)', value: '!' },
      { label: 'Exchange (optional)', value: '!' },
      { label: 'Quantity', value: '0' },
      { label: 'Unit cost', value: 'not-a-decimal' },
      { label: 'Cost basis', value: '11' },
      { label: 'Holding currency', value: 'usd' },
      { label: 'Account ID (optional)', value: 'not valid' },
      { label: 'Acquisition date (optional)', value: '2024-02-30' },
    ]
    for (const invalid of invalidCases) {
      cleanup()
      const validationFetch = authenticatedFetch(() => Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-7"' }), json: async () => completeOverview } as Response))
      vi.stubGlobal('fetch', validationFetch)
      render(<App />)
      await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
      for (const [label, value] of [['Symbol', 'NEW'], ['Instrument currency', 'USD'], ['Quantity', '2'], ['Unit cost', '5'], ['Cost basis', '10'], ['Holding currency', 'USD']] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } })
      fireEvent.change(screen.getByLabelText(invalid.label), { target: { value: invalid.value } })
      fireEvent.click(screen.getByRole('button', { name: 'Create holding' }))
      const target = screen.getByLabelText(invalid.label)
      expect(target.id).not.toBe('currency')
      expect(target.getAttribute('aria-describedby')).toContain(`${target.id}-helper-text`)
      await waitFor(() => expect(target.getAttribute('aria-invalid')).toBe('true'))
      expect(document.activeElement).toBe(target)
      expect(screen.getByText(/Fix the highlighted fields before creating the holding/i)).toBeTruthy()
      expect(validationFetch.mock.calls.filter(([input, init]) => String(input).endsWith('/holdings') && init?.method === 'POST')).toHaveLength(0)
      expect(document.querySelectorAll('[id]').length).toBe(new Set(Array.from(document.querySelectorAll('[id]')).map((element) => element.id)).size)
    }

    cleanup()
    const validationFetch = authenticatedFetch(() => Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-7"' }), json: async () => completeOverview } as Response))
    vi.stubGlobal('fetch', validationFetch)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
    fireEvent.click(screen.getByLabelText('Existing instrument ID'))
    fireEvent.change(screen.getByLabelText('Instrument ID'), { target: { value: 'not valid' } })
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Unit cost'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Cost basis'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Holding currency'), { target: { value: 'USD' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create holding' }))
    const instrumentID = screen.getByLabelText('Instrument ID')
    expect(instrumentID.id).toBe('instrument-id')
    expect(instrumentID.getAttribute('aria-describedby')).toContain('instrument-id-helper-text')
    await waitFor(() => expect(instrumentID.getAttribute('aria-invalid')).toBe('true'))
    expect(document.activeElement).toBe(instrumentID)
    const describedIDs = instrumentID.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) || []
    expect(describedIDs).toContain('instrument-id-helper-text')
    expect(describedIDs.map((id) => document.getElementById(id)).every((node) => node?.isConnected)).toBe(true)
    expect(screen.getByText(/Enter the immutable instrument ID/i)).toBeTruthy()
    expect(document.querySelectorAll('[id]').length).toBe(new Set(Array.from(document.querySelectorAll('[id]')).map((element) => element.id)).size)
    expect(validationFetch.mock.calls.filter(([input, init]) => String(input).endsWith('/holdings') && init?.method === 'POST')).toHaveLength(0)
  }, 30000)

  it('shows the full-App Add receipt and focuses it while the follow-up Holdings read is pending', async () => {
    let overviewCalls = 0
    let resolveFollowUp: ((response: Response) => void) | undefined
    const addReceipt = {
      operation: 'create', result: 'applied', holding: {
        portfolio_id: 'portfolio-default', holding_id: 'lot-app-new', instrument_id: 'instrument-app-new', symbol: 'APPNEW',
        quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD', account_id: null, acquisition_date: null,
        lifecycle: 'active', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: null,
      }, portfolio_revision: 8, snapshot_state: 'stale', current_snapshot_id: 'snapshot-1',
      actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-app',
      activity_event_id: 'activity-app', idempotency_key: '',
    }
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 1) return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-7"' }), json: async () => completeOverview } as Response)
        return new Promise<Response>((resolve) => { resolveFollowUp = resolve })
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') return Promise.resolve({ ok: true, status: 201, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({ ...addReceipt, idempotency_key: new Headers(init.headers as HeadersInit).get('Idempotency-Key') }) } as Response)
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
    for (const [label, value] of [['Symbol', 'APPNEW'], ['Instrument currency', 'USD'], ['Quantity', '2'], ['Unit cost', '5'], ['Cost basis', '10'], ['Holding currency', 'USD']] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: 'Create holding' }))
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith('/holdings') && init?.method === 'POST')).toHaveLength(1))
    const receiptStatus = () => screen.getAllByRole('status').find((node) => node.textContent?.includes('Holding added')) as HTMLElement
    await waitFor(() => expect(receiptStatus().textContent).toMatch(/Holding added.*APPNEW.*2 units.*lot lot-app-new/i))
    expect(document.activeElement).toBe(receiptStatus())
    expect(receiptStatus().textContent).toMatch(/valuation snapshot is stale/i)
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith('/holdings') && init?.method === 'POST')).toHaveLength(1)
    resolveFollowUp?.({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => completeOverview } as Response)
    await waitFor(() => expect(receiptStatus().textContent).toMatch(/Holding added/i))
  })

  it('renders complete snapshots, flags, filtering and currency changes', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const response = url.includes('currency=USD') ? { ...completeOverview, reporting_currency: 'USD' } : completeOverview
      return Promise.resolve({ ok: true, json: async () => response } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(screen.getByText('100.5 MYR')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    await waitFor(() => expect(screen.getByText(/Distinct AAA instrument description/)).toBeTruthy())
    expect(screen.getByText('Source unit cost')).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /cost basis/i })).toBeTruthy()
    expect(screen.getAllByText('10').length).toBeGreaterThan(0)
    expect(screen.getByText(/stale_dependency/i)).toBeTruthy()
    expect(screen.getAllByText('Missing').length).toBeGreaterThan(0)
    fireEvent.change(screen.getByLabelText(/filter holdings/i), { target: { value: 'AAA' } })
    expect(screen.getByText('AAA')).toBeTruthy()
    expect(screen.queryByText('BBB')).toBeNull()
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('currency=USD'), expect.anything()))
  })

  it('compares decimals exactly, including values that lexical ordering gets wrong', () => {
    expect(compareDecimalStrings('2', '10')).toBeLessThan(0)
    expect(compareDecimalStrings('10.02', '10.1')).toBeLessThan(0)
    expect(compareDecimalStrings('-2', '-10')).toBeGreaterThan(0)
    expect(compareDecimalStrings('1.000', '1')).toBe(0)
  })

  it('formats tiny nonzero money with a signed compact marker and preserves exact strings', () => {
    expect(formatMoneyForDisplay('0', 'USD')).toBe('0 USD')
    expect(formatMoneyForDisplay('0.00125', 'USD')).toBe('<0.01 USD')
    expect(formatMoneyForDisplay('0.009', 'USD')).toBe('<0.01 USD')
    expect(formatMoneyForDisplay('-0.00125', 'USD')).toBe('−<0.01 USD')
    expect(formatMoneyForDisplay('-0.009', 'USD')).toBe('−<0.01 USD')
    expect(formatMoneyForDisplay('10.0001', 'USD')).toBe('10 USD')
    expect(formatMoneyForDisplay('0.00125', 'USD', true)).toBe('0.00125 USD')
    expect(formatMoneyForDisplay('-0.00125', 'USD', true)).toBe('-0.00125 USD')
    expect(formatMoneyForDisplay.toString()).not.toMatch(/Number|parseFloat|toFixed|Math\\./)
  })

  it('shows truthful Holdings valuation context, source time, raw quality and exact amounts', async () => {
    const s2Overview: PortfolioOverview = {
      ...completeOverview,
      snapshot: { ...completeOverview.snapshot, state: 'incomplete', complete: false, as_of: '2026-01-02T12:00:00.000000000Z', reporting_total: undefined },
      holdings: [{ ...completeOverview.holdings[0], quantity: '0.125', unit_cost: '0.00125', cost_basis: '10.0001', latest_price: '-0.00125', latest_value: '0.00125', unrealised_pnl: '0.00125', reporting_value: undefined, quote_source: 'fixture-feed', freshness: { status: 'fresh', market_at: '2026-01-02T11:30:00.000000000Z' }, data_quality: ['delayed_source'] }],
    }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => s2Overview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Incomplete' })).toBeTruthy()
    expect(screen.getByText('As of 2026-01-02 12:00:00 UTC · Completeness describes valuation coverage, not wall-clock freshness.')).toBeTruthy()
    expect(screen.getByText('Reporting values: MYR')).toBeTruthy()
    expect(screen.getAllByText('<0.01 USD').length).toBeGreaterThan(0)
    expect(screen.getAllByText('−<0.01 USD').length).toBeGreaterThan(0)
    expect(screen.getByText('Source: fixture-feed')).toBeTruthy()
    expect(screen.getByText('Market time: 2026-01-02 11:30:00 UTC')).toBeTruthy()
    expect(screen.getByText('delayed_source')).toBeTruthy()
    expect(screen.queryByText('0 USD')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show exact amounts' }))
    expect(screen.getByRole('button', { name: 'Use compact amounts' })).toBeTruthy()
    expect(screen.getAllByText('0.00125 USD').length).toBeGreaterThan(0)
    expect(screen.getAllByText('-0.00125 USD').length).toBeGreaterThan(0)
    expect(screen.getByText('0.125')).toBeTruthy()
  })

  it('treats a stale complete snapshot as incomplete after holdings change', async () => {
    const staleOverview: PortfolioOverview = {
      ...completeOverview,
      snapshot: { ...completeOverview.snapshot, state: 'stale', complete: true },
      holdings: completeOverview.holdings.map((holding) => ({ ...holding, unrealised_pnl: '5', freshness: { status: 'fresh' } })),
    }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => staleOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Incomplete' })).toBeTruthy()
    expect(screen.getByText(/Holdings changed after this snapshot; reporting values and P\/L are withheld/)).toBeTruthy()
    expect(screen.getAllByText('Withheld')).toHaveLength(2)
    expect(screen.getAllByText('Unavailable')).toHaveLength(2)
    expect(screen.queryByText('100.5 MYR')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(screen.getByText('Incomplete valuation')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Valuation is out of date' })).toBeTruthy()
    expect(screen.getByText(/Reporting total and P\/L are intentionally withheld/)).toBeTruthy()
    expect(screen.queryByText('No immutable snapshot yet')).toBeNull()
    expect(screen.queryByText('100.5 MYR')).toBeNull()
  })

  it('does not relabel stale reporting values during a currency transition', async () => {
    let resolveUSD: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes('currency=USD')) return new Promise<Response>((resolve) => { resolveUSD = resolve })
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Complete' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(screen.getByText(/Updating to USD; existing amounts remain labeled MYR/)).toBeTruthy())
    expect(screen.getByRole('columnheader', { name: /reporting value \(MYR\)/i })).toBeTruthy()
    expect(screen.getByText('100.5 MYR')).toBeTruthy()
    resolveUSD?.({ ok: true, json: async () => ({ ...completeOverview, reporting_currency: 'USD' }) } as Response)
    await waitFor(() => expect(screen.getByRole('columnheader', { name: /reporting value \(USD\)/i })).toBeTruthy())
    expect(screen.getByText('100.5 USD')).toBeTruthy()
  })

  it('separates first-run empty Holdings from filtered-empty recovery', async () => {
    const emptyOverview = { ...completeOverview, holdings: [], snapshot: { state: 'no_snapshot' as const, complete: false, subtotals: [] } }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => emptyOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByText('No holdings yet. Add your first holding to begin.')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy()

    cleanup()
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, json: async () => String(input).includes('currency=USD') ? { ...completeOverview, reporting_currency: 'USD' } : completeOverview } as Response))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /sort by latest price/i }))
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(screen.getByRole('columnheader', { name: /reporting value \(USD\)/i })).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/filter holdings/i), { target: { value: 'NO_MATCH' } })
    expect(screen.getByText('No holdings match this filter.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear filter' })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /latest price/i }).getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
    const filterInput = screen.getByLabelText(/filter holdings/i) as HTMLInputElement
    expect(filterInput.value).toBe('')
    expect(screen.getByText('AAA')).toBeTruthy()
    expect((screen.getByLabelText(/reporting currency/i) as HTMLSelectElement).value).toBe('USD')
  })

  it('renders no-snapshot Holdings context with unavailable valuation time and source time', async () => {
    const noSnapshot = { ...completeOverview, snapshot: { state: 'no_snapshot' as const, complete: false, subtotals: [] }, holdings: [{ ...completeOverview.holdings[0], quote_source: undefined, freshness: { status: 'missing' } }] }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => noSnapshot } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'No valuation snapshot' })).toBeTruthy())
    expect(screen.getByText('As of Not available · Completeness describes valuation coverage, not wall-clock freshness.')).toBeTruthy()
    expect(screen.getByText('Source: Unavailable')).toBeTruthy()
    expect(screen.getByText('Market time: Unavailable')).toBeTruthy()
    expect(screen.queryByText('No holdings match this filter.')).toBeNull()
  })

  it('compares exact sort order in both directions when compact values collide', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => decimalSortOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    const rows = () => within(screen.getByRole('table', { name: 'Holdings' })).getAllByRole('row').slice(1).map((row) => within(row).getByRole('rowheader').querySelector('strong')?.textContent)
    const header = screen.getByRole('columnheader', { name: /latest market value/i })
    fireEvent.click(screen.getByRole('button', { name: /sort by latest market value/i }))
    expect(rows()).toEqual(['TWO', 'TEN', 'TEN1', 'TEN02'])
    expect(header.getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(screen.getByRole('button', { name: /sort by latest market value/i }))
    expect(rows()).toEqual(['TEN02', 'TEN1', 'TEN', 'TWO'])
    expect(header.getAttribute('aria-sort')).toBe('descending')
  })

  it('formats monetary decimals exactly to at most two places with ties away from zero', () => {
    const cases: Array<[string, string]> = [
      ['0', '0'],
      ['12', '12'],
      ['12.3', '12.3'],
      ['12.30', '12.3'],
      ['12.345', '12.35'],
      ['12.344', '12.34'],
      ['12.3450', '12.35'],
      ['-12.345', '-12.35'],
      ['-12.344', '-12.34'],
      ['0.005', '0.01'],
      ['-0.005', '-0.01'],
      ['-0.004', '0'],
      ['999.999', '1000'],
      ['-999.999', '-1000'],
      ['999999999999999999999999999999.995', '1000000000000000000000000000000'],
    ]
    for (const [input, expected] of cases) expect(formatDecimalForDisplay(input)).toBe(expected)
    expect(formatDecimalForDisplay.toString()).not.toMatch(/Number|parseFloat|toFixed|Math\\./)
  })

  it('exposes accessible active sort state for value columns', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => completeOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const priceHeader = screen.getByRole('columnheader', { name: /latest price/i })
    expect(priceHeader.getAttribute('aria-sort')).toBe('none')
    fireEvent.click(screen.getByRole('button', { name: /sort by latest price/i }))
    expect(priceHeader.getAttribute('aria-sort')).toBe('ascending')
    fireEvent.click(screen.getByRole('button', { name: /sort by latest price/i }))
    expect(priceHeader.getAttribute('aria-sort')).toBe('descending')
    expect(screen.getByRole('columnheader', { name: /reporting value/i }).getAttribute('aria-sort')).toBe('none')
    expect(screen.getByRole('columnheader', { name: /freshness/i })).toBeTruthy()
  })

  it('renders exact decimal row ordering for latest price, market value, P/L and reporting value', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => decimalSortOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const holdingsTable = () => screen.getByRole('table', { name: 'Holdings' })
    const rowSymbols = () => within(holdingsTable()).getAllByRole('row').slice(1).map((row) => within(row).getByRole('rowheader').querySelector('strong')?.textContent)
    const latestPriceHeader = screen.getByRole('columnheader', { name: /latest price/i })
    const reportingValueHeader = screen.getByRole('columnheader', { name: /reporting value/i })

    fireEvent.click(screen.getByRole('button', { name: /sort by latest price/i }))
    expect(latestPriceHeader.getAttribute('aria-sort')).toBe('ascending')
    expect(rowSymbols()).toEqual(['TWO', 'TEN', 'TEN02', 'TEN1'])
    fireEvent.click(screen.getByRole('button', { name: /sort by latest price/i }))
    expect(latestPriceHeader.getAttribute('aria-sort')).toBe('descending')
    expect(rowSymbols()).toEqual(['TEN1', 'TEN02', 'TEN', 'TWO'])

    const latestValueHeader = screen.getByRole('columnheader', { name: /latest market value/i })
    expect(decimalSortOverview.holdings[2].latest_value).not.toBe(decimalSortOverview.holdings[3].latest_value)
    expect(formatDecimalForDisplay(decimalSortOverview.holdings[2].latest_value ?? '')).toBe('10.1')
    expect(formatDecimalForDisplay(decimalSortOverview.holdings[3].latest_value ?? '')).toBe('10.1')
    fireEvent.click(screen.getByRole('button', { name: /sort by latest market value/i }))
    expect(latestValueHeader.getAttribute('aria-sort')).toBe('ascending')
    expect(rowSymbols()).toEqual(['TWO', 'TEN', 'TEN1', 'TEN02'])
    fireEvent.click(screen.getByRole('button', { name: /sort by latest market value/i }))
    expect(latestValueHeader.getAttribute('aria-sort')).toBe('descending')
    expect(rowSymbols()).toEqual(['TEN02', 'TEN1', 'TEN', 'TWO'])

    const pnlHeader = screen.getByRole('columnheader', { name: /unrealised p\/l/i })
    expect(decimalSortOverview.holdings[2].unrealised_pnl).not.toBe(decimalSortOverview.holdings[3].unrealised_pnl)
    expect(formatDecimalForDisplay(decimalSortOverview.holdings[2].unrealised_pnl ?? '')).toBe('10.1')
    expect(formatDecimalForDisplay(decimalSortOverview.holdings[3].unrealised_pnl ?? '')).toBe('10.1')
    fireEvent.click(screen.getByRole('button', { name: /sort by unrealised p\/l/i }))
    expect(pnlHeader.getAttribute('aria-sort')).toBe('ascending')
    expect(rowSymbols()).toEqual(['TWO', 'TEN', 'TEN1', 'TEN02'])
    fireEvent.click(screen.getByRole('button', { name: /sort by unrealised p\/l/i }))
    expect(pnlHeader.getAttribute('aria-sort')).toBe('descending')
    expect(rowSymbols()).toEqual(['TEN02', 'TEN1', 'TEN', 'TWO'])

    fireEvent.click(screen.getByRole('button', { name: /sort by reporting value/i }))
    expect(reportingValueHeader.getAttribute('aria-sort')).toBe('ascending')
    expect(latestPriceHeader.getAttribute('aria-sort')).toBe('none')
    expect(rowSymbols()).toEqual(['TEN1', 'TEN02', 'TEN', 'TWO'])
    fireEvent.click(screen.getByRole('button', { name: /sort by reporting value/i }))
    expect(reportingValueHeader.getAttribute('aria-sort')).toBe('descending')
    expect(rowSymbols()).toEqual(['TWO', 'TEN', 'TEN02', 'TEN1'])
  })

  it('renders accessible P/L status and sorts signed exact decimals with unavailable values withheld', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => pnlOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(screen.getByText('10.1 USD')).toBeTruthy()
    expect(screen.getByText('Gain').className).toContain('visually-hidden')
    expect(screen.getByText('-10 USD')).toBeTruthy()
    expect(screen.getAllByText('Loss').every((element) => element.className.includes('visually-hidden'))).toBe(true)
    expect(screen.getByText('0 USD')).toBeTruthy()
    expect(screen.getAllByText('Break-even').every((element) => element.className.includes('visually-hidden'))).toBe(true)
    expect(screen.getByText('Unavailable').className).toContain('pnl-unavailable')
    expect(screen.queryByText('Unavailable')?.className).not.toMatch(/pnl-(gain|loss|break-even)/)
    const holdingsRows = within(screen.getByRole('table', { name: 'Holdings' })).getAllByRole('row').slice(1)
    const rowFor = (symbol: string) => holdingsRows.find((row) => within(row).getByRole('rowheader').querySelector('strong')?.textContent === symbol)
    expect(rowFor('GAIN')?.querySelector('.pnl-gain')).toBeTruthy()
    expect(rowFor('GAIN')?.querySelectorAll('td')[4]?.querySelector('.pnl-gain, .pnl-loss, .pnl-break-even')).toBeNull()
    expect(rowFor('GAIN')?.querySelectorAll('td')[6]?.querySelector('.pnl-gain')).toBeTruthy()
    expect(rowFor('LOSS')?.querySelector('.pnl-loss')).toBeTruthy()
    expect(rowFor('ZERO')?.querySelector('.pnl-break-even')).toBeTruthy()
    expect(rowFor('UNAVAILABLE')?.querySelector('.pnl-gain')).toBeNull()

    const holdingsTable = () => screen.getByRole('table', { name: 'Holdings' })
    const rowSymbols = () => within(holdingsTable()).getAllByRole('row').slice(1).map((row) => within(row).getByRole('rowheader').querySelector('strong')?.textContent)
    fireEvent.click(screen.getByRole('button', { name: /sort by unrealised p\/l/i }))
    expect(rowSymbols()).toEqual(['UNAVAILABLE', 'LOSS', 'ZERO', 'GAIN'])
    fireEvent.click(screen.getByRole('button', { name: /sort by unrealised p\/l/i }))
    expect(rowSymbols()).toEqual(['GAIN', 'ZERO', 'LOSS', 'UNAVAILABLE'])
  })

  it('splits latest market value and uses left-side directional icons without visible status subtitles', async () => {
    const presentationOverview: PortfolioOverview = {
      ...completeOverview,
      holdings: [
        { ...completeOverview.holdings[0], lot_id: 'lot-gain', symbol: 'GAIN', latest_price: '10.005', latest_value: '100.005', unrealised_pnl: '1.005' },
        { ...completeOverview.holdings[0], lot_id: 'lot-loss', symbol: 'LOSS', latest_price: '9.995', latest_value: '99.995', unrealised_pnl: '-1.005' },
        { ...completeOverview.holdings[0], lot_id: 'lot-zero', symbol: 'ZERO', latest_price: '8.004', latest_value: '80.004', unrealised_pnl: '0' },
        { ...completeOverview.holdings[0], lot_id: 'lot-missing', symbol: 'MISSING', latest_price: undefined, latest_value: undefined, unrealised_pnl: undefined, freshness: { status: 'missing' } },
      ],
    }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => presentationOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())

    expect(screen.getByRole('columnheader', { name: /latest price/i })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: /latest market value/i })).toBeTruthy()
    expect(screen.getAllByRole('columnheader', { name: /latest/i })).toHaveLength(2)
    expect(screen.queryByText('Gain', { selector: ':not(.visually-hidden)' })).toBeNull()
    expect(screen.queryByText('Loss', { selector: ':not(.visually-hidden)' })).toBeNull()
    expect(screen.queryByText('Break-even', { selector: ':not(.visually-hidden)' })).toBeNull()

    const rows = within(screen.getByRole('table', { name: 'Holdings' })).getAllByRole('row').slice(1)
    const rowFor = (symbol: string) => rows.find((row) => within(row).getByRole('rowheader').querySelector('strong')?.textContent === symbol)!
    const price = (row: HTMLElement) => within(row).getAllByRole('cell')[4]
    const marketValue = (row: HTMLElement) => within(row).getAllByRole('cell')[5]
    const pnl = (row: HTMLElement) => within(row).getAllByRole('cell')[6]

    expect(price(rowFor('GAIN')).textContent).toContain('10.01')
    expect(marketValue(rowFor('GAIN')).textContent).toBe('100.01 USD')
    expect(pnl(rowFor('GAIN')).textContent).toContain('1.01 USD')
    expect(price(rowFor('GAIN')).querySelector('.direction-icon')?.textContent).toBe('↑')
    expect(pnl(rowFor('GAIN')).querySelector('.direction-icon')?.textContent).toBe('↑')
    expect(price(rowFor('GAIN')).querySelector('.direction-icon')?.nextElementSibling?.className).toContain('visually-hidden')
    expect(pnl(rowFor('GAIN')).querySelector('.direction-icon')?.nextElementSibling?.textContent).toBe('Gain')
    expect(price(rowFor('LOSS')).querySelector('.direction-icon')?.textContent).toBe('↓')
    expect(pnl(rowFor('LOSS')).querySelector('.direction-icon')?.textContent).toBe('↓')
    expect(price(rowFor('ZERO')).querySelector('.direction-icon')?.textContent).toBe('→')
    expect(pnl(rowFor('ZERO')).querySelector('.direction-icon')?.textContent).toBe('→')
    expect(price(rowFor('MISSING')).querySelector('.direction-icon')).toBeNull()
    expect(pnl(rowFor('MISSING')).querySelector('.direction-icon')).toBeNull()
    expect(marketValue(rowFor('MISSING')).textContent).toBe('—')
  })

  it('renders exact per-lot P/L even when the global response is incomplete', async () => {
    const incomplete = { ...pnlOverview, snapshot: { ...pnlOverview.snapshot, state: 'incomplete' as const, complete: false } }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => incomplete } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(screen.getAllByText('Unavailable')).toHaveLength(1)
    expect(screen.getAllByText(/Gain/)).toHaveLength(1)
    expect(screen.getAllByText(/Loss/)).toHaveLength(2)
    expect(screen.getAllByText(/Break-even/)).toHaveLength(2)
  })

  it('reloads Holdings after a successfully committed incomplete refresh', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, status: 200, json: async () => String(input).endsWith('/market-data') ? marketSetup : completeOverview } as Response))
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockResolvedValue({
      refresh: { portfolio_id: 'portfolio-default' },
      snapshot: { portfolio_id: 'portfolio-default', reporting_currency: 'MYR' },
      complete: false,
      missing_instruments: [],
    } as unknown as Awaited<ReturnType<typeof api.refreshMarketData>>)
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const overviewCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByText(/valuation is incomplete; usable per-lot values were loaded/i)).toBeTruthy())
    expect(refreshSpy).toHaveBeenCalledOnce()
    expect(refreshSpy.mock.calls[0]?.[0]).toBe('portfolio-default')
    expect(refreshSpy.mock.calls[0]?.[5]).toEqual(marketSetup)
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/portfolios/portfolio-default/market-data'))).toBe(true)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length).toBe(overviewCallsBefore + 1)
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Market data' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Refresh prices' })).toBeNull()
  })

  it('reloads Holdings and announces a complete refresh', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, status: 200, json: async () => String(input).endsWith('/market-data') ? marketSetup : completeOverview } as Response))
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockResolvedValue({
      refresh: { portfolio_id: 'portfolio-default' },
      snapshot: { portfolio_id: 'portfolio-default', reporting_currency: 'MYR' },
      complete: true,
      missing_instruments: [],
    } as unknown as Awaited<ReturnType<typeof api.refreshMarketData>>)
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(screen.getAllByRole('button', { name: 'Refresh prices' })).toHaveLength(1)
    const overviewCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
    expect(refreshSpy).toHaveBeenCalledOnce()
    expect(refreshSpy.mock.calls[0]?.[0]).toBe('portfolio-default')
    expect(refreshSpy.mock.calls[0]?.[5]).toEqual(marketSetup)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length).toBe(overviewCallsBefore + 1)
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Market data' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Refresh prices' })).toBeNull()
  })

  it.each([
    ['a foreign quote witness', (response: ReturnType<typeof strictCompleteRefresh>) => { response.refresh.providers[0].quote_observations[0].instrument_id = 'instrument-foreign' }],
    ['a foreign FX witness', (response: ReturnType<typeof strictCompleteRefresh>) => { response.refresh.providers[1].fx_observations[0].base_currency = 'EUR' }],
    ['a foreign missing instrument', (response: ReturnType<typeof strictCompleteRefresh>) => { response.complete = false; response.refresh.status = 'incomplete'; response.refresh.providers[0].status = 'incomplete'; response.refresh.providers[0].failed_count = 1; response.refresh.providers[0].succeeded_count = 0; response.refresh.providers[0].observation_ids = []; response.refresh.providers[0].quote_observations = []; response.refresh.providers[0].errors = ['missing mapping']; response.refresh.observation_ids = ['fx-observation']; response.refresh.quote_observations = []; response.snapshot.complete = false; delete response.snapshot.reporting_total; response.snapshot.missing_count = 1; response.snapshot.missing_dependencies = ['missing quote:instrument-a']; response.snapshot.quote_ids = []; response.snapshot.quote_observations = []; response.snapshot.source_timestamps = ['2026-01-01T00:00:00.000000000Z']; response.missing_instruments = ['FOREIGN (USD)'] }],
  ])('rejects a setup-bound refresh response containing %s before reload or success', async (_name, mutate) => {
    const response = strictCompleteRefresh()
    mutate(response)
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.endsWith('/market-data') ? strictMarketSetup : url.includes('/market-data/refresh') ? response : completeOverview
      return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const overviewCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Invalid market refresh response/))
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/portfolios/portfolio-default/market-data'))).toBe(true)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/market-data/refresh'))).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length).toBe(overviewCallsBefore)
    expect(screen.queryByText(/Prices refreshed/)).toBeNull()
  })

  it('accepts a valid setup-bound complete refresh through the production Holdings path', async () => {
    const response = strictCompleteRefresh()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.endsWith('/market-data') ? strictMarketSetup : url.includes('/market-data/refresh') ? response : completeOverview
      return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const overviewCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length).toBe(overviewCallsBefore + 1)
  })

  it('accepts a valid setup-bound incomplete refresh through the production Holdings path', async () => {
    const response = strictIncompleteRefresh()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.endsWith('/market-data') ? strictMarketSetup : url.includes('/market-data/refresh') ? response : completeOverview
      return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByText(/valuation is incomplete; usable per-lot values were loaded/i)).toBeTruthy())
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview'))).toHaveLength(2)
  })

  it('retains an uncertain refresh and retries the same canonical request', async () => {
    const response = strictCompleteRefresh()
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.endsWith('/market-data') ? strictMarketSetup : completeOverview
      return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response)
    })
    const refreshSpy = vi.spyOn(api, 'refreshMarketData')
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce(response)
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Refresh details' })).toBeTruthy())
    const retryButton = within(screen.getByRole('region', { name: 'Refresh details' })).getByRole('button', { name: 'Retry same refresh' })
    fireEvent.click(retryButton)
    await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
    expect(refreshSpy).toHaveBeenCalledTimes(2)
    expect(refreshSpy.mock.calls[1]?.[2]).toBe(refreshSpy.mock.calls[0]?.[2])
    expect(refreshSpy.mock.calls[1]?.[5]).toEqual(strictMarketSetup)
  })

  it('retains a settled uncertain refresh across a currency change and blocks a new attempt', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const response = url.includes('currency=USD') ? { ...completeOverview, reporting_currency: 'USD' } : completeOverview
      return Promise.resolve({ ok: true, status: 200, json: async () => url.endsWith('/market-data') ? marketSetup : response } as Response)
    })
    const refreshSpy = vi.spyOn(api, 'refreshMarketData')
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce(strictCompleteRefresh() as unknown as Awaited<ReturnType<typeof api.refreshMarketData>>)
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Refresh details' })).toBeTruthy())
    const firstKey = refreshSpy.mock.calls[0]?.[2]
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(screen.getByText(/return to MYR to retry the same refresh/i)).toBeTruthy())
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry same refresh' })[0])
    expect(refreshSpy).toHaveBeenCalledOnce()
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'MYR' } })
    await waitFor(() => expect(screen.getByRole('region', { name: 'Refresh details' })).toBeTruthy())
    fireEvent.click(within(screen.getByRole('region', { name: 'Refresh details' })).getByRole('button', { name: 'Retry same refresh' }))
    await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
    expect(refreshSpy).toHaveBeenCalledTimes(2)
    expect(refreshSpy.mock.calls[1]?.[2]).toBe(firstKey)
  })

  it('restores GET-only recovery after a pending retry is canceled by currency scope change', async () => {
    let overviewCalls = 0
    let resolveRetryRead: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => strictMarketSetup } as Response)
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return Promise.reject(new Error('read unavailable'))
        if (overviewCalls === 3) return new Promise<Response>((resolve) => { resolveRetryRead = resolve })
        if (url.includes('currency=USD')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ ...completeOverview, reporting_currency: 'USD' }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockResolvedValue(strictCompleteRefresh())
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByText('Prices refreshed, but Holdings could not be reloaded. Retry loading Holdings; do not repeat this refresh.')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View refresh details' }))
    fireEvent.click(within(screen.getByRole('region', { name: 'Refresh details' })).getByRole('button', { name: 'Retry loading Holdings' }))
    await waitFor(() => expect(overviewCalls).toBe(3))
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('currency=USD'))).toBe(true))
    await waitFor(() => expect(screen.getByText(/Reporting values: USD/i)).toBeTruthy())
    resolveRetryRead?.({ ok: true, status: 200, json: async () => completeOverview } as Response)
    await flushEffects()
    expect(screen.getByText(/Reporting values: USD/i)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'MYR' } })
    await waitFor(() => expect(overviewCalls).toBeGreaterThanOrEqual(5))
    const retryButton = within(screen.getByRole('region', { name: 'Refresh details' })).getByRole('button', { name: 'Retry loading Holdings' })
    expect((retryButton as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(retryButton)
    await waitFor(() => expect(overviewCalls).toBeGreaterThanOrEqual(6))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Refresh prices' }) as HTMLButtonElement).disabled).toBe(false))
    expect(refreshSpy).toHaveBeenCalledOnce()
  })

  it('fails closed for malformed nested Overview data', async () => {
    const malformed = { ...completeOverview, holdings: [{ ...completeOverview.holdings[0], freshness: null }] }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, status: 200, json: async () => malformed } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Unable to load portfolio/i))
    expect(screen.queryByRole('table', { name: 'Holdings' })).toBeNull()
  })

  it('rejects an Overview read from a foreign portfolio scope', async () => {
    let overviewCalls = 0
    const foreign = { ...completeOverview, portfolio: { ...completeOverview.portfolio, id: 'portfolio-foreign' } }
    vi.stubGlobal('fetch', authenticatedFetch((input) => {
      if (String(input).includes('/overview')) {
        overviewCalls += 1
        return Promise.resolve({ ok: true, status: 200, json: async () => overviewCalls === 1 ? completeOverview : foreign } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    }))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Unable to load portfolio/i))
  })

  it('does not claim confirmed Holdings values before the post-refresh GET settles', async () => {
    let overviewCalls = 0
    let resolveRefreshRead: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => strictMarketSetup } as Response)
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return new Promise<Response>((resolve) => { resolveRefreshRead = resolve })
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockResolvedValue(strictCompleteRefresh())
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(overviewCalls).toBe(2))
    expect(screen.queryByText('Prices refreshed. Complete valuation loaded.')).toBeNull()
    expect(screen.queryByText('Complete valuation loaded.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'View refresh details' }))
    const detailsRegion = screen.getByRole('region', { name: 'Refresh details' })
    expect(within(detailsRegion).queryByText('Complete valuation loaded.')).toBeNull()
    resolveRefreshRead?.({ ok: true, status: 200, json: async () => completeOverview } as Response)
    await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
    expect(refreshSpy).toHaveBeenCalledOnce()
  })

  it('retains a confirmed receipt when the Holdings read fails and retries GET only', async () => {
    let overviewCalls = 0
    let failRefreshRead = true
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => strictMarketSetup } as Response)
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2 && failRefreshRead) return Promise.reject(new Error('read unavailable'))
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockResolvedValue(strictCompleteRefresh())
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByText('Prices refreshed, but Holdings could not be reloaded. Retry loading Holdings; do not repeat this refresh.')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Retry loading Holdings' })).toBeTruthy()
    expect(refreshSpy).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'View refresh details' }))
    const detailsRegion = screen.getByRole('region', { name: 'Refresh details' })
    expect(within(detailsRegion).getByRole('button', { name: 'Retry loading Holdings' })).toBeTruthy()
    expect(within(detailsRegion).queryByText('Complete valuation loaded.')).toBeNull()
    expect(screen.queryByText('Complete valuation loaded.')).toBeNull()
    failRefreshRead = false
    fireEvent.click(within(detailsRegion).getByRole('button', { name: 'Retry loading Holdings' }))
    await waitFor(() => expect(screen.getByText('Holdings loaded from the confirmed snapshot. No refresh was repeated.')).toBeTruthy())
    expect(refreshSpy).toHaveBeenCalledOnce()
  })

  it('does not downgrade a confirmed receipt when its Holdings read is canceled by currency change', async () => {
    let overviewCalls = 0
    let resolveRefreshRead: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => strictMarketSetup } as Response)
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return new Promise<Response>((resolve) => { resolveRefreshRead = resolve })
        return Promise.resolve({ ok: true, status: 200, json: async () => url.includes('currency=USD') ? { ...completeOverview, reporting_currency: 'USD' } : completeOverview } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockResolvedValue(strictCompleteRefresh())
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(overviewCalls).toBe(2))
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(overviewCalls).toBe(3))
    await waitFor(() => expect(screen.getByText(/Confirmed refresh for MYR is retained/i)).toBeTruthy())
    expect(refreshSpy).toHaveBeenCalledOnce()
    resolveRefreshRead?.({ ok: true, status: 200, json: async () => completeOverview } as Response)
    await flushEffects()
    expect(refreshSpy).toHaveBeenCalledOnce()
    expect(screen.queryByText(/Refresh outcome not confirmed/i)).toBeNull()
  })

  it('shows actionable recovery links for an Overview without a snapshot', async () => {
    const noSnapshot: PortfolioOverview = { ...completeOverview, snapshot: { state: 'no_snapshot', complete: false, subtotals: [] } }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, status: 200, json: async () => noSnapshot } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(screen.getByRole('heading', { name: 'No immutable snapshot yet' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View holdings' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Market Data' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Change reporting currency in Holdings' })).toBeTruthy()
  })

  it('does not refresh or reload when setup scope validation fails', async () => {
    const foreignSetup = { ...strictMarketSetup, portfolio_id: 'portfolio-foreign' }
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.endsWith('/market-data') ? foreignSetup : completeOverview
      return Promise.resolve({ ok: true, status: 200, json: async () => body } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const overviewCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/stale portfolio scope/i))
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/market-data/refresh'))).toHaveLength(0)
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length).toBe(overviewCallsBefore)
  })

  it('ignores a second activation while a Holdings refresh is in flight', async () => {
    let resolveRefresh: ((value: Awaited<ReturnType<typeof api.refreshMarketData>>) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, status: 200, json: async () => String(input).endsWith('/market-data') ? marketSetup : completeOverview } as Response))
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockImplementation(() => new Promise((resolve) => { resolveRefresh = resolve }))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const refreshButton = screen.getByRole('button', { name: 'Refresh prices' })
    fireEvent.click(refreshButton)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refreshing prices…' })).toHaveProperty('disabled', true))
    fireEvent.click(refreshButton)
    expect(refreshSpy).toHaveBeenCalledOnce()
    resolveRefresh?.({
      refresh: { portfolio_id: 'portfolio-default' },
      snapshot: { portfolio_id: 'portfolio-default', reporting_currency: 'MYR' },
      complete: true,
      missing_instruments: [],
    } as unknown as Awaited<ReturnType<typeof api.refreshMarketData>>)
    await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
  })

  it('keeps Holdings usable and announces a refresh error', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, status: 200, json: async () => String(input).endsWith('/market-data') ? marketSetup : completeOverview } as Response))
    vi.spyOn(api, 'refreshMarketData').mockRejectedValue(new Error('provider unavailable'))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Provider request failed. The refresh result was not confirmed.'))
    expect(screen.getByRole('table', { name: 'Holdings' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Retry same refresh' }).some((button) => !(button as HTMLButtonElement).disabled)).toBe(true)
    expect(screen.getByText('Refresh outcome not confirmed. Retry the same refresh before starting another one.')).toBeTruthy()
  })

  it('clears private state and returns to login after a refresh 401', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, status: 200, json: async () => String(input).endsWith('/market-data') ? marketSetup : completeOverview } as Response))
    vi.spyOn(api, 'refreshMarketData').mockRejectedValue(new api.APIError(401))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(screen.queryByRole('heading', { name: 'Personal Portfolio' })).toBeNull()
  })

  it('continues a refresh across ordinary view navigation and reloads Holdings', async () => {
    let resolveRefresh: ((value: Awaited<ReturnType<typeof api.refreshMarketData>>) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, status: 200, json: async () => String(input).endsWith('/market-data') ? marketSetup : completeOverview } as Response))
    vi.spyOn(api, 'refreshMarketData').mockImplementation(() => new Promise((resolve) => { resolveRefresh = resolve }))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const overviewCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refreshing prices…' })).toHaveProperty('disabled', true))
    fireEvent.click(screen.getByRole('tab', { name: 'Market data' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Market data' })).toBeTruthy())
    resolveRefresh?.({
      refresh: { portfolio_id: 'portfolio-default' },
      snapshot: { portfolio_id: 'portfolio-default', reporting_currency: 'MYR' },
      complete: true,
      missing_instruments: [],
    } as unknown as Awaited<ReturnType<typeof api.refreshMarketData>>)
    await flushEffects()
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/overview')).length).toBe(overviewCallsBefore + 1)
    expect(screen.getByText(/Prices refreshed/)).toBeTruthy()
  })

  it('invalidates a late refresh when changing reporting currency', async () => {
    let resolveRefresh: ((value: Awaited<ReturnType<typeof api.refreshMarketData>>) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, status: 200, json: async () => String(input).endsWith('/market-data') ? marketSetup : completeOverview } as Response))
    vi.spyOn(api, 'refreshMarketData').mockImplementation(() => new Promise((resolve) => { resolveRefresh = resolve }))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refreshing prices…' })).toHaveProperty('disabled', true))
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('currency=USD'), expect.anything()))
    resolveRefresh?.({
      refresh: { portfolio_id: 'portfolio-default' },
      snapshot: { portfolio_id: 'portfolio-default', reporting_currency: 'MYR' },
      complete: true,
      missing_instruments: [],
    } as unknown as Awaited<ReturnType<typeof api.refreshMarketData>>)
    await flushEffects()
    expect(screen.queryByText(/Prices refreshed/)).toBeNull()
    expect(screen.queryByText(/Refreshing prices/)).toBeNull()
  })

  it('cancels setup safely when reporting currency changes before a provider request', async () => {
    let resolveSetup: ((response: Response) => void) | undefined
    const refreshSpy = vi.spyOn(api, 'refreshMarketData')
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return new Promise<Response>((resolve) => { resolveSetup = resolve })
      return Promise.resolve({ ok: true, status: 200, json: async () => url.includes('currency=USD') ? { ...completeOverview, reporting_currency: 'USD' } : completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/market-data'))).toBe(true))
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/setup was canceled before a provider request/i))
    expect(refreshSpy).not.toHaveBeenCalled()
    resolveSetup?.({ ok: true, status: 200, json: async () => marketSetup } as Response)
    await flushEffects()
    expect(refreshSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/no refresh was started/i)
  })

  it('renders Unavailable for stale snapshots, no snapshots, and every affected freshness state', async () => {
    let response: PortfolioOverview = {
      ...pnlOverview,
      holdings: pnlOverview.holdings.map((holding) => ({ ...holding, unrealised_pnl: undefined })),
      snapshot: { ...pnlOverview.snapshot, state: 'stale', complete: true },
    }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => response } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(screen.getAllByText('Unavailable')).toHaveLength(4)
    expect(screen.queryByText('Gain')).toBeNull()
    expect(screen.queryByText('Loss')).toBeNull()
    expect(screen.queryByText('Break-even')).toBeNull()

    response = {
      ...pnlOverview,
      holdings: pnlOverview.holdings.map((holding) => ({ ...holding, unrealised_pnl: undefined })),
      snapshot: { state: 'no_snapshot', complete: false, subtotals: [] },
    }
    cleanup()
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect(screen.getAllByText('Unavailable')).toHaveLength(4)
    expect(screen.queryByText('Gain')).toBeNull()
    expect(screen.queryByText('Loss')).toBeNull()
    expect(screen.queryByText('Break-even')).toBeNull()

    for (const freshness of ['stale', 'missing', 'future', 'invalid'] as const) {
      response = {
        ...pnlOverview,
        holdings: [{ ...pnlOverview.holdings[0], unrealised_pnl: '10', freshness: { status: freshness } }],
      }
      cleanup()
      render(<App />)
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
      expect(screen.getByText('Unavailable').className).toContain('pnl-unavailable')
      expect(screen.queryByText('Gain')).toBeNull()
      expect(screen.queryByText('Loss')).toBeNull()
      expect(screen.queryByText('Break-even')).toBeNull()
    }
  })

  it('keeps the latest currency selection when requests resolve out of order', async () => {
    let resolveMYR: ((response: Response) => void) | undefined
    let resolveUSD: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => new Promise<Response>((resolve) => {
      if (String(input).includes('currency=USD')) resolveUSD = resolve
      else resolveMYR = resolve
    }))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByLabelText(/reporting currency/i)).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('currency=USD'), expect.anything()))
    resolveUSD?.({ ok: true, json: async () => ({ ...completeOverview, reporting_currency: 'USD' }) } as Response)
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByText(/Reporting in USD/i)).toBeTruthy())
    resolveMYR?.({ ok: true, json: async () => completeOverview } as Response)
    await waitFor(() => expect(screen.getByText(/Reporting in USD/i)).toBeTruthy())
  })

  it('renders explicit incomplete and no-snapshot states without a fabricated total', async () => {
    const incomplete = { ...completeOverview, snapshot: { ...completeOverview.snapshot, state: 'incomplete' as const, complete: false, reporting_total: undefined } }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => incomplete } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByText(/valuation is incomplete/i)).toBeTruthy())
    expect(screen.queryByText('100.5 MYR')).toBeNull()
    const noSnapshot = { ...completeOverview, snapshot: { state: 'no_snapshot' as const, complete: false, subtotals: [] }, holdings: [] }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => noSnapshot } as Response)))
    cleanup()
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByText(/no immutable snapshot yet/i)).toBeTruthy())
    expect(screen.getByText(/frozen point-in-time valuation/i)).toBeTruthy()
    expect(screen.getByText(/does not place trades or change holdings/i)).toBeTruthy()
  })

  it('renders accessible complete instrument and source-currency allocation detail', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => allocationOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Allocation' })).toBeTruthy())
    expect(screen.getByRole('list', { name: 'Allocation by instrument' })).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Allocation by original source currency' })).toBeTruthy()
    expect(within(screen.getByRole('list', { name: 'Allocation by instrument' })).getByText('AAA allocation')).toBeTruthy()
    expect(within(screen.getByRole('list', { name: 'Allocation by instrument' })).getByText('80.25 · 80.25%')).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Allocation detail, also available without color' })).toBeTruthy()
    expect(screen.getByRole('table', { name: /source currency allocation detail/i })).toBeTruthy()
  })

  it('distinguishes same-symbol instruments and exposes a keyboard allocation region', async () => {
    const sameSymbol = {
      ...allocationOverview,
      allocation: {
        ...allocationOverview.allocation!,
        by_instrument: [
          { instrument_id: 'instrument-usd', symbol: 'SAME', source_currency: 'USD', value: '0', percentage: '0' },
          { instrument_id: 'instrument-sgd', symbol: 'SAME', source_currency: 'SGD', value: '100', percentage: '100' },
        ],
      },
    }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => sameSymbol } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getAllByText('SAME (USD) allocation').length).toBeGreaterThan(0))
    expect(screen.getAllByText('SAME (SGD) allocation').length).toBeGreaterThan(0)
    const region = screen.getByRole('region', { name: 'Allocation detail tables' })
    expect(region.getAttribute('tabindex')).toBe('0')
    expect(screen.getByRole('list', { name: 'Allocation by instrument' }).querySelector('.allocation-track span')?.getAttribute('style')).toContain('width: 0%')
  })

  it('suppresses allocation visuals and reports coverage for partial snapshots', async () => {
    const incomplete = { ...allocationOverview, snapshot: { ...allocationOverview.snapshot, state: 'incomplete' as const, complete: false, reporting_total: undefined }, allocation: { ...allocationOverview.allocation!, state: 'partial' as const, coverage: { total_lots: 33, valued_lots: 31, missing_dependencies: 1, stale_dependencies: 1, invalid_dependencies: 0 }, by_instrument: [], by_source_currency: [] } }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => incomplete } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /allocation percentages withheld/i })).toBeTruthy())
    expect(screen.getByText('31 / 33')).toBeTruthy()
    expect(screen.getByText(/partial values are not presented/i)).toBeTruthy()
    expect(screen.queryByRole('list', { name: /allocation by instrument/i })).toBeNull()
  })

  it('fails closed when allocation is complete but the immutable snapshot is not complete', async () => {
    const inconsistent = {
      ...allocationOverview,
      snapshot: { ...allocationOverview.snapshot, state: 'incomplete' as const, complete: false, reporting_total: undefined },
    }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => inconsistent } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /allocation percentages withheld/i })).toBeTruthy())
    expect(screen.queryByRole('list', { name: /allocation by instrument/i })).toBeNull()
    expect(screen.queryByRole('table', { name: /allocation detail/i })).toBeNull()
  })

  it('uses distinct unavailable copy for a portfolio without an immutable snapshot', async () => {
    const noSnapshot = {
      ...allocationOverview,
      snapshot: { state: 'no_snapshot' as const, complete: false, subtotals: [] },
      allocation: { ...allocationOverview.allocation!, state: 'unavailable' as const, coverage: { total_lots: 0, valued_lots: 0, missing_dependencies: 0, stale_dependencies: 0, invalid_dependencies: 0 }, by_instrument: undefined, by_source_currency: undefined },
      holdings: [],
    }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, json: async () => noSnapshot } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /allocation unavailable/i })).toBeTruthy())
    expect(screen.getByText(/no immutable valuation exists yet/i)).toBeTruthy()
    expect(screen.queryByText('0 / 0')).toBeNull()
    expect(screen.queryByRole('list', { name: /allocation by instrument/i })).toBeNull()
  })

  it('renders reporting-currency allocation values from each response currency', async () => {
    const usdAllocation = {
      ...allocationOverview,
      reporting_currency: 'USD',
      snapshot: { ...allocationOverview.snapshot, reporting_total: '50.25' },
      allocation: {
        ...allocationOverview.allocation!,
        by_instrument: [{ instrument_id: 'instrument-a', symbol: 'AAA', value: '40.25', percentage: '80.10' }, { instrument_id: 'instrument-b', symbol: 'BBB', value: '10', percentage: '19.90' }],
        by_source_currency: [{ currency: 'MYR', value: '40.25', percentage: '80.10' }, { currency: 'USD', value: '10', percentage: '19.90' }],
      },
    }
    const fetchMock = vi.fn((input: RequestInfo | URL) => Promise.resolve({ ok: true, json: async () => String(input).includes('currency=USD') ? usdAllocation : allocationOverview } as Response))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Allocation' })).toBeTruthy())
    expect(screen.getAllByText('80.25 · 80.25%').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    fireEvent.change(screen.getByLabelText(/reporting currency/i), { target: { value: 'USD' } })
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Overview' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    await waitFor(() => expect(screen.getAllByText('40.25 · 80.10%').length).toBeGreaterThan(0))
    expect(screen.getAllByText('Value (USD)').length).toBe(2)
    expect(screen.queryByText('80.25 · 80.25%')).toBeNull()
    expect(screen.getAllByText(/MYR allocation/).length).toBeGreaterThan(0)
  })

  it('renders a clear API error state', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.reject(new Error('fixture unavailable'))))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/unable to load portfolio/i))
  })

  it('does not request private data before session bootstrap and supports login', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as Response)
      if (url.includes('/api/v1/auth/login')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'fixture-token', expires_at: expiresAt }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(fetchMock.mock.calls.map(([input]) => String(input)).some((url) => url.includes('/api/v1/portfolios/'))).toBe(false)
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'fixture-user' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only-value' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    expect((globalThis.localStorage?.length ?? 0)).toBe(0)
    expect((globalThis.sessionStorage?.length ?? 0)).toBe(0)
  })

  it('shows a uniform login failure without revealing which credential failed', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes('/api/v1/auth/session')) return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as Response)
      return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'wrong-user' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-value' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/sign-in failed/i))
    expect(screen.getByRole('alert').textContent).not.toMatch(/wrong-user|wrong-value/i)
  })

  it('clears private data, moves focus to login, and shows failed logout revocation', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(authenticatedSession)
      if (url.includes('/api/v1/auth/logout')) return Promise.resolve({ ok: false, status: 503, json: async () => ({ error: 'unavailable' }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/revocation|sign-out was not confirmed/i))
    expect(screen.queryByRole('heading', { name: 'Personal Portfolio' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Username'))
  })

  it('does not repopulate private data when a portfolio response resolves after logout', async () => {
    let resolveOverview: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(authenticatedSession)
      if (url.includes('/api/v1/portfolios/')) return new Promise<Response>((resolve) => { resolveOverview = resolve })
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: false }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    resolveOverview?.({ ok: true, status: 200, json: async () => completeOverview } as Response)
    await Promise.resolve()
    expect(screen.queryByRole('heading', { name: 'Personal Portfolio' })).toBeNull()
  })

  it('clears private state and focuses login when the absolute session expiry fires', async () => {
    vi.useFakeTimers()
    try {
      const expiry = new Date(Date.now() + 1000).toISOString()
      const fetchMock = vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/v1/auth/session')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'fixture-token', expires_at: expiry }) } as Response)
        return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
      })
      vi.stubGlobal('fetch', fetchMock)
      render(<App />)
      await flushEffects()
      expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy()
      await act(async () => { vi.advanceTimersByTime(999) })
      expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy()
      await act(async () => { vi.advanceTimersByTime(1) })
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
      expect(screen.getByRole('alert').textContent).toMatch(/session expired/i)
      expect(document.activeElement).toBe(screen.getByLabelText('Username'))
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not let a stale StrictMode bootstrap completion replace the active expiry timer', async () => {
    vi.useFakeTimers()
    try {
      const sessions: Array<(response: Response) => void> = []
      const shortExpiry = new Date(Date.now() + 1000).toISOString()
      const longExpiry = new Date(Date.now() + 60_000).toISOString()
      const fetchMock = vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/v1/auth/session')) return new Promise<Response>((resolve) => { sessions.push(resolve) })
        return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
      })
      vi.stubGlobal('fetch', fetchMock)
      render(<StrictMode><App /></StrictMode>)
      expect(sessions).toHaveLength(2)
      sessions[1]({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'active-token', expires_at: shortExpiry }) } as Response)
      await flushEffects()
      expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy()
      sessions[0]({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'stale-token', expires_at: longExpiry }) } as Response)
      await flushEffects()
      await act(async () => { vi.advanceTimersByTime(1000) })
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears private data and focuses login after a private overview 401', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(authenticatedSession)
      if (url.includes('/api/v1/portfolios/')) return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: false }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(screen.queryByRole('heading', { name: 'Personal Portfolio' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText('Username'))
  })

  it('sends the in-memory CSRF token on successful logout without a false warning', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(authenticatedSession)
      if (url.includes('/api/v1/auth/logout')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: false }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    const logoutCall = fetchMock.mock.calls.find(([input]) => String(input).includes('/api/v1/auth/logout'))
    expect(new Headers(logoutCall?.[1]?.headers as HeadersInit).get('X-CSRF-Token')).toBe('fixture-token')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Personal Portfolio' })).toBeNull()
  })

  it('aborts bootstrap, login, and overview work when the app unmounts', async () => {
    let bootstrapInit: RequestInit | undefined
    let resolveSession: ((response: Response) => void) | undefined
    const bootstrapFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      bootstrapInit = init
      return new Promise<Response>((resolve) => { resolveSession = resolve })
    })
    vi.stubGlobal('fetch', bootstrapFetch)
    const bootstrap = render(<App />)
    bootstrap.unmount()
    expect(bootstrapInit?.signal && (bootstrapInit.signal as AbortSignal).aborted).toBe(true)

    let loginInit: RequestInit | undefined
    const loginFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as Response)
      loginInit = init
      return new Promise<Response>(() => undefined)
    })
    vi.stubGlobal('fetch', loginFetch)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'fixture-user' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only-value' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(loginInit).toBeTruthy())
    cleanup()
    expect(loginInit?.signal && (loginInit.signal as AbortSignal).aborted).toBe(true)

    let overviewInit: RequestInit | undefined
    const overviewFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve(authenticatedSession)
      overviewInit = init
      return new Promise<Response>(() => undefined)
    })
    vi.stubGlobal('fetch', overviewFetch)
    const overview = render(<App />)
    await waitFor(() => expect(overviewInit).toBeTruthy())
    overview.unmount()
    expect(overviewInit?.signal && (overviewInit.signal as AbortSignal).aborted).toBe(true)
    void resolveSession
  })

  it('renders humanized holding activity while retaining the lot as secondary detail', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity')) return activityResponse([
        activityItem('holding-created', '2026-01-02T12:00:00.000000000Z', { action: 'holding_created', category: 'holding', entity_type: 'holding', entity_id: 'lot-a', summary: 'Holding created: AAA — Acme Growth Fund', details: 'Lot lot-a · quantity 1.25 USD · unit cost 8.00 · cost basis 10.00' }),
        activityItem('holding-archived', '2026-01-02T11:00:00.000000000Z', { action: 'holding_removed', category: 'holding', entity_type: 'holding', entity_id: 'lot-b', summary: 'Holding archived: BBB — Archived Fund', details: 'Lot lot-b · quantity 2 SGD · unit cost 5 · cost basis 10' }),
        activityItem('generic', '2026-01-02T10:00:00.000000000Z'),
      ])
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    expect(screen.getByText('Holding created: AAA — Acme Growth Fund')).toBeTruthy()
    expect(screen.getByText(/Lot lot-a.*quantity 1\.25 USD/)).toBeTruthy()
    expect(screen.getByText('Holding archived: BBB — Archived Fund')).toBeTruthy()
    expect(screen.getByText('Activity generic')).toBeTruthy()
  })

  it('loads safe authenticated activity with bounded load-more pagination', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=Y3Vyc29yLW9uZS0xMjM')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [{ id: 'activity-two', portfolio_id: 'portfolio-default', action: 'portfolio.snapshot.created', category: 'portfolio', actor_category: 'system', occurred_at: '2026-01-02T12:00:00.000000000Z', summary: 'Immutable snapshot created' }], has_more: false }) } as Response)
      if (url.includes('/activity')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [{ id: 'activity-one', portfolio_id: 'portfolio-default', action: 'market.quote.added', category: 'market', actor_category: 'administrative', occurred_at: '2026-01-02T11:00:00.000000000Z', summary: 'Manual quote added', details: 'A safe summary' }], next_cursor: 'Y3Vyc29yLW9uZS0xMjM', has_more: true }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Activity' })).toBeTruthy())
    expect(screen.getByText('Manual quote added')).toBeTruthy()
    expect(screen.getByText(/Actor: administrative/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Load more activity' }))
    await waitFor(() => expect(screen.getByText('Immutable snapshot created')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Load more activity' })).toBeNull()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/activity?limit=20&cursor=Y3Vyc29yLW9uZS0xMjM'))).toBe(true)
  })

  it('fails closed on malformed load-more pages and retries the same cursor without page-one refetch', async () => {
    let activityCalls = 0
    const cursor = 'Y3Vyc29yLW9uZS0xMjM'
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity')) {
        activityCalls += 1
        if (activityCalls === 1) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [{ id: 'activity-one', portfolio_id: 'portfolio-default', action: 'market.quote.added', category: 'market', actor_category: 'administrative', occurred_at: '2026-01-02T11:00:00.000000000Z', summary: 'Manual quote added' }], next_cursor: cursor, has_more: true }) } as Response)
        if (activityCalls === 2) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [], has_more: true }) } as Response)
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [], has_more: false }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(screen.getByText('Manual quote added')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Load more activity' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/invalid activity pagination/i))
    expect(screen.getByText('Manual quote added')).toBeTruthy()
    expect(activityCalls).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading activity' }))
    await waitFor(() => expect(activityCalls).toBe(3))
    expect(fetchMock.mock.calls.filter(([input]) => String(input).includes('/activity')).at(-1)?.[0]).toContain(`cursor=${cursor}`)
  })

  it('deduplicates activity rows and sorts equivalent timestamp forms globally', async () => {
    const cursor = 'Y3Vyc29yLW9uZS0xMjM'
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [{ id: 'activity-one', portfolio_id: 'portfolio-default', action: 'market.quote.added', category: 'market', actor_category: 'administrative', occurred_at: '2026-01-02T11:00:00.000000000Z', summary: 'Duplicate row' }, { id: 'activity-two', portfolio_id: 'portfolio-default', action: 'market.fx.added', category: 'market', actor_category: 'administrative', occurred_at: '2026-01-02T10:00:00.000000000Z', summary: 'Older row' }], has_more: false }) } as Response)
      if (url.includes('/activity')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [{ id: 'activity-one', portfolio_id: 'portfolio-default', action: 'market.quote.added', category: 'market', actor_category: 'administrative', occurred_at: '2026-01-02T12:00:00.000000000Z', summary: 'Newest row' }], next_cursor: cursor, has_more: true }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(screen.getByText('Newest row')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Load more activity' }))
    await waitFor(() => expect(screen.getByText('Older row')).toBeTruthy())
    expect(screen.getAllByText(/row$/).map((node) => node.textContent)).toEqual(['Newest row', 'Older row'])
    expect(screen.queryByText('Duplicate row')).toBeNull()
  })

  it('clears activity state and focuses login after an activity 401', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity')) return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(document.activeElement).toBe(screen.getByLabelText('Username'))
  })

  it('announces the exact deduplicated keyboard append count and focuses the first new row on the final page', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) return activityResponse([activityItem('two')])
      if (url.includes('/activity')) return activityResponse([activityItem('one')], true, activityCursor)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    const loadMore = screen.getByRole('button', { name: 'Load more activity' })
    loadMore.focus()
    fireEvent.keyDown(loadMore, { key: 'Enter' })
    fireEvent.click(loadMore)
    await waitFor(() => expect(screen.getByText('Activity two')).toBeTruthy())
    expect(screen.getByText('Loaded 1 more activity.')).toBeTruthy()
    expect(document.activeElement?.getAttribute('data-activity-id')).toBe('two')
  })

  it('announces zero deduplicated keyboard additions and focuses stable status', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) return activityResponse([activityItem('one')])
      if (url.includes('/activity')) return activityResponse([activityItem('one')], true, activityCursor)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    const loadMore = screen.getByRole('button', { name: 'Load more activity' })
    loadMore.focus()
    fireEvent.keyDown(loadMore, { key: ' ' })
    fireEvent.click(loadMore)
    await waitFor(() => expect(screen.getByText('Loaded 0 more activities.')).toBeTruthy())
    expect(document.activeElement).toBe(screen.getByText('Loaded 0 more activities.'))
  })

  it('does not move focus for a pointer-triggered append', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) return activityResponse([activityItem('two')])
      if (url.includes('/activity')) return activityResponse([activityItem('one')], true, activityCursor)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    const activity = screen.getByRole('tab', { name: 'Activity' })
    activity.focus()
    fireEvent.click(screen.getByRole('button', { name: 'Load more activity' }))
    await waitFor(() => expect(screen.getByText('Activity two')).toBeTruthy())
    expect(document.activeElement).toBe(activity)
  })

  it('covers Activity loading, empty, initial failure, and successful retry states', async () => {
    let resolveActivity: ((response: Response) => void) | undefined
    const pendingFetch = vi.fn((input: RequestInfo | URL) => String(input).includes('/activity')
      ? new Promise<Response>((resolve) => { resolveActivity = resolve })
      : Promise.resolve({ ok: true, json: async () => completeOverview } as Response))
    vi.stubGlobal('fetch', authenticatedFetch(pendingFetch))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    expect(screen.getAllByRole('status').some((node) => node.textContent?.match(/loading activity/i))).toBe(true)
    resolveActivity?.({ ok: true, status: 200, json: async () => ({ items: [], has_more: false }) } as Response)
    await waitFor(() => expect(screen.getByText(/no activity recorded/i)).toBeTruthy())

    cleanup()
    let activityCalls = 0
    const retryFetch = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes('/activity')) {
        activityCalls += 1
        return activityCalls === 1
          ? Promise.reject(new Error('activity fixture unavailable'))
          : activityResponse([activityItem('retry')])
      }
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(retryFetch)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/activity fixture unavailable/i))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText('Activity retry')).toBeTruthy())
    expect(activityCalls).toBe(2)
  })

  it('retains rows after append failure, retries the same cursor, and coalesces pending activation', async () => {
    let resolveAppend: ((response: Response) => void) | undefined
    let activityCalls = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) {
        activityCalls += 1
        if (activityCalls === 1) return Promise.reject(new Error('append unavailable'))
        if (activityCalls === 2) return activityResponse([activityItem('two')], true, activityCursor)
        return new Promise<Response>((resolve) => { resolveAppend = resolve })
      }
      if (url.includes('/activity')) return activityResponse([activityItem('one')], true, activityCursor)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    fireEvent.click(screen.getByRole('button', { name: 'Load more activity' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/append unavailable/i))
    expect(screen.getByText('Activity one')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading activity' }))
    await waitFor(() => expect(screen.getByText('Activity two')).toBeTruthy())
    expect(String(fetchMock.mock.calls.find(([input]) => String(input).includes('cursor='))?.[0])).toContain(`cursor=${activityCursor}`)

    const pendingButton = screen.getByRole('button', { name: 'Load more activity' })
    fireEvent.click(pendingButton)
    fireEvent.click(pendingButton)
    expect(activityCalls).toBe(3)
    resolveAppend?.({ ok: true, status: 200, json: async () => ({ items: [], has_more: false }) } as Response)
  })

  it('clears all private Activity state and focuses username after append-time 401', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) return activityResponse([], false, undefined, 401)
      if (url.includes('/activity')) return activityResponse([activityItem('one')], true, activityCursor)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    fireEvent.click(screen.getByRole('button', { name: 'Load more activity' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(screen.queryByText('Activity one')).toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText('Username'))
  })

  it('aborts Activity requests on navigation and unmount and ignores stale completions', async () => {
    const requests: Array<{ input: string; init?: RequestInit; resolve: (response: Response) => void }> = []
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/activity')) return new Promise<Response>((resolve) => { requests.push({ input: url, init, resolve }) })
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    const app = render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(requests).toHaveLength(1))
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect((requests[0].init?.signal as AbortSignal).aborted).toBe(true)
    requests[0].resolve({ ok: true, status: 200, json: async () => ({ items: [activityItem('stale')], has_more: false }) } as Response)
    await flushEffects()
    expect(screen.queryByText('Activity stale')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(requests).toHaveLength(2))
    app.unmount()
    expect((requests[1].init?.signal as AbortSignal).aborted).toBe(true)
  })

  it('removes old Activity rows and controls during Activity page-one reload and exposes retry after reload failure', async () => {
    let activityCalls = 0
    let rejectReload: ((reason?: unknown) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity')) {
        activityCalls += 1
        if (activityCalls === 1) return activityResponse([activityItem('old')], true, activityCursor)
        return new Promise<Response>((_resolve, reject) => { rejectReload = reject })
      }
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    expect(screen.getByText('Activity old')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => expect(activityCalls).toBe(2))
    expect(screen.queryByText('Activity old')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Load more activity' })).toBeNull()
    expect(screen.getAllByRole('status').some((node) => node.textContent?.match(/loading activity/i))).toBe(true)
    rejectReload?.(new Error('reload unavailable'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/reload unavailable/i))
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load more activity' })).toBeNull()
  })

  it('aborts Activity work on logout and ignores stale retry and load-more completions', async () => {
    let activityCalls = 0
    const pending: Array<(response: Response) => void> = []
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity')) {
        activityCalls += 1
        if (activityCalls === 1) return Promise.reject(new Error('initial unavailable'))
        return new Promise<Response>((resolve) => { pending.push(resolve) })
      }
      if (url.includes('/auth/logout')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: false }) } as Response)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/initial unavailable/i))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(pending).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    pending[0]({ ok: true, status: 200, json: async () => ({ items: [activityItem('stale-retry')], has_more: false }) } as Response)
    await flushEffects()
    expect(screen.queryByText('Activity stale-retry')).toBeNull()
  })

  it('aborts a pending load-more request on navigation and ignores its stale completion', async () => {
    let resolveAppend: ((response: Response) => void) | undefined
    let appendInit: RequestInit | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) {
        appendInit = init
        return new Promise<Response>((resolve) => { resolveAppend = resolve })
      }
      if (url.includes('/activity')) return activityResponse([activityItem('one')], true, activityCursor)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    fireEvent.click(screen.getByRole('button', { name: 'Load more activity' }))
    await waitFor(() => expect(appendInit).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect((appendInit?.signal as AbortSignal).aborted).toBe(true)
    resolveAppend?.({ ok: true, status: 200, json: async () => ({ items: [activityItem('stale-load-more')], has_more: false }) } as Response)
    await flushEffects()
    expect(screen.queryByText('Activity stale-load-more')).toBeNull()
  })

  const invalidActivityPages: Array<[string, unknown]> = [
    ['unknown page field', { items: [], has_more: false, extra: true }],
    ['unknown item field', { items: [activityItem('unknown', undefined, { extra: true })], has_more: false }],
    ['empty required string', { items: [activityItem('')], has_more: false }],
    ['overlength required string', { items: [activityItem('valid', undefined, { summary: 'x'.repeat(257) })], has_more: false }],
    ['invalid optional type', { items: [activityItem('valid', undefined, { details: 42 })], has_more: false }],
    ['overlength optional string', { items: [activityItem('valid', undefined, { details: 'x'.repeat(2001) })], has_more: false }],
    ['impossible timestamp', { items: [activityItem('valid', '2026-02-30T12:00:00.000000000Z')], has_more: false }],
    ['noncanonical timestamp', { items: [activityItem('valid', '2026-01-02T12:00:00Z')], has_more: false }],
    ['missing cursor', { items: [activityItem('valid')], has_more: true }],
    ['malformed cursor', { items: [activityItem('valid')], has_more: true, next_cursor: '%ZZ' }],
    ['semicolon cursor', { items: [activityItem('valid')], has_more: true, next_cursor: 'cursor;drop' }],
    ['final-page cursor', { items: [activityItem('valid')], has_more: false, next_cursor: activityCursor }],
  ]

  it.each(invalidActivityPages)('fails closed on %s without a render crash or page-one loop', async (_name, page) => {
    let activityCalls = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity')) {
        activityCalls += 1
        return Promise.resolve({ ok: true, status: 200, json: async () => page } as Response)
      }
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/invalid activity/i))
    expect(activityCalls).toBe(1)
    expect(screen.queryByRole('button', { name: 'Load more activity' })).toBeNull()
  })

  it('uses keyboard activation and aria-live semantics for Activity announcements', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/activity') && url.includes('cursor=')) return activityResponse([activityItem('two')])
      if (url.includes('/activity')) return activityResponse([activityItem('one')], true, activityCursor)
      return Promise.resolve({ ok: true, json: async () => completeOverview } as Response)
    })
    await openActivity(fetchMock)
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    const button = screen.getByRole('button', { name: 'Load more activity' })
    expect(button.getAttribute('aria-busy')).toBe('false')
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.click(button)
    expect(button.getAttribute('aria-busy')).toBe('true')
    await waitFor(() => expect(screen.getByText('Loaded 1 more activity.')).toBeTruthy())
  })

  it('renders maximum contract-valid unbroken strings without a 320px horizontal overflow', async () => {
    const max = 'x'.repeat(128)
    const page = { items: [activityItem(max, '2026-01-02T11:00:00.000000000Z', { action: max, category: 'x'.repeat(64), actor_category: 'x'.repeat(64), entity_type: max, entity_id: max, summary: 'x'.repeat(256), details: 'x'.repeat(2000) })], has_more: false }
    const fetchMock = vi.fn((input: RequestInfo | URL) => String(input).includes('/activity')
      ? Promise.resolve({ ok: true, status: 200, json: async () => page } as Response)
      : Promise.resolve({ ok: true, json: async () => completeOverview } as Response))
    await openActivity(fetchMock)
    Object.defineProperties(document.documentElement, { clientWidth: { configurable: true, value: 320 }, scrollWidth: { configurable: true, value: 320 } })
    expect(screen.getByText('x'.repeat(256))).toBeTruthy()
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320)
  })

  it('does not fetch Activity before authentication or persist Activity and CSRF values in web storage', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'fixture-token', expires_at: expiresAt }) } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(fetchMock.mock.calls.map(([input]) => String(input)).some((url) => url.includes('/activity'))).toBe(false)
    expect(globalThis.localStorage?.length ?? 0).toBe(0)
    expect(globalThis.sessionStorage?.length ?? 0).toBe(0)
  })

  it('opens the exact holding lot thesis and treats a missing thesis as revision zero', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/portfolios/portfolio-default/holdings/lot-a/thesis')) {
        if (init?.method === 'PUT') return Promise.resolve({ ok: true, status: 200, json: async () => ({
          id: 'thesis-a', portfolio_id: 'portfolio-default', holding_id: 'lot-a', instrument_id: 'AAA', summary: 'Hold', intended_holding_period: 'Long term',
          allocation_limit: null, reasons_to_hold: [], risks: [], reasons_to_sell: [], conditions_to_change: [], sources: [], revision: 1, revision_id: 'revision-a', updated_at: '2026-01-02T12:00:00.000000000Z',
        }) } as Response)
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: 'not found' }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /investment thesis.*aaa/i })).toBeTruthy())
    expect(screen.getByText(/No thesis has been reviewed for this lot yet/i)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Hold' } })
    fireEvent.change(screen.getByLabelText('Intended holding period'), { target: { value: 'Long term' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(screen.getByText(/Thesis saved as revision 1/i)).toBeTruthy())
    const saveCall = fetchMock.mock.calls.find(([request, requestInit]) => String(request).includes('/holdings/lot-a/thesis') && requestInit?.method === 'PUT')
    expect(saveCall?.[1]?.body).toContain('"expected_revision":0')
  })

  it('preserves a conflicting draft until an explicit reload adopts the latest thesis', async () => {
    const canonical = { id: 'thesis-a', portfolio_id: 'portfolio-default', holding_id: 'lot-a', instrument_id: 'AAA', summary: 'Server summary', intended_holding_period: 'Long term', allocation_limit: '12.50', reasons_to_hold: ['Evidence'], risks: [], reasons_to_sell: [], conditions_to_change: [], sources: [{ label: 'Source', url: 'https://example.com/source', publication_date: '2026-01-01' }], revision: 2, revision_id: 'revision-2', updated_at: '2026-01-02T12:00:00.000000000Z' }
    let thesisGets = 0
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/holdings/lot-a/thesis')) {
        if (init?.method === 'PUT') return Promise.resolve({ ok: false, status: 409, json: async () => ({ error: 'conflict' }) } as Response)
        thesisGets += 1
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ...canonical, summary: thesisGets === 1 ? 'Original summary' : 'Latest summary', revision: thesisGets === 1 ? 1 : 2 }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByDisplayValue('Original summary')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Unsaved draft' } })
    fireEvent.change(screen.getByLabelText('Intended holding period'), { target: { value: 'Short term' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/newer revision exists/i))
    expect(screen.getByDisplayValue('Unsaved draft')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reload latest revision' }))
    await waitFor(() => expect(screen.getByDisplayValue('Latest summary')).toBeTruthy())
    expect(screen.queryByDisplayValue('Unsaved draft')).toBeNull()
    expect(screen.getByText(/Revision expected on save: 2/)).toBeTruthy()
  })

  it('keeps canonical decimals and dynamic lists and sources in the actual PUT payload', async () => {
    const canonical = { id: 'thesis-a', portfolio_id: 'portfolio-default', holding_id: 'lot-a', instrument_id: 'AAA', summary: 'Existing', intended_holding_period: 'Long term', allocation_limit: '12.5', reasons_to_hold: ['First'], risks: [], reasons_to_sell: [], conditions_to_change: [], sources: [], revision: 3, revision_id: 'revision-3', updated_at: '2026-01-02T12:00:00.000000000Z' }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/holdings/lot-a/thesis') && init?.method === 'PUT') return Promise.resolve({ ok: true, status: 200, json: async () => ({ ...canonical, revision: 4, revision_id: 'revision-4' }) } as Response)
      if (url.includes('/holdings/lot-a/thesis')) return Promise.resolve({ ok: true, status: 200, json: async () => canonical } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByDisplayValue('12.5')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add reasons to hold' }))
    const reasons = screen.getAllByLabelText(/Reasons to hold/i)
    fireEvent.change(reasons[1], { target: { value: 'Second' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add source' }))
    fireEvent.change(screen.getByLabelText('Source 1 label'), { target: { value: 'Research' } })
    fireEvent.change(screen.getByLabelText('Source 1 URL'), { target: { value: 'https://example.com/research' } })
    fireEvent.change(screen.getByLabelText('Source 1 publication date (optional)'), { target: { value: '2026-02-03' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(screen.getByText(/Thesis saved as revision 4/i)).toBeTruthy())
    const saveCall = fetchMock.mock.calls.find(([request, requestInit]) => String(request).includes('/holdings/lot-a/thesis') && requestInit?.method === 'PUT')
    const payload = JSON.parse(String(saveCall?.[1]?.body)) as Record<string, unknown>
    expect(payload.allocation_limit).toBe('12.5')
    expect(payload.reasons_to_hold).toEqual(['First', 'Second'])
    expect(payload.sources).toEqual([{ label: 'Research', url: 'https://example.com/research', publication_date: '2026-02-03' }])
    expect(new Headers(saveCall?.[1]?.headers as HeadersInit).get('Content-Type')).toBe('application/json')
    expect(new Headers(saveCall?.[1]?.headers as HeadersInit).get('X-CSRF-Token')).toBe('fixture-token')
  })

  it('validates allocation limits as exact text at inclusive boundaries', async () => {
    const canonical = { id: 'thesis-a', portfolio_id: 'portfolio-default', holding_id: 'lot-a', instrument_id: 'AAA', summary: 'Existing', intended_holding_period: 'Long term', allocation_limit: null, reasons_to_hold: [], risks: [], reasons_to_sell: [], conditions_to_change: [], sources: [], revision: 1, revision_id: 'revision-1', updated_at: '2026-01-02T12:00:00.000000000Z' }
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).includes('/holdings/lot-a/thesis') ? Promise.resolve({ ok: true, status: 200, json: async () => canonical } as Response) : Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response))
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByDisplayValue('Existing')).toBeTruthy())
    const limit = screen.getByLabelText(/optional allocation limit/i)
    for (const value of ['0', '0.00', '100', '100.00', '12.34']) {
      fireEvent.change(limit, { target: { value } })
      expect(screen.queryByText(/Enter a percentage/i)).toBeNull()
    }
    for (const value of ['-0.01', '100.01', '12.345', '001']) {
      fireEvent.change(limit, { target: { value } })
      expect(screen.getByText(/Enter a percentage/i)).toBeTruthy()
    }
    expect(fetchMock.mock.calls.some((call) => call[1]?.method === 'PUT')).toBe(false)
  })

  it('loads immutable history independently and renders safe source links oldest first', async () => {
    const thesis = (revision: number, summary: string) => ({ id: 'thesis-a', portfolio_id: 'portfolio-default', holding_id: 'lot-a', instrument_id: 'AAA', summary, intended_holding_period: 'Long term', allocation_limit: null, reasons_to_hold: [], risks: [], reasons_to_sell: [], conditions_to_change: [], sources: [{ label: `Source ${revision}`, url: `https://example.com/${revision}`, publication_date: null }], revision, revision_id: `revision-${revision}`, updated_at: '2026-01-02T12:00:00.000000000Z', created_at: `2026-01-0${revision}T12:00:00.000000000Z` })
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/history')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [thesis(1, 'First summary'), thesis(2, 'Second summary')] }) } as Response)
      if (url.includes('/holdings/lot-a/thesis')) { const { created_at: _createdAt, ...current } = thesis(2, 'Second summary'); return Promise.resolve({ ok: true, status: 200, json: async () => current } as Response) }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByDisplayValue('Second summary')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View revision history' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Revision 1' })).toBeTruthy())
    expect(screen.getByText('First summary')).toBeTruthy()
    expect(screen.getAllByText('Second summary').length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: 'Source 1' }).getAttribute('rel')).toBe('noopener noreferrer')
    const revisions = screen.getAllByRole('heading', { name: /Revision [12]/ }).filter((node) => /^Revision [12]$/.test(node.textContent || '')).map((node) => node.textContent)
    expect(revisions).toEqual(['Revision 1', 'Revision 2'])
  })

  it('isolates same-symbol lots across endpoint identity and ignores a late lot response', async () => {
    const sameSymbolOverview = {
      ...completeOverview,
      holdings: [
        { ...completeOverview.holdings[0], lot_id: 'lot-a', symbol: 'SAME' },
        { ...completeOverview.holdings[0], lot_id: 'lot-c', symbol: 'SAME' },
      ],
    }
    let resolveLotA: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/holdings/lot-a/thesis')) return new Promise<Response>((resolve) => { resolveLotA = resolve })
      if (url.endsWith('/holdings/lot-c/thesis')) return Promise.resolve({ ok: true, status: 200, json: async () => appThesis('lot-c', { summary: 'Lot C summary' }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => sameSymbolOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for SAME lot lot-a' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/holdings/lot-a/thesis'))).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: 'Close thesis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for SAME lot lot-c' }))
    await waitFor(() => expect(screen.getByDisplayValue('Lot C summary')).toBeTruthy())
    resolveLotA?.({ ok: true, status: 200, json: async () => appThesis('lot-a', { summary: 'Stale lot A summary' }) } as Response)
    await flushEffects()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/holdings/lot-a/thesis'))).toBe(true)
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/holdings/lot-c/thesis'))).toBe(true)
    expect(screen.queryByDisplayValue('Stale lot A summary')).toBeNull()
    expect(screen.getByDisplayValue('Lot C summary')).toBeTruthy()
  })

  it.each(['current', 'save', 'history'] as const)('fails closed for a thesis %s 401 response', async (lane) => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/holdings/lot-a/thesis')) {
        if (lane === 'current' && !init?.method) return Promise.resolve({ ok: false, status: 401, json: async () => ({}) } as Response)
        if (lane === 'history' && url.endsWith('/history')) return Promise.resolve({ ok: false, status: 401, json: async () => ({}) } as Response)
        if (lane === 'save' && init?.method === 'PUT') return Promise.resolve({ ok: false, status: 401, json: async () => ({}) } as Response)
        return Promise.resolve({ ok: true, status: 200, json: async () => appThesis() } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    if (lane === 'save') {
      await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
      fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Private draft must disappear' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    } else if (lane === 'history') {
      await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: 'View revision history' }))
    }
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(screen.queryByRole('heading', { name: /Investment thesis/ })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Personal Portfolio' })).toBeNull()
    expect(screen.queryByDisplayValue('Private draft must disappear')).toBeNull()
    expect(screen.queryByText(/Revision [0-9]+/)).toBeNull()
    expect(document.activeElement).toBe(screen.getByLabelText('Username'))
  })

  it('aborts all thesis lanes on close and ignores late current, save, and history completions', async () => {
    let resolveSave: ((response: Response) => void) | undefined
    let resolveHistory: ((response: Response) => void) | undefined
    let currentInit: RequestInit | undefined
    let saveInit: RequestInit | undefined
    let historyInit: RequestInit | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/history')) { historyInit = init; return new Promise<Response>((resolve) => { resolveHistory = resolve }) }
      if (init?.method === 'PUT') { saveInit = init; return new Promise<Response>((resolve) => { resolveSave = resolve }) }
      if (url.endsWith('/holdings/lot-a/thesis')) { currentInit = init; return Promise.resolve({ ok: true, status: 200, json: async () => appThesis() } as Response) }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View revision history' }))
    await waitFor(() => expect(historyInit).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Stale draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(saveInit).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Close thesis' }))
    expect(currentInit?.signal && (currentInit.signal as AbortSignal).aborted).toBe(true)
    expect(saveInit?.signal && (saveInit.signal as AbortSignal).aborted).toBe(true)
    expect(historyInit?.signal && (historyInit.signal as AbortSignal).aborted).toBe(true)
    resolveSave?.({ ok: true, status: 200, json: async () => appThesis('lot-a', { summary: 'Late save' }) } as Response)
    resolveHistory?.({ ok: true, status: 200, json: async () => ({ items: [] }) } as Response)
    await flushEffects()
    expect(screen.queryByText('Late save')).toBeNull()
    expect(screen.queryByText(/No revision history/)).toBeNull()
  })

  it.each(['logout', 'simulated session expiry'] as const)('aborts thesis lanes on %s and leaves no private late completion', async (action) => {
    const expiry = new Date(Date.now() + (action === 'simulated session expiry' ? 500 : 60 * 60 * 1000)).toISOString()
    let resolveSave: ((response: Response) => void) | undefined
    let resolveHistory: ((response: Response) => void) | undefined
    let saveInit: RequestInit | undefined
    let historyInit: RequestInit | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'fixture-token', expires_at: expiry }) } as Response)
      if (url.endsWith('/history')) { historyInit = init; return new Promise<Response>((resolve) => { resolveHistory = resolve }) }
      if (init?.method === 'PUT') { saveInit = init; return new Promise<Response>((resolve) => { resolveSave = resolve }) }
      if (url.endsWith('/holdings/lot-a/thesis')) return Promise.resolve({ ok: true, status: 200, json: async () => appThesis() } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View revision history' }))
    await waitFor(() => expect(historyInit).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Private late draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(saveInit).toBeTruthy())
    if (action === 'logout') fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(saveInit?.signal && (saveInit.signal as AbortSignal).aborted).toBe(true)
    expect(historyInit?.signal && (historyInit.signal as AbortSignal).aborted).toBe(true)
    resolveSave?.({ ok: true, status: 200, json: async () => appThesis('lot-a', { summary: 'Late private save' }) } as Response)
    resolveHistory?.({ ok: true, status: 200, json: async () => ({ items: [] }) } as Response)
    await flushEffects()
    expect(screen.queryByText('Late private save')).toBeNull()
    expect(screen.queryByText('Private late draft')).toBeNull()
  })

  it('keeps CSRF, draft, thesis responses, and history out of storage after a real thesis save', async () => {
    globalThis.localStorage?.clear()
    globalThis.sessionStorage?.clear()
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/holdings/lot-a/thesis') && init?.method === 'PUT') return Promise.resolve({ ok: true, status: 200, json: async () => appThesis('lot-a', { summary: 'Saved in memory', revision: 2, revision_id: 'revision-2' }) } as Response)
      if (url.endsWith('/holdings/lot-a/thesis')) return Promise.resolve({ ok: true, status: 200, json: async () => appThesis() } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /open thesis for aaa lot lot-a/i }))
    await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Saved in memory' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(screen.getByDisplayValue('Saved in memory')).toBeTruthy())
    expect(globalThis.localStorage?.length ?? 0).toBe(0)
    expect(globalThis.sessionStorage?.length ?? 0).toBe(0)
    expect(globalThis.localStorage?.getItem('csrf_token') ?? null).toBeNull()
    expect(globalThis.sessionStorage?.getItem('thesis_draft') ?? null).toBeNull()
    expect(globalThis.localStorage?.getItem('thesis_response') ?? null).toBeNull()
    expect(globalThis.sessionStorage?.getItem('thesis_history') ?? null).toBeNull()
  })

  it('keeps a full-App holding receipt through a failed read and retries only the read', async () => {
    const addedHolding = { ...completeOverview.holdings[0], lot_id: 'lot-new', symbol: 'NEW', name: 'New Fund', description: undefined, quantity: '2', currency: 'USD', unit_cost: '5', cost_basis: '10' }
    const holdingReceipt = {
      operation: 'create', result: 'applied', holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-new', instrument_id: 'instrument-new', symbol: 'NEW', quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'active', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: null }, portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-new', activity_event_id: 'activity-new', idempotency_key: '',
    }
    let overviewCalls = 0
    let postCalls = 0
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return Promise.reject(new TypeError('overview unavailable'))
        return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: `"portfolio-default-${overviewCalls + 6}"` }), json: async () => ({ ...completeOverview, holdings: overviewCalls >= 3 ? [...completeOverview.holdings, addedHolding] : completeOverview.holdings }) } as Response)
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        return Promise.resolve({ ok: true, status: 201, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({ ...holdingReceipt, idempotency_key: new Headers(init.headers as HeadersInit).get('Idempotency-Key') }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Filter holdings'), { target: { value: 'hidden-filter' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
    for (const [label, value] of [['Symbol', 'NEW'], ['Instrument currency', 'USD'], ['Quantity', '2'], ['Unit cost', '5'], ['Cost basis', '10'], ['Holding currency', 'USD']] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: 'Create holding' }))
    await waitFor(() => expect(screen.getByText(/Holding added.*lot-new/i).textContent).toMatch(/Holding added.*lot-new/i))
    expect(postCalls).toBe(1)
    expect(screen.getByRole('button', { name: 'Retry loading holdings' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading holdings' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show added holding' })).toBeTruthy())
    expect(postCalls).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Show added holding' }))
    await waitFor(() => expect(document.querySelector('[data-holding-lot-id="lot-new"]')).toBeTruthy())
    expect(document.activeElement).toBe(document.querySelector('[data-holding-lot-id="lot-new"]'))
  })

  it('archives the selected full lot through the full App while preserving a same-symbol lot', async () => {
    const firstLot = { ...completeOverview.holdings[0], lot_id: 'lot-first', symbol: 'SAME', name: 'First lot' }
    const secondLot = { ...completeOverview.holdings[0], lot_id: 'lot-second', symbol: 'SAME', name: 'Second lot', quantity: '2', unit_cost: '7', cost_basis: '14' }
    const archiveReceipt = {
      operation: 'remove', result: 'applied', holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-second', instrument_id: 'instrument-same', symbol: 'SAME', quantity: '2', unit_cost: '7', cost_basis: '14', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'removed', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: '2026-01-03T12:00:00.000000000Z' }, portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-archive', activity_event_id: 'activity-archive', idempotency_key: '',
    }
    let overviewCalls = 0
    let deleteCalls = 0
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/overview')) {
        overviewCalls += 1
        return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: `"portfolio-default-${overviewCalls + 6}"` }), json: async () => ({ ...completeOverview, holdings: overviewCalls >= 2 ? [firstLot] : [firstLot, secondLot] }) } as Response)
      }
      if (init?.method === 'DELETE' && url.endsWith('/holdings/lot-second')) {
        deleteCalls += 1
        return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({ ...archiveReceipt, idempotency_key: new Headers(init.headers as HeadersInit).get('Idempotency-Key') }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Actions for SAME lot lot-second' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive holding' }))
    expect(screen.getByRole('dialog').textContent).toMatch(/2 units.*USD.*unit cost 7 USD.*cost basis 14 USD.*lot-second/i)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm archive holding' }))
    await waitFor(() => expect(screen.getByText(/Holding archived.*lot-second/i)).toBeTruthy())
    expect(deleteCalls).toBe(1)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/holdings/lot-first') && init?.method === 'DELETE')).toBe(false)
    await waitFor(() => expect(document.querySelector('[data-holding-lot-id="lot-second"]')).toBeNull())
    expect(document.querySelector('[data-holding-lot-id="lot-first"]')).toBeTruthy()
  })

  it('dismisses a conflicting Add dialog to a connected recovery explanation without enabling writes', async () => {
    let postCalls = 0
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/overview')) return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-7"' }), json: async () => completeOverview } as Response)
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        return Promise.resolve(new Response(JSON.stringify({ error: { code: 'idempotency_conflict' } }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
    for (const [label, value] of [['Symbol', 'CONFLICT'], ['Instrument currency', 'USD'], ['Quantity', '2'], ['Unit cost', '5'], ['Cost basis', '10'], ['Holding currency', 'USD']] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: 'Create holding' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const recovery = screen.getByRole('alert')
    expect(recovery.textContent).toMatch(/frozen|conflicts with an existing request/i)
    expect(document.activeElement).toBe(recovery)
    const root = document.getElementById('root')
    if (root) expect(root.inert).toBe(false)
    else expect(document.querySelector('main[aria-hidden="true"]')).toBeNull()
    expect(postCalls).toBe(1)
    expect((screen.getByRole('button', { name: 'Add holding' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('dismisses a forbidden Archive dialog to a connected recovery explanation without enabling writes', async () => {
    let deleteCalls = 0
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/overview')) return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-7"' }), json: async () => completeOverview } as Response)
      if (init?.method === 'DELETE' && url.endsWith('/holdings/lot-a')) {
        deleteCalls += 1
        return Promise.resolve({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for AAA lot lot-a' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Actions for AAA lot lot-a' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive holding' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm archive holding' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel archive' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const recovery = screen.getByRole('alert')
    expect(recovery.textContent).toMatch(/not authorized|disabled/i)
    expect(document.activeElement).toBe(recovery)
    const root = document.getElementById('root')
    if (root) expect(root.inert).toBe(false)
    else expect(document.querySelector('main[aria-hidden="true"]')).toBeNull()
    expect(deleteCalls).toBe(1)
    expect((screen.getByRole('button', { name: 'Add holding' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows memory-boundary guidance on a fresh authenticated Holdings entry', async () => {
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-7"' }), json: async () => completeOverview } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
    expect(screen.getByText(/If an earlier holding change was not confirmed, check Holdings and Activity before adding it again/i)).toBeTruthy()
    expect(screen.getByText(/absence is not proof that no change was recorded/i)).toBeTruthy()
  })

  it.each([
    ['inline', 'network'], ['inline', 'server'], ['inline', 'malformed'], ['inline', 'unreadable'], ['inline', 'mismatched'],
    ['existing', 'network'], ['existing', 'server'], ['existing', 'malformed'], ['existing', 'unreadable'], ['existing', 'mismatched'],
  ] as const)('retains an identical full-App %s create attempt after %s uncertainty and scope return', async (mode, failure) => {
    let postCalls = 0
    let overviewCalls = 0
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/overview')) {
        overviewCalls += 1
        return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: `"portfolio-default-${overviewCalls + 6}"` }), json: async () => completeOverview } as Response)
      }
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        if (postCalls === 1) {
          if (failure === 'network') return Promise.reject(new TypeError('connection lost'))
          if (failure === 'server') return Promise.resolve(new Response(JSON.stringify({ error: { code: 'internal_error' } }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
          if (failure === 'unreadable') return Promise.resolve(new Response('{"operation":', { status: 201, headers: { 'Content-Type': 'application/json' } }))
          if (failure === 'mismatched') return Promise.resolve({ ok: true, status: 201, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({ operation: 'create', result: 'applied', holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-late', instrument_id: 'instrument-new', symbol: 'NEW', quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'active', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: null }, portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-late', activity_event_id: 'activity-late', idempotency_key: 'wrong-key-000000000000' }) } as Response)
          return Promise.resolve({ ok: true, status: 201, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({}) } as Response)
        }
        return Promise.resolve({ ok: true, status: 201, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({ operation: 'create', result: 'applied', holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-late', instrument_id: 'instrument-new', symbol: 'NEW', quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'active', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: null }, portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-late', activity_event_id: 'activity-late', idempotency_key: new Headers(init.headers as HeadersInit).get('Idempotency-Key') }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
    if (mode === 'existing') {
      fireEvent.click(screen.getByLabelText('Existing instrument ID'))
      fireEvent.change(screen.getByLabelText('Instrument ID'), { target: { value: 'instrument-new' } })
    } else {
      for (const [label, value] of [['Symbol', 'NEW'], ['Instrument currency', 'USD']] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    }
    for (const [label, value] of [['Quantity', '2'], ['Unit cost', '5'], ['Cost basis', '10'], ['Holding currency', 'USD']] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: 'Create holding' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/not confirmed|uncertainty|invalid holding receipt/i))
    const firstPost = fetchMock.mock.calls.find(([input, requestInit]) => String(input).endsWith('/holdings') && requestInit?.method === 'POST')
    const firstInit = firstPost?.[1]
    const firstKey = new Headers(firstInit?.headers as HeadersInit).get('Idempotency-Key')
    const expectedBody = mode === 'existing'
      ? JSON.stringify({ instrument: { instrument_id: 'instrument-new' }, quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD' })
      : JSON.stringify({ instrument: { symbol: 'NEW', currency: 'USD' }, quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD' })
    expect(firstInit?.body).toBe(expectedBody)
    expect(new Headers(firstInit?.headers as HeadersInit).get('If-Match')).toBe('"portfolio-default-7"')
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '3' } })
    expect((screen.getByLabelText('Quantity') as HTMLInputElement).value).toBe('2')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'USD' } })
    await waitFor(() => expect(overviewCalls).toBeGreaterThan(1))
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'MYR' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry same save' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Retry same save' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retry same save' }))
    await waitFor(() => expect(postCalls).toBe(2))
    const retryPost = fetchMock.mock.calls.filter(([input, requestInit]) => String(input).endsWith('/holdings') && requestInit?.method === 'POST')[1]
    expect(retryPost?.[1]?.body).toBe(firstInit?.body)
    expect(new Headers(retryPost?.[1]?.headers as HeadersInit).get('Idempotency-Key')).toBe(firstKey)
    expect(new Headers(retryPost?.[1]?.headers as HeadersInit).get('If-Match')).toBe('"portfolio-default-7"')
    await waitFor(() => expect(screen.getByText(/Holding added.*lot-late/i)).toBeTruthy())
  })

  it.each(['network', 'server', 'malformed', 'unreadable', 'mismatched'] as const)('retains an identical full-App archive attempt after %s uncertainty and blocks other lots', async (failure) => {
    let overviewCalls = 0
    let deleteCalls = 0
    const archiveReceipt = { operation: 'remove', result: 'applied', holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-a', instrument_id: 'instrument-a', symbol: 'AAA', quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'removed', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: '2026-01-03T12:00:00.000000000Z' }, portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-archive', activity_event_id: 'activity-archive', idempotency_key: '' }
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/overview')) {
        overviewCalls += 1
        return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: `"portfolio-default-${overviewCalls + 6}"` }), json: async () => completeOverview } as Response)
      }
      if (init?.method === 'DELETE' && url.endsWith('/holdings/lot-a')) {
        deleteCalls += 1
        if (deleteCalls === 1) {
          if (failure === 'network') return Promise.reject(new TypeError('connection lost'))
          if (failure === 'server') return Promise.resolve(new Response(JSON.stringify({ error: { code: 'internal_error' } }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
          if (failure === 'unreadable') return Promise.resolve(new Response('{"operation":', { status: 200, headers: { 'Content-Type': 'application/json' } }))
          if (failure === 'mismatched') return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({ ...archiveReceipt, idempotency_key: 'wrong-key-000000000000' }) } as Response)
          return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({}) } as Response)
        }
        return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => ({ ...archiveReceipt, idempotency_key: new Headers(init.headers as HeadersInit).get('Idempotency-Key') }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for AAA lot lot-a' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Actions for AAA lot lot-a' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive holding' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm archive holding' }))
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toMatch(/not confirmed|uncertainty|invalid holding receipt/i))
    const firstDelete = fetchMock.mock.calls.find(([input, requestInit]) => String(input).endsWith('/holdings/lot-a') && requestInit?.method === 'DELETE')
    const firstInit = firstDelete?.[1]
    const firstKey = new Headers(firstInit?.headers as HeadersInit).get('Idempotency-Key')
    expect(firstKey).toBeTruthy()
    expect(new Headers(firstInit?.headers as HeadersInit).get('If-Match')).toBe('"portfolio-default-7"')
    expect((screen.getByRole('button', { name: 'Confirm archive holding' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel archive' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((screen.getByRole('button', { name: 'Add holding' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'USD' } })
    await waitFor(() => expect(overviewCalls).toBeGreaterThan(1))
    fireEvent.change(screen.getByLabelText('Reporting currency'), { target: { value: 'MYR' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry same archive' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Retry same archive' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retry same archive' }))
    await waitFor(() => expect(deleteCalls).toBe(2))
    const retryDelete = fetchMock.mock.calls.filter(([input, requestInit]) => String(input).endsWith('/holdings/lot-a') && requestInit?.method === 'DELETE')[1]
    expect(retryDelete?.[0]).toBe(firstDelete?.[0])
    expect(new Headers(retryDelete?.[1]?.headers as HeadersInit).get('Idempotency-Key')).toBe(firstKey)
    expect(new Headers(retryDelete?.[1]?.headers as HeadersInit).get('If-Match')).toBe('"portfolio-default-7"')
    await waitFor(() => expect(screen.getByText(/Holding archived.*lot-a/i)).toBeTruthy())
  })

  it.each([
    ['add', 'logout'], ['add', 'expiry'], ['archive', 'logout'], ['archive', 'expiry'],
  ] as const)('aborts a pending full-App %s write on %s before accepting a late matching receipt', async (operation, authorityLoss) => {
    if (authorityLoss === 'expiry') vi.useFakeTimers()
    try {
      let resolveWrite: ((response: Response) => void) | undefined
      let writeInit: RequestInit | undefined
      let writeCalls = 0
      const expiry = new Date(Date.now() + (authorityLoss === 'expiry' ? 1000 : 10_000)).toISOString()
      const validAddReceipt = {
        operation: 'create', result: 'applied',
        holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-late', instrument_id: 'instrument-new', symbol: 'LATE', quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'active', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: null },
        portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null,
        actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-late', activity_event_id: 'activity-late',
        idempotency_key: '',
      }
      const validArchiveReceipt = {
        operation: 'remove', result: 'applied',
        holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-a', instrument_id: 'instrument-a', symbol: 'AAA', quantity: '2', unit_cost: '5', cost_basis: '10', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'removed', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: '2026-01-03T12:00:00.000000000Z' },
        portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null,
        actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-archive', activity_event_id: 'activity-archive',
        idempotency_key: '',
      }
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes('/auth/session')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: true, csrf_token: 'fixture-token', expires_at: expiry }) } as Response)
        if (url.includes('/overview')) return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: '"portfolio-default-7"' }), json: async () => completeOverview } as Response)
        const isWrite = operation === 'add' ? url.endsWith('/holdings') && init?.method === 'POST' : url.endsWith('/holdings/lot-a') && init?.method === 'DELETE'
        if (isWrite) {
          writeCalls += 1
          writeInit = init
          return new Promise<Response>((resolve) => { resolveWrite = resolve })
        }
        if (url.includes('/auth/logout')) return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => ({ authenticated: false }) } as Response)
        return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => completeOverview } as Response)
      })
      vi.stubGlobal('fetch', fetchMock)
      const waitForTest = authorityLoss === 'expiry' ? vi.waitFor : waitFor
      render(<App />)
      await waitForTest(() => expect(screen.getByRole('button', { name: 'Add holding' })).toBeTruthy())
      if (operation === 'add') {
        fireEvent.click(screen.getByRole('button', { name: 'Add holding' }))
        for (const [label, value] of [['Symbol', 'LATE'], ['Instrument currency', 'USD'], ['Quantity', '2'], ['Unit cost', '5'], ['Cost basis', '10'], ['Holding currency', 'USD']] as const) fireEvent.change(screen.getByLabelText(label), { target: { value } })
        fireEvent.click(screen.getByRole('button', { name: 'Create holding' }))
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Actions for AAA lot lot-a' }))
        fireEvent.click(screen.getByRole('menuitem', { name: 'Archive holding' }))
        fireEvent.click(screen.getByRole('button', { name: 'Confirm archive holding' }))
      }
      await waitForTest(() => expect(writeCalls).toBe(1))
      const signal = writeInit?.signal as AbortSignal | undefined
      expect(signal).toBeTruthy()
      if (authorityLoss === 'logout') {
        fireEvent.click(document.querySelector('.sign-out') as HTMLElement)
      } else {
        await act(async () => { vi.advanceTimersByTime(1000); await Promise.resolve() })
      }
      await waitForTest(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
      expect(signal?.aborted).toBe(true)
      expect(resolveWrite).toBeTypeOf('function')
      const receipt = operation === 'add' ? { ...validAddReceipt, idempotency_key: new Headers(writeInit?.headers as HeadersInit).get('Idempotency-Key') } : { ...validArchiveReceipt, idempotency_key: new Headers(writeInit?.headers as HeadersInit).get('Idempotency-Key') }
      resolveWrite!({ ok: true, status: operation === 'add' ? 201 : 200, headers: new Headers({ ETag: '"portfolio-default-8"' }), json: async () => receipt } as Response)
      await flushEffects()
      expect(screen.queryByText(/Holding (added|archived)/i)).toBeNull()
      expect(screen.queryByRole('button', { name: /Retry same (save|archive)/i })).toBeNull()
      expect(screen.queryByText(/LATE/i)).toBeNull()
      expect(fetchMock.mock.calls.filter(([input, requestInit]) => {
        const candidate = String(input)
        return operation === 'add' ? candidate.endsWith('/holdings') && requestInit?.method === 'POST' : candidate.endsWith('/holdings/lot-a') && requestInit?.method === 'DELETE'
      })).toHaveLength(1)
    } finally {
      if (authorityLoss === 'expiry') vi.useRealTimers()
    }
  })

  it('offers a generic session-check retry without reading private data before authority', async () => {
    let sessionChecks = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/session')) {
        sessionChecks += 1
        return sessionChecks === 1 ? Promise.reject(new Error('network details must stay private')) : Promise.resolve(authenticatedSession)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Could not check your session\. Try again\./i))
    expect(screen.getByRole('alert').textContent).not.toMatch(/network details must stay private/i)
    fireEvent.click(screen.getByRole('button', { name: 'Retry session check' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/v1/portfolios/'))).toBe(true)
  })

  it('keeps Settings and Reviews recoverable when the initial portfolio read fails', async () => {
    let overviewCalls = 0
    const fetchMock = authenticatedFetch((input) => {
      const url = String(input)
      if (url.includes('/overview')) {
        overviewCalls += 1
        return overviewCalls === 1 ? Promise.resolve({ ok: false, status: 500, json: async () => ({}) } as Response) : Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
      }
      if (url.includes('/reviews')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [], has_more: false }) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }))
    expect(screen.getByRole('heading', { name: 'Unable to load portfolio' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry portfolio read' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    expect(screen.getByRole('heading', { name: 'Unable to load portfolio' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry portfolio read' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Reviews' })).toBeTruthy())
    expect(fetchMock.mock.calls.some(([, init]) => ['POST', 'PUT', 'DELETE'].includes(String(init?.method || '').toUpperCase()))).toBe(false)
  })

  it.each([['clean', false], ['dirty', true]] as const)('keeps thesis tab selection and content aligned on %s navigation', async (_label, dirty) => {
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.includes('/thesis') && init?.method !== 'PUT') return Promise.resolve({ ok: false, status: 404, json: async () => ({}) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: /Investment thesis/ })).toBeTruthy())
    if (dirty) fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Protected navigation draft' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    if (!dirty) {
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Activity' })).toBeTruthy())
      expect(screen.getByRole('tab', { name: 'Activity' }).getAttribute('aria-selected')).toBe('true')
      expect(screen.queryByRole('heading', { name: /Investment thesis/ })).toBeNull()
      return
    }
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: /Investment thesis/ })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Holdings' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByDisplayValue('Protected navigation draft')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes and leave' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Activity' })).toBeTruthy())
    expect(screen.getByRole('tab', { name: 'Activity' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByDisplayValue('Protected navigation draft')).toBeNull()
  })

  it('keeps pending thesis save and history recovery independent through full-App Keep editing', async () => {
    const historyResolvers: Array<(value: Response) => void> = []
    const saveResolvers: Array<(value: Response) => void> = []
    const historySignals: AbortSignal[] = []
    const saveSignals: AbortSignal[] = []
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.endsWith('/history')) {
        historySignals.push(init?.signal as AbortSignal)
        return new Promise<Response>((resolve) => { historyResolvers.push(resolve) })
      }
      if (url.endsWith('/holdings/lot-a/thesis') && init?.method === 'PUT') {
        saveSignals.push(init.signal as AbortSignal)
        return new Promise<Response>((resolve) => { saveResolvers.push(resolve) })
      }
      if (url.endsWith('/holdings/lot-a/thesis')) return Promise.resolve({ ok: true, status: 200, json: async () => appThesis() } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View revision history' }))
    await waitFor(() => expect(historyResolvers).toHaveLength(1))
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Pending full-App draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(saveResolvers).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Close thesis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(historySignals[0]?.aborted).toBe(true)
    expect(saveSignals[0]?.aborted).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'View revision history' }))
    await waitFor(() => expect(historyResolvers).toHaveLength(2))
    historyResolvers[1]!({ ok: true, status: 200, json: async () => ({ items: [{ ...appThesis('lot-a', { revision: 2, revision_id: 'replacement-history', summary: 'Replacement history' }), created_at: '2026-01-03T12:00:00.000000000Z' }] }) } as Response)
    await waitFor(() => expect(screen.getByText('Replacement history')).toBeTruthy())
    historyResolvers[0]!({ ok: true, status: 200, json: async () => ({ items: [] }) } as Response)
    saveResolvers[0]!({ ok: true, status: 200, json: async () => appThesis('lot-a', { revision: 2, revision_id: 'late-revision', summary: 'Late stale save' }) } as Response)
    await flushEffects()
    expect(screen.getByDisplayValue('Pending full-App draft')).toBeTruthy()
    expect(screen.getByText('Replacement history')).toBeTruthy()
    expect(screen.queryByText('Late stale save')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Loading history…' })).toBeNull()
  })

  it('recovers a confirmed thesis save with a history GET without replaying PUT', async () => {
    let putCalls = 0
    let historyCalls = 0
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.endsWith('/history')) {
        historyCalls += 1
        return historyCalls === 1 ? Promise.resolve({ ok: false, status: 503, json: async () => ({}) } as Response) : Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [] }) } as Response)
      }
      if (url.endsWith('/holdings/lot-a/thesis') && init?.method === 'PUT') {
        putCalls += 1
        return Promise.resolve({ ok: true, status: 200, json: async () => appThesis('lot-a', { revision: 2, revision_id: 'saved-revision', summary: 'Confirmed full-App save' }) } as Response)
      }
      if (url.endsWith('/holdings/lot-a/thesis')) return Promise.resolve({ ok: true, status: 200, json: async () => appThesis() } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Holdings' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Open thesis for AAA lot lot-a' }))
    await waitFor(() => expect(screen.getByDisplayValue('Summary lot-a')).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Confirmed full-App save' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save thesis' }))
    await waitFor(() => expect(screen.getByText(/Thesis saved as revision 2/i)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View revision history' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy())
    expect(putCalls).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByText(/No revision history/)).toBeTruthy())
    expect(putCalls).toBe(1)
    expect(historyCalls).toBe(2)
  })

  it.each(['pending', 'malformed'] as const)('keeps %s initial portfolio reads recoverable on Settings and Reviews', async (mode) => {
    for (const destination of ['Settings', 'Reviews'] as const) {
      cleanup()
      let overviewCalls = 0
      let resolveInitial: ((value: Response) => void) | undefined
      const fetchMock = authenticatedFetch((input) => {
        const url = String(input)
        if (url.includes('/overview')) {
          overviewCalls += 1
          if (overviewCalls === 1 && mode === 'pending') return new Promise<Response>((resolve) => { resolveInitial = resolve })
          if (overviewCalls === 1) return Promise.resolve({ ok: true, status: 200, json: async () => ({ malformed: true }) } as Response)
          return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
        }
        if (url.includes('/reviews')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ items: [], has_more: false }) } as Response)
        return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
      })
      vi.stubGlobal('fetch', fetchMock)
      render(<App />)
      if (mode === 'pending') {
        await waitFor(() => expect(screen.getByRole('heading', { name: 'Loading portfolio' })).toBeTruthy())
        fireEvent.click(screen.getByRole('tab', { name: destination }))
        expect(screen.getByRole('heading', { name: `${destination} view` })).toBeTruthy()
        expect(screen.getByRole('heading', { name: 'Loading portfolio' })).toBeTruthy()
        resolveInitial!({ ok: false, status: 500, json: async () => ({}) } as Response)
      } else {
        await waitFor(() => expect(screen.getByRole('heading', { name: 'Unable to load portfolio' })).toBeTruthy())
        fireEvent.click(screen.getByRole('tab', { name: destination }))
      }
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Unable to load portfolio' })).toBeTruthy())
      expect(screen.getByRole('heading', { name: `${destination} view` })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /Retry portfolio read|Try again/ }))
      await waitFor(() => expect(screen.getByRole('heading', { name: destination })).toBeTruthy())
      expect(screen.getByRole('tab', { name: destination }).getAttribute('aria-selected')).toBe('true')
      expect(fetchMock.mock.calls.some(([, init]) => ['POST', 'PUT', 'DELETE'].includes(String(init?.method || '').toUpperCase()))).toBe(false)
    }
  })

  it('exercises Refresh through the production setup, decoder, and App path', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => strictMarketSetup } as Response)
      if (url.endsWith('/market-data/refresh')) return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => strictCompleteRefresh() } as Response)
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/market-data/refresh'))).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'View refresh details' })).toBeTruthy()
  })

  it('exercises the real HTTP server, production decoder, and full App path', async () => {
    const server = createServer((request: any, response: any) => {
      const path = request.url?.split('?')[0] || ''
      const body = path.endsWith('/auth/session') ? { authenticated: true, csrf_token: 'fixture-token', expires_at: expiresAt }
        : path.endsWith('/market-data/refresh') ? strictCompleteRefresh()
          : path.endsWith('/market-data') ? strictMarketSetup
            : path.includes('/overview') ? completeOverview
              : path.includes('/activity') ? { items: [], has_more: false }
                : path.includes('/reviews') ? { items: [], has_more: false }
                  : {}
      response.statusCode = 200
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify(body))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('HTTP fixture did not bind a TCP port')
    const baseURL = `http://127.0.0.1:${address.port}`
    const nativeFetch = globalThis.fetch
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => nativeFetch(new URL(String(input), baseURL), init))
    try {
      render(<App />)
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
      fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
      await waitFor(() => expect(screen.getByText('Prices refreshed. Complete valuation loaded.')).toBeTruthy())
      expect(screen.getByRole('button', { name: 'View refresh details' })).toBeTruthy()
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error: any) => error ? reject(error) : resolve()))
    }
  })

  it('blocks duplicate refresh activation while setup is unresolved', async () => {
    let setupCalls = 0
    let resolveSetup: ((value: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) {
        setupCalls += 1
        return new Promise<Response>((resolve) => { resolveSetup = resolve })
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    const refreshSpy = vi.spyOn(api, 'refreshMarketData').mockResolvedValue(strictCompleteRefresh())
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    const refresh = screen.getByRole('button', { name: 'Refresh prices' })
    fireEvent.click(refresh)
    fireEvent.click(refresh)
    expect(setupCalls).toBe(1)
    resolveSetup!({ ok: true, status: 200, json: async () => strictMarketSetup } as Response)
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledOnce())
  })

  it('clears retained refresh details when setup loses authorization', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: false, status: 401, json: async () => ({}) } as Response)
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'View refresh details' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Personal Portfolio' })).toBeNull()
  })

  it('keeps full-App feedback identity across filter replacement and retries the same authority attempt', async () => {
    const feedback = { feedback_id: 'feedback-app', portfolio_id: 'portfolio-default', review_id: 'review-app', decision: 'agree', note: 'Keep same authority', occurred_at: '2026-01-02T12:00:00.000000000Z', submitted_by: { principal_id: 'local-owner', principal_type: 'browser_user', permissions: ['portfolio:read'] } }
    let feedbackCalls = 0
    let pendingFeedback: { signal?: AbortSignal; resolve: (response: Response) => void; init?: RequestInit } | undefined
    const fetchMock = authenticatedFetch((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reviews/') && url.includes('/feedback')) {
        feedbackCalls += 1
        if (feedbackCalls === 1) return new Promise<Response>((resolve) => { pendingFeedback = { signal: init?.signal as AbortSignal | undefined, resolve, init } })
        return appResponse(feedback, 201)
      }
      if (url.endsWith('/review-app')) return appResponse(appReview)
      if (url.includes('/reviews')) return url.includes('status=incomplete') ? appResponse({ items: [], has_more: false }) : appResponse({ items: [appReview], has_more: false })
      if (url.includes('/overview')) return appResponse(completeOverview)
      return appResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Reviews' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'View review details' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View review details' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Record human feedback' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('Optional note'), { target: { value: 'Keep same authority' } })
    fireEvent.click(screen.getByRole('button', { name: 'Record feedback' }))
    await waitFor(() => expect(pendingFeedback).toBeTruthy())
    const firstKey = new Headers(pendingFeedback?.init?.headers as HeadersInit).get('Idempotency-Key')
    const firstBody = pendingFeedback?.init?.body
    expect(firstKey).toMatch(/^feedback-/)
    expect(firstBody).toBe(JSON.stringify({ decision: 'agree', note: 'Keep same authority' }))

    fireEvent.change(screen.getByLabelText('Review status'), { target: { value: 'incomplete' } })
    await waitFor(() => expect(screen.getByText(/No reviews match/)).toBeTruthy())
    expect(pendingFeedback?.signal?.aborted).toBe(true)
    pendingFeedback!.resolve(await appResponse(feedback, 201))
    await flushEffects()
    expect(screen.queryByText(/Feedback recorded at/)).toBeNull()

    fireEvent.change(screen.getByLabelText('Review status'), { target: { value: 'all' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'View review details' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View review details' }))
    await waitFor(() => expect((screen.getByLabelText('Optional note') as HTMLTextAreaElement).value).toBe('Keep same authority'))
    fireEvent.click(screen.getByRole('button', { name: 'Record feedback' }))
    await waitFor(() => expect(screen.getByText(/Feedback recorded at/)).toBeTruthy())
    const feedbackRequests = fetchMock.mock.calls.filter(([input]) => String(input).includes('/reviews/') && String(input).includes('/feedback'))
    expect(feedbackRequests).toHaveLength(2)
    const secondHeaders = new Headers(feedbackRequests[1]?.[1]?.headers as HeadersInit)
    expect(secondHeaders.get('Idempotency-Key')).toBe(firstKey)
    expect(feedbackRequests[1]?.[1]?.body).toBe(firstBody)
  })

  it('aborts full-App feedback on sign-out and ignores a valid old receipt without resurrecting private state', async () => {
    const feedback = { feedback_id: 'feedback-late', portfolio_id: 'portfolio-default', review_id: 'review-app', decision: 'agree', note: null, occurred_at: '2026-01-02T12:00:00.000000000Z', submitted_by: { principal_id: 'local-owner', principal_type: 'browser_user', permissions: ['portfolio:read'] } }
    let pendingFeedback: { signal?: AbortSignal; resolve: (response: Response) => void } | undefined
    let feedbackCalls = 0
    const fetchMock = authenticatedFetch((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reviews/') && url.includes('/feedback')) {
        feedbackCalls += 1
        return new Promise<Response>((resolve) => { pendingFeedback = { signal: init?.signal as AbortSignal | undefined, resolve } })
      }
      if (url.endsWith('/review-app')) return appResponse(appReview)
      if (url.includes('/reviews')) return appResponse({ items: [appReview], has_more: false })
      if (url.includes('/overview')) return appResponse(completeOverview)
      if (url.includes('/auth/logout')) return appResponse({}, 200)
      return appResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Reviews' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'View review details' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View review details' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Record human feedback' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Record feedback' }))
    await waitFor(() => expect(pendingFeedback).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
    expect(pendingFeedback?.signal?.aborted).toBe(true)
    pendingFeedback!.resolve(await appResponse(feedback, 201))
    await flushEffects()
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
    expect(screen.queryByText(/Feedback recorded at/)).toBeNull()
    expect(feedbackCalls).toBe(1)
  })

  it('proves full-App list scope keeps the current filtered rows after a valid old page settles last', async () => {
    const stale = appReviewFor('review-stale-list', { status: 'complete', recommendation: 'hold', rationale: 'Obsolete complete response', lifecycle: { historical_status: 'complete', current_snapshot_id: 'snap-1', outdated: false } })
    const current = appReviewFor('review-current-list', { status: 'incomplete', recommendation: 'no_recommendation', rationale: 'Current incomplete response', evidence: [], sourced_facts: [], lifecycle: { historical_status: 'incomplete', current_snapshot_id: 'snap-1', outdated: false } })
    const requests: Array<{ signal?: AbortSignal; resolve: (response: Response) => void }> = []
    const fetchMock = authenticatedFetch((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reviews?')) return new Promise<Response>((resolve) => { requests.push({ signal: init?.signal as AbortSignal | undefined, resolve }) })
      if (url.includes('/overview')) return appResponse(completeOverview)
      return appResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(requests).toHaveLength(1))

    fireEvent.change(screen.getByLabelText('Review status'), { target: { value: 'incomplete' } })
    expect(requests[0]?.signal?.aborted).toBe(true)
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1]?.signal?.aborted).toBe(false)

    await act(async () => {
      requests[1]!.resolve(await appResponse({ items: [current], has_more: false }))
      for (let index = 0; index < 30; index += 1) await Promise.resolve()
    })
    expect(screen.getByText('Current incomplete response')).toBeTruthy()
    expect((screen.getByLabelText('Review status') as HTMLSelectElement).value).toBe('incomplete')
    expect(screen.getByRole('button', { name: 'View review details' }).getAttribute('data-review-id')).toBe('review-current-list')

    await act(async () => {
      requests[0]!.resolve(await appResponse({ items: [stale], has_more: false }))
      for (let index = 0; index < 30; index += 1) await Promise.resolve()
    })
    expect(screen.queryByText('Obsolete complete response')).toBeNull()
    expect(screen.getByText('Current incomplete response')).toBeTruthy()
    expect((screen.getByLabelText('Review status') as HTMLSelectElement).value).toBe('incomplete')
    expect(screen.getByRole('button', { name: 'View review details' }).getAttribute('data-review-id')).toBe('review-current-list')
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/feedback') && init?.method === 'POST')).toBe(false)
  })

  it('proves full-App detail does not resurrect the valid original review after filter replacement', async () => {
    const original = appReviewFor('review-original-detail', { status: 'incomplete', recommendation: 'no_recommendation', rationale: 'Original immutable detail rationale', model_opinion: 'Original detail opinion', evidence: [], sourced_facts: [], lifecycle: { historical_status: 'incomplete', current_snapshot_id: 'snap-1', outdated: false } })
    const filteredSibling = appReviewFor('review-filtered-sibling', { status: 'incomplete', recommendation: 'no_recommendation', rationale: 'Current filtered response', evidence: [], sourced_facts: [], lifecycle: { historical_status: 'incomplete', current_snapshot_id: 'snap-1', outdated: false } })
    let detailPending: { signal?: AbortSignal; resolve: (response: Response) => void } | undefined
    let filteredListPending: { signal?: AbortSignal; resolve: (response: Response) => void } | undefined
    const fetchMock = authenticatedFetch((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/review-original-detail')) return new Promise<Response>((resolve) => { detailPending = { signal: init?.signal as AbortSignal | undefined, resolve } })
      if (url.includes('status=incomplete')) return new Promise<Response>((resolve) => { filteredListPending = { signal: init?.signal as AbortSignal | undefined, resolve } })
      if (url.includes('/reviews?')) return appResponse({ items: [original], has_more: false })
      if (url.includes('/overview')) return appResponse(completeOverview)
      return appResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'View review details' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'View review details' }))
    await waitFor(() => expect(detailPending).toBeTruthy())

    fireEvent.change(screen.getByLabelText('Review status'), { target: { value: 'incomplete' } })
    expect(detailPending?.signal?.aborted).toBe(true)
    await waitFor(() => expect(filteredListPending).toBeTruthy())
    expect(filteredListPending?.signal?.aborted).toBe(false)
    await act(async () => {
      filteredListPending!.resolve(await appResponse({ items: [original, filteredSibling], has_more: false }))
      for (let index = 0; index < 30; index += 1) await Promise.resolve()
    })
    expect(screen.getByText('Current filtered response')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Record human feedback' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close review detail' })).toBeNull()

    await act(async () => {
      detailPending!.resolve(await appResponse(original))
      for (let index = 0; index < 30; index += 1) await Promise.resolve()
    })
    expect(screen.queryByRole('heading', { name: 'Record human feedback' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close review detail' })).toBeNull()
    expect(screen.getByText('Current filtered response')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'View review details' })).toHaveLength(2)
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/feedback') && init?.method === 'POST')).toBe(false)
  })

  it('records a purchase through the full App decoder and targets the receipt lot', async () => {
    const purchaseOverview: PortfolioOverview = {
      ...completeOverview,
      holdings: [{ ...completeOverview.holdings[0], instrument_id: 'instrument-a', exchange: 'XNAS' }],
    }
    const purchaseHolding = { ...purchaseOverview.holdings[0], lot_id: 'lot-purchase', symbol: 'AAA', instrument_id: 'instrument-a', quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00' }
    const purchaseReceipt = { operation: 'create', result: 'applied', holding: { portfolio_id: 'portfolio-default', holding_id: 'lot-purchase', instrument_id: 'instrument-a', symbol: 'AAA', quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'active', created_at: '2026-01-02T12:00:00.000000000Z', removed_at: null }, portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-purchase', activity_event_id: 'activity-purchase', idempotency_key: '' }
    let overviewCalls = 0
    let postCalls = 0
    const fetchMock = authenticatedFetch((input, init) => {
      const url = String(input)
      if (url.endsWith('/holdings') && init?.method === 'POST') {
        postCalls += 1
        return Promise.resolve({ ok: true, status: 201, headers: new Headers({ ETag: '"portfolio-default-8"', 'Content-Type': 'application/json' }), json: async () => ({ ...purchaseReceipt, idempotency_key: new Headers(init.headers as HeadersInit).get('Idempotency-Key') }) } as Response)
      }
      if (url.includes('/overview')) {
        overviewCalls += 1
        return Promise.resolve({ ok: true, status: 200, headers: new Headers({ ETag: `"portfolio-default-${overviewCalls + 6}"` }), json: async () => ({ ...purchaseOverview, holdings: overviewCalls >= 2 ? [purchaseOverview.holdings[0], purchaseHolding] : purchaseOverview.holdings }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => purchaseOverview } as Response)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Holdings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add purchase' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Investment already held' }), { target: { value: 'lot-a' } })
    fireEvent.change(screen.getByLabelText('Quantity (units)'), { target: { value: '1.5' } })
    fireEvent.change(screen.getByLabelText('Unit cost (USD per unit)'), { target: { value: '10.00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save purchase' }))
    await waitFor(() => expect(screen.getByText(/Purchase recorded.*lot-purchase/i)).toBeTruthy())
    expect(postCalls).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Show recorded lot' }))
    await waitFor(() => expect(document.querySelector('[data-holding-lot-id="lot-purchase"]')).toBeTruthy())
    expect(document.activeElement).toBe(document.querySelector('[data-holding-lot-id="lot-purchase"]'))
  })

  it('withholds a nonempty zero reporting total on Overview', async () => {
    const zeroTotal: PortfolioOverview = { ...completeOverview, snapshot: { ...completeOverview.snapshot, reporting_total: '0' } }
    vi.stubGlobal('fetch', authenticatedFetch(() => Promise.resolve({ ok: true, status: 200, json: async () => zeroTotal } as Response)))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(screen.queryByText('0 MYR')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Valuation total withheld' })).toBeTruthy()
  })

  it('rejects a malformed confirmed-read response without crashing or claiming recovery', async () => {
    let overviewCalls = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/market-data')) return Promise.resolve({ ok: true, status: 200, json: async () => strictMarketSetup } as Response)
      if (url.includes('/overview')) {
        overviewCalls += 1
        if (overviewCalls === 2) return Promise.resolve({ ok: true, status: 200, json: async () => ({ portfolio: completeOverview.portfolio }) } as Response)
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => completeOverview } as Response)
    })
    vi.spyOn(api, 'refreshMarketData').mockResolvedValue(strictCompleteRefresh())
    vi.stubGlobal('fetch', authenticatedFetch(fetchMock))
    render(<App />)
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Personal Portfolio' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Refresh prices' }))
    await waitFor(() => expect(screen.getAllByText(/Prices refreshed, but Holdings could not be reloaded/).length).toBeGreaterThan(0))
    expect(screen.getByRole('button', { name: 'View refresh details' })).toBeTruthy()
  })
})
