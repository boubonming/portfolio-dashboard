(() => {
  const portfolioID = 'portfolio-default'
  const instrumentID = 'instrument-aaa'
  const baseHolding = {
    lot_id: 'lot-existing', symbol: 'AAA', name: 'AAA Fund', description: 'Synthetic existing AAA holding', instrument_id: instrumentID, exchange: 'XNAS',
    quantity: '2', currency: 'USD', unit_cost: '5', cost_basis: '10', latest_price: '50.5', latest_value: '101', reporting_value: '100.5', quote_source: 'fixture',
    freshness: { status: 'fresh' }, data_quality: [], missing_broker: false, missing_acquisition_date: false,
  }
  const receiptHolding = {
    ...baseHolding, lot_id: 'lot-purchase', holding_id: 'lot-purchase', quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00', created_at: '2026-01-02T12:00:00.000000000Z', lifecycle: 'active', removed_at: null,
  }
  let recorded = false
  let postCalls = 0
  let overviewCalls = 0
  let originalKey = ''
  const uncertain = new URLSearchParams(location.search).has('purchase-uncertain')
  const readFailure = new URLSearchParams(location.search).has('purchase-read-failure')
  const overview = () => ({
    portfolio: { id: portfolioID, name: 'Synthetic Purchase Portfolio', default_reporting_currency: 'MYR' },
    reporting_currency: 'MYR',
    snapshot: { state: 'no_snapshot', complete: false, subtotals: [] },
    holdings: recorded ? [baseHolding, receiptHolding] : [baseHolding],
  })
  const response = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
  const realFetch = window.fetch.bind(window)
  window.__purchase = { requests: [], reset: () => { recorded = false; postCalls = 0; overviewCalls = 0; originalKey = '' } }
  window.fetch = (input, init = {}) => {
    const raw = String(input)
    const url = new URL(raw, location.origin)
    const headers = new Headers(init.headers)
    window.__purchase.requests.push({ url: raw, method: init.method || 'GET', body: init.body || null, ifMatch: headers.get('If-Match'), idempotencyKey: headers.get('Idempotency-Key') })
    if (url.pathname.endsWith('/auth/session')) return Promise.resolve(response({ authenticated: true, csrf_token: 'synthetic-csrf', expires_at: new Date(Date.now() + 3600000).toISOString() }))
    if (url.pathname.endsWith('/auth/logout')) return Promise.resolve(response({}))
    if (url.pathname.endsWith('/overview')) {
      overviewCalls += 1
      if (readFailure && overviewCalls === 2 && recorded) return Promise.resolve(response({ error: { code: 'synthetic_read_failure' } }, 503))
      return Promise.resolve(response(overview(), 200, { ETag: `"${portfolioID}-${recorded ? 8 : 7}"` }))
    }
    if (url.pathname.endsWith('/market-data')) return Promise.resolve(response({ portfolio_id: portfolioID, etag: '"setup-1"', providers: [], instruments: [] }))
    if (url.pathname.endsWith('/holdings') && init.method === 'POST') {
      postCalls += 1
      const key = headers.get('Idempotency-Key') || ''
      if (uncertain && postCalls === 1) {
        originalKey = key
        recorded = true
        return Promise.reject(new TypeError('synthetic connection loss after commit'))
      }
      if (uncertain && key !== originalKey) return Promise.resolve(response({ error: { code: 'idempotency_conflict' } }, 409))
      recorded = true
      return Promise.resolve(response({ operation: 'create', result: 'applied', holding: { portfolio_id: portfolioID, holding_id: receiptHolding.lot_id, instrument_id: instrumentID, symbol: 'AAA', quantity: '1.5', unit_cost: '10.00', cost_basis: '15.00', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'active', created_at: receiptHolding.created_at, removed_at: null }, portfolio_revision: 8, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-purchase', activity_event_id: 'activity-purchase', idempotency_key: key }, 201, { ETag: `"${portfolioID}-8"` }))
    }
    return realFetch(input, init)
  }
})()
