#!/usr/bin/env node
// PURCHASE_APP_URL=http://127.0.0.1:4173/ PURCHASE_CDP_ENDPOINT=http://127.0.0.1:9222 node scripts/purchase-production-check.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const appURL = process.env.PURCHASE_APP_URL || 'http://127.0.0.1:4173/'
const cdpEndpoint = process.env.PURCHASE_CDP_ENDPOINT || 'http://127.0.0.1:9222'
const fixture = await readFile(new URL('./purchase-synthetic-fixture.js', import.meta.url), 'utf8')
const capture = JSON.parse(await readFile(new URL('../src/fixtures/purchase-http-capture.json', import.meta.url), 'utf8'))
const fixtureWithCapture = `window.__purchaseCapture = ${JSON.stringify(capture)};\n${fixture}`
async function targetWebSocketURL() {
  if (cdpEndpoint.startsWith('ws://') || cdpEndpoint.startsWith('wss://')) return cdpEndpoint
  const response = await fetch(`${cdpEndpoint.replace(/\/$/, '')}/json/list`)
  assert.equal(response.ok, true)
  const targets = await response.json()
  const page = targets.find((target) => target.type === 'page')
  assert.ok(page?.webSocketDebuggerUrl)
  return page.webSocketDebuggerUrl
}
const socket = new WebSocket(await targetWebSocketURL())
let nextID = 0
const pending = new Map()
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (!message.id || !pending.has(message.id)) return
  const { resolve, reject } = pending.get(message.id)
  pending.delete(message.id)
  if (message.error) reject(new Error(message.error.message))
  else resolve(message.result)
})
await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
function command(method, params = {}) {
  const id = ++nextID
  const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
  socket.send(JSON.stringify({ id, method, params }))
  return promise
}
async function evaluate(expression) {
  const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Browser evaluation failed')
  return result.result?.value
}
async function waitFor(expression, timeout = 10000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await evaluate(expression)) return
    await new Promise((resolve) => setTimeout(resolve, 75))
  }
  throw new Error(`Timed out waiting for ${expression}`)
}
async function keyPress(key) {
  const keyCode = { Tab: 9, Enter: 13, ArrowDown: 40, ArrowUp: 38, Escape: 27 }[key]
  const params = { key, code: key, modifiers: 0, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
  await command('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) })
  await command('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
  await new Promise((resolve) => setTimeout(resolve, 80))
}
async function activeControl() {
  return evaluate('(() => { const node = document.activeElement; if (!node) return {}; return { tag: node.tagName, id: node.id, label: node.labels?.[0]?.textContent?.trim(), text: node.textContent?.trim(), aria: node.getAttribute("aria-label") }; })()')
}
async function tabUntil(predicate, timeout = 10000) {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (predicate(await activeControl())) return
    await keyPress('Tab')
  }
  throw new Error('Timed out finding keyboard control')
}
async function activateButton(label) {
  await tabUntil((active) => active.tag === 'BUTTON' && active.text === label)
  await keyPress('Enter')
}
async function focusControl(label) {
  await tabUntil((active) => active.label === label || active.aria === label)
}
async function typeControl(label, value) {
  await focusControl(label)
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Control', code: 'ControlLeft', modifiers: 2, windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17 })
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 })
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 })
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', modifiers: 0, windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17 })
  await command('Input.insertText', { text: value })
  await new Promise((resolve) => setTimeout(resolve, 100))
}
async function purchaseFields() {
  return evaluate('(() => ({ selected: document.querySelector("#purchase-holding")?.value || "", quantity: document.querySelector("#purchase-quantity")?.value || "", unitCost: document.querySelector("#purchase-unit-cost")?.value || "", date: document.querySelector("#purchase-date")?.value || "" }))()')
}
async function checkModalGeometry(label) {
  const geometry = await evaluate('(() => { const dialog = document.querySelector("[role=dialog]"); if (!dialog) return null; const dialogRect = dialog.getBoundingClientRect(); const controls = [...dialog.querySelectorAll("button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])")].map((node) => { const rect = node.getBoundingClientRect(); return { tag: node.tagName, label: node.getAttribute("aria-label") || node.labels?.[0]?.textContent?.trim() || node.textContent?.trim(), left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }; }); return { dialog: { left: dialogRect.left, right: dialogRect.right, top: dialogRect.top, bottom: dialogRect.bottom, width: dialogRect.width, height: dialogRect.height }, controls, viewport: innerWidth }; })()')
  assert.ok(geometry, `${label} modal is missing`)
  assert.ok(geometry.dialog.left >= -1 && geometry.dialog.right <= geometry.viewport + 1, `${label} modal exceeds viewport: ${JSON.stringify(geometry)}`)
  for (const control of geometry.controls) {
    assert.ok(control.width > 0 && control.height > 0, `${label} control is not measurable: ${JSON.stringify(control)}`)
    assert.ok(control.left >= -1 && control.right <= geometry.viewport + 1, `${label} control exceeds viewport: ${JSON.stringify(control)}`)
  }
  return geometry
}
async function checkEditablePurchaseGeometry(label) {
  const geometry = await evaluate('(() => { const dialog = document.querySelector("[role=dialog]"); if (!dialog) return null; const selectors = ["#purchase-holding", "#purchase-quantity", "#purchase-unit-cost", "#purchase-date"]; const controls = selectors.map((selector) => { const node = document.querySelector(selector); if (!node) return null; const rect = node.getBoundingClientRect(); return { selector, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, disabled: Boolean(node.disabled) }; }).filter(Boolean); const summary = [...dialog.querySelectorAll("h3")].find((node) => node.textContent?.trim() === "Using this investment"); const summaryRect = summary?.parentElement?.getBoundingClientRect(); return { controls, summary: summaryRect ? { left: summaryRect.left, right: summaryRect.right, top: summaryRect.top, bottom: summaryRect.bottom, width: summaryRect.width, height: summaryRect.height } : null, viewport: innerWidth }; })()')
  assert.ok(geometry, `${label} editable form is missing`)
  assert.equal(geometry.controls.length, 4, `${label} editable controls are incomplete: ${JSON.stringify(geometry)}`)
  assert.ok(geometry.summary, `${label} selected investment summary is missing: ${JSON.stringify(geometry)}`)
  for (const control of [...geometry.controls, geometry.summary]) {
    assert.ok(control.width > 0 && control.height > 0, `${label} element is not measurable: ${JSON.stringify(geometry)}`)
    assert.ok(control.left >= -1 && control.right <= geometry.viewport + 1, `${label} element exceeds viewport: ${JSON.stringify(geometry)}`)
  }
  assert.ok(geometry.controls.every((control) => !control.disabled), `${label} controls are not editable: ${JSON.stringify(geometry)}`)
  return geometry
}
async function chooseHolding() {
  await focusControl('Investment already held')
  await keyPress('ArrowDown')
  await keyPress('Enter')
  await typeControl('Quantity (units)', '1.5')
  await typeControl('Unit cost (USD per unit)', '10.00')
}
async function checkViewport(label) {
  const state = await evaluate('({ width: innerWidth, root: document.documentElement.scrollWidth, body: document.body.scrollWidth, active: document.activeElement?.id || document.activeElement?.textContent?.trim() })')
  assert.ok(state.root <= state.width + 1, `${label} root overflow: ${JSON.stringify(state)}`)
  assert.ok(state.body <= state.width + 1, `${label} body overflow: ${JSON.stringify(state)}`)
  return state
}
await command('Page.enable')
await command('Runtime.enable')
await command('Page.addScriptToEvaluateOnNewDocument', { source: fixtureWithCapture })
const results = []
for (const width of [1280, 320]) {
  await command('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false })
  await command('Page.navigate', { url: `${appURL}?purchase-discard=${width}` })
  await waitFor('Boolean([...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Add purchase"))')
  await activateButton('Add purchase')
  await chooseHolding()
  await activateButton('Cancel')
  await waitFor('Boolean([...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Resume purchase"))')
  await activateButton('Resume purchase')
  await waitFor('Boolean(document.querySelector("[role=dialog]"))')
  assert.deepEqual(await purchaseFields(), { selected: 'lot-api', quantity: '1.5', unitCost: '10.00', date: '' })
  await activateButton('Cancel')
  await activateButton('Discard draft')
  assert.equal(await evaluate('Boolean(document.body.textContent?.includes("Resume purchase"))'), false)
  const discardState = await checkViewport(`${width}px discard`)

  await command('Page.navigate', { url: `${appURL}?purchase-uncertain=${width}&purchase-read-failure=1&purchase-long-label=1` })
  await waitFor('Boolean([...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Add purchase"))')
  await activateButton('Add purchase')
  await chooseHolding()
  const editableGeometry = await checkEditablePurchaseGeometry(`${width}px editable purchase`)
  await typeControl('Quantity (units)', '-1')
  await activateButton('Save purchase')
  await waitFor('Boolean(document.body.textContent?.includes("Enter a quantity greater than 0"))')
  assert.equal((await activeControl()).label, 'Quantity (units)')
  assert.equal((await evaluate('window.__purchase.requests.filter((request) => request.method === "POST").length')), 0)
  await typeControl('Quantity (units)', '1.5')
  assert.deepEqual(await purchaseFields(), { selected: 'lot-api', quantity: '1.5', unitCost: '10.00', date: '' })
  await activateButton('Save purchase')
  await waitFor('Boolean(document.body.textContent?.includes("Network uncertainty"))')
  const uncertainControls = await evaluate('(() => ({ save: document.querySelector("[role=dialog] button[type=submit]")?.textContent?.trim() || "", quantityDisabled: Boolean(document.querySelector("#purchase-quantity")?.disabled), retry: [...document.querySelectorAll("[role=dialog] button")].find((node) => node.textContent?.trim() === "Retry same save")?.disabled ?? null }))()')
  assert.deepEqual(uncertainControls, { save: 'Save purchase', quantityDisabled: true, retry: false })
  assert.equal(await evaluate('Boolean(document.querySelector("[role=dialog]"))'), true)
  const initialUncertainFields = await purchaseFields()
  assert.deepEqual(initialUncertainFields, { selected: 'lot-api', quantity: '1.5', unitCost: '10.00', date: '' })
  await activateButton('Cancel')
  await waitFor('Boolean(document.body.textContent?.includes("Retry same save"))')
  await activateButton('Retry same save')
  await waitFor('Boolean(document.querySelector("[role=dialog]"))')
  assert.deepEqual(await purchaseFields(), initialUncertainFields)
  const modalGeometry = await checkModalGeometry(`${width}px uncertain open modal`)
  await activateButton('Retry same save')
  await waitFor('Boolean(document.body.textContent?.includes("Purchase confirmed on retry"))')
  assert.equal(await evaluate('Boolean([...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Retry same save"))'), false)
  assert.equal(await evaluate('Boolean(document.body.textContent?.includes("Network uncertainty"))'), false)
  await waitFor('Boolean(document.body.textContent?.includes("Holdings could not be reloaded"))')
  const postBeforeReadRetry = await evaluate('window.__purchase.requests.filter((request) => request.method === "POST")')
  assert.equal(postBeforeReadRetry.length, 2)
  assert.equal(postBeforeReadRetry[0].body, capture.requests[2].body)
  assert.equal(postBeforeReadRetry[1].body, capture.requests[2].body)
  assert.equal(postBeforeReadRetry[0].body, postBeforeReadRetry[1].body)
  assert.equal(postBeforeReadRetry[0].idempotencyKey, postBeforeReadRetry[1].idempotencyKey)
  assert.equal(postBeforeReadRetry[0].ifMatch, postBeforeReadRetry[1].ifMatch)
  await activateButton('Retry loading holdings')
  await waitFor(`Boolean([...document.querySelectorAll('[data-holding-lot-id]')].some((node) => node.getAttribute('data-holding-lot-id') === ${JSON.stringify(capture.durable.new_lot_id)}))`)
  await activateButton('Show recorded lot')
  await waitFor(`Boolean(document.activeElement?.getAttribute('data-holding-lot-id') === ${JSON.stringify(capture.durable.new_lot_id)})`)
  const uncertainState = await checkViewport(`${width}px uncertain retry`)
  const requests = await evaluate('window.__purchase.requests')
  assert.equal(requests.filter((request) => request.method === 'POST').length, 2)
  results.push({ width, discardState, uncertainState, editableGeometry, modalGeometry, requests })
}
console.log(JSON.stringify({ results }, null, 2))
socket.close()
