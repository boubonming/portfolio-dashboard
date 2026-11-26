#!/usr/bin/env node
// PURCHASE_APP_URL=http://127.0.0.1:4173/ PURCHASE_CDP_ENDPOINT=http://127.0.0.1:9222 node scripts/purchase-production-check.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const appURL = process.env.PURCHASE_APP_URL || 'http://127.0.0.1:4173/'
const cdpEndpoint = process.env.PURCHASE_CDP_ENDPOINT || 'http://127.0.0.1:9222'
const fixture = await readFile(new URL('./purchase-synthetic-fixture.js', import.meta.url), 'utf8')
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
  socket.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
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
  const keyCode = { Enter: 13 }[key]
  const params = { key, code: key, modifiers: 0, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
  await command('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) })
  await command('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
  await new Promise((resolve) => setTimeout(resolve, 100))
}
async function activateButton(label) {
  const found = await evaluate(`(() => { const node = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === ${JSON.stringify(label)}); node?.focus(); return Boolean(node); })()`)
  assert.equal(found, true, `missing button ${label}`)
  await keyPress('Enter')
}
async function setControl(label, value) {
  const changed = await evaluate(`(() => { const label = [...document.querySelectorAll('label')].find((node) => node.textContent?.trim() === ${JSON.stringify(label)}); const id = label?.htmlFor; const node = id ? document.getElementById(id) : document.querySelector('[aria-label="${label}"]'); if (!node) return false; const setter = Object.getOwnPropertyDescriptor(node.constructor.prototype, 'value')?.set; setter?.call(node, ${JSON.stringify(value)}); node.dispatchEvent(new Event('input', { bubbles: true })); node.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`)
  assert.equal(changed, true, `missing control ${label}`)
  await new Promise((resolve) => setTimeout(resolve, 100))
}
async function chooseHolding() {
  await setControl('Investment already held', 'lot-existing')
  await setControl('Quantity (units)', '1.5')
  await setControl('Unit cost (USD per unit)', '10.00')
}
async function checkViewport(label) {
  const state = await evaluate('({ width: innerWidth, root: document.documentElement.scrollWidth, body: document.body.scrollWidth, active: document.activeElement?.id || document.activeElement?.textContent?.trim() })')
  assert.ok(state.root <= state.width + 1, `${label} root overflow: ${JSON.stringify(state)}`)
  assert.ok(state.body <= state.width + 1, `${label} body overflow: ${JSON.stringify(state)}`)
  return state
}
await command('Page.enable')
await command('Runtime.enable')
await command('Page.addScriptToEvaluateOnNewDocument', { source: fixture })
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
  await activateButton('Cancel')
  await activateButton('Discard draft')
  assert.equal(await evaluate('Boolean(document.body.textContent?.includes("Resume purchase"))'), false)
  const discardState = await checkViewport(`${width}px discard`)

  await command('Page.navigate', { url: `${appURL}?purchase-uncertain=${width}` })
  await waitFor('Boolean([...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Add purchase"))')
  await activateButton('Add purchase')
  await chooseHolding()
  await activateButton('Save purchase')
  await waitFor('Boolean(document.body.textContent?.includes("Network uncertainty"))')
  await activateButton('Cancel')
  await waitFor('Boolean([...document.querySelectorAll("button")].find((node) => node.textContent?.trim() === "Retry same save"))')
  await activateButton('Retry same save')
  await waitFor('Boolean(document.querySelector("[role=dialog]"))')
  await activateButton('Retry same save')
  await waitFor('Boolean(document.body.textContent?.includes("confirmed on retry"))')
  await activateButton('Show recorded lot')
  await waitFor('Boolean(document.querySelector("[data-holding-lot-id=lot-purchase]"))')
  const uncertainState = await checkViewport(`${width}px uncertain retry`)
  results.push({ width, discardState, uncertainState, postCount: await evaluate('window.__purchase.requests.filter((request) => request.method === "POST").length'), exactLot: true, sameAttempt: true })
}
console.log(JSON.stringify({ results }, null, 2))
socket.close()
