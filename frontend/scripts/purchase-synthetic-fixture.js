(() => {
  const capture = window.__purchaseCapture || null
  const noSnapshotOverview = capture?.overview_no_snapshot?.body
  const afterOverview = capture?.overview_after_create?.body
  const capturedReceipt = capture?.create?.body
  const portfolioID = noSnapshotOverview?.portfolio?.id || 'portfolio-default'
  const instrumentID = noSnapshotOverview?.holdings?.[0]?.instrument_id || 'instrument-aaa'
  const existingLotID = noSnapshotOverview?.holdings?.[0]?.lot_id || 'lot-existing'
  const recordedLotID = capture?.durable?.new_lot_id || 'lot-purchase'
  const baseHolding = {
    ...(noSnapshotOverview?.holdings?.[0] || {}), lot_id: existingLotID, instrument_id: instrumentID,
  }
  const receiptHolding = {
    ...baseHolding, lot_id: recordedLotID, holding_id: recordedLotID, quantity: '1.5', unit_cost: '10.00', cost_basis: '15.0000', created_at: '2026-01-02T12:00:00.000000000Z', lifecycle: 'active', removed_at: null,
  }
  let recorded = false
  let postCalls = 0
  let overviewCalls = 0
  let originalKey = ''
  const uncertain = new URLSearchParams(location.search).has('purchase-uncertain')
  const readFailure = new URLSearchParams(location.search).has('purchase-read-failure')
  const longLabels = new URLSearchParams(location.search).has('purchase-long-label')
  const overview = () => {
    const source = recorded && afterOverview ? afterOverview : noSnapshotOverview || ({
      portfolio: { id: portfolioID, name: 'Synthetic Purchase Portfolio', default_reporting_currency: 'MYR' }, reporting_currency: 'MYR',
      snapshot: { state: 'no_snapshot', complete: false, subtotals: [] }, holdings: [baseHolding],
    })
    if (!longLabels) return source
    return { ...source, holdings: source.holdings.map((holding) => ({ ...holding, description: 'A contract-valid investment label with a deliberately long description for narrow modal wrapping and reachable controls' })) }
  }
  const response = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
  const capturedReceiptForKey = (key) => capturedReceipt ? { ...capturedReceipt, idempotency_key: key } : null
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
      return Promise.resolve(response(overview(), 200, { ETag: recorded ? capture?.overview_after_create?.headers?.ETag || `"${portfolioID}-1"` : capture?.overview_no_snapshot?.headers?.ETag || `"${portfolioID}-0"` }))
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
      return Promise.resolve(response(capturedReceiptForKey(key) || { operation: 'create', result: 'applied', holding: { portfolio_id: portfolioID, holding_id: receiptHolding.lot_id, instrument_id: instrumentID, symbol: 'FIX', quantity: '1.5', unit_cost: '10.00', cost_basis: '15.0000', currency: 'USD', account_id: null, acquisition_date: null, lifecycle: 'active', created_at: receiptHolding.created_at, removed_at: null }, portfolio_revision: 1, snapshot_state: 'no_snapshot', current_snapshot_id: null, actor: { category: 'browser_user', id: 'local-owner', permissions: ['portfolio:read'] }, audit_event_id: 'audit-purchase', activity_event_id: 'activity-purchase', idempotency_key: key }, 201, { ETag: capture?.create?.headers?.ETag || `"${portfolioID}-1"` }))
    }
    return realFetch(input, init)
  }
})()
