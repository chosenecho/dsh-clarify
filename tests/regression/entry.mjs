// Load the actual npm archive. Only DSH's registration services are substituted.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {registerHooks} from 'node:module'

const pkg = JSON.parse(readFileSync('package.json'))
const installed = name => import(pathToFileURL(resolve(pkg.exports[name])).href)
const slots = [], locales = [], modules = [], routes = [], tasks = []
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
const taskLocale = JSON.parse(readFileSync('task.json', 'utf8'))
ctx.bindTestSlot = (context, task) => {
  assert.equal(context, ctx)
  assert.deepEqual(task, {...taskLocale, id: 'together-clarify-rewrite', defaultModel: 'primary', defaultEffort: 'lowest'})
  tasks.push(task)
  return {resolve: async () => {throw new Error('selection is outside the package-load smoke test')}}
}
registerHooks({resolve(specifier, context, next) {
  if (specifier !== '@deepseek-ai/dsh-auxiliary-model') return next(specifier, context)
  const source = 'export class AuxiliaryModel { static bindSlot(ctx, task) { return ctx.bindTestSlot(ctx, task) } }'
  return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source)}
}})
const host = await installed('.')
assert.equal(host.name, pkg.name)
assert.deepEqual(host.inject, ['llm', 'webServer'])
await host.apply(ctx)
assert.equal(tasks.length, 1)
assert.deepEqual(routes.map(r => [r.kind, r.path]), [['prefix', '/' + pkg.name + '/api/clarify']])
assert.equal(typeof routes[0].handler, 'function')
await host.apply(ctx)
assert.equal(tasks.length, 2, 'the packaged host can be applied again without singleton state')
