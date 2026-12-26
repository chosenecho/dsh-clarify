// Load the actual npm archive. Only DSH's registration services are substituted.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const pkg = JSON.parse(readFileSync('package.json'))
const installed = name => import(pathToFileURL(resolve(pkg.exports[name])).href)
const slots = [], locales = [], modules = [], routes = []
globalThis.location = new URL('http://127.0.0.1/')
globalThis.window = {
  __ModuleLoader__: {load: spec => modules.push(spec)},
  addEventListener() {}, removeEventListener() {},
}
globalThis.document = {
  querySelectorAll: () => [], createElement: () => ({dataset: {}, remove() {}}),
  head: {append() {}, appendChild() {}},
}
const ctx = {
  effect: f => f(), on() {}, inject: (_, f) => f(ctx),
  slots: {
    inject: (_, f) => f(),
    register(spec, render) {
      assert.equal(typeof render, 'function')
      slots.push(spec)
    },
  },
  locale: {register: (id, dict) => locales.push({id, dict}), bind: () => key => key},
  webServer: {register: route => routes.push(route)},
}
await installed('./client')
assert.deepEqual(modules.map(m => m.id), [pkg.name])
const client = modules[0].factory(name => {
  assert.ok(['react', 'react-dom'].includes(name), name)
  return {}
})
await client.apply(ctx)
assert.deepEqual(locales.map(x => x.id), [pkg.name])
assert.deepEqual(Object.keys(locales[0].dict).sort(), 'de en es fr ja pt ru zh'.split(' '))
assert.deepEqual(slots.map(s => [s.name, s.locale]), [['conversation.input.right', pkg.name]])
assert.deepEqual(slots[0].inject('session-a'), { sessionId: 'session-a' })
const host = await installed('.')
assert.equal(host.name, pkg.name)
assert.deepEqual(host.inject, ['llm', 'webServer'])
await host.apply(ctx)
assert.deepEqual(routes.map(r => [r.kind, r.path]), [['prefix', '/' + pkg.name + '/api/clarify']])
assert.equal(typeof routes[0].handler, 'function')
