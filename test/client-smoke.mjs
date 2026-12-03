/**
 * 瀏覽器半的煙霧測試：不開瀏覽器，用假的 loader／React／ctx 驗證 lib/client.js。
 *
 * lib/client.js 是手寫的 `window.__ModuleLoader__.load({...})` bundle，沒有 ESM
 * 匯出，所以不能直接 import——這裡把它當字串讀進來，用 `new Function` 配上
 * 假的 `window`／`document` 執行，再從 loader 攔下 factory。
 *
 * 驗的是「形狀對不對」：匯出、字串表、座位註冊、字串表 key 是否四份一致。
 * 畫面本身要看真的瀏覽器，那不在煙霧測試的範圍。
 *
 * 跑法：`node test/client-smoke.mjs`。任何一項不符就以非零結束。
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/* ------------------------------ 測試小工具 ------------------------------ */

let passed = 0
const failures = []

async function check(label, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${label}`)
  } catch (error) {
    failures.push({ label, error })
    console.log(`FAIL  ${label}`)
    console.log(`      ${String(error?.message ?? error).split('\n').join('\n      ')}`)
  }
}

/* ------------------------------ 假環境 ------------------------------ */

/**
 * 最小 React 替身：client.js 只用到 createElement／useEffect／useRef／useState。
 *
 * 這裡做成**可以重繪**的迷你 runtime——不是為了重現 React，是為了真的把主面板
 * 叫出來、按一下「開啟資料夾」，然後看它有沒有把念頭的專屬資料夾交給檔案管理器。
 */
function createReactRuntime() {
  let hooks = []
  let cursor = 0
  let pending = []
  let dirty = false
  let component = null
  let tree = null

  function renderOnce() {
    cursor = 0
    return component()
  }

  const react = {
    createElement: (type, props, ...children) => ({
      type,
      props: props === undefined || props === null ? {} : props,
      children,
    }),
    useEffect: (fn, deps) => {
      const index = cursor
      cursor += 1
      const previous = hooks[index]
      const changed =
        previous === undefined ||
        deps === undefined ||
        previous.deps === undefined ||
        deps.length !== previous.deps.length ||
        deps.some((value, at) => !Object.is(value, previous.deps[at]))
      if (changed === false) return
      hooks[index] = { deps }
      pending.push(fn)
    },
    useRef: (initial) => {
      const index = cursor
      cursor += 1
      if (hooks[index] === undefined) hooks[index] = { current: initial }
      return hooks[index]
    },
    useState: (initial) => {
      const index = cursor
      cursor += 1
      if (hooks[index] === undefined) {
        hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
      }
      const slot = hooks[index]
      return [
        slot.value,
        (next) => {
          const value = typeof next === 'function' ? next(slot.value) : next
          if (Object.is(value, slot.value) === false) {
            slot.value = value
            dirty = true
          }
        },
      ]
    },
  }

  async function flush() {
    for (let round = 0; round < 40; round += 1) {
      const runs = pending
      pending = []
      for (const run of runs) run()
      // rpc 的 promise 鏈要跑完才會 setState，所以讓 microtask 與一輪 macrotask 排空。
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (dirty === false && pending.length === 0) return tree
      if (dirty === true) {
        dirty = false
        tree = renderOnce()
      }
    }
    throw new Error('重繪次數過多，可能在無限循環')
  }

  return {
    react,
    async mount(Component) {
      hooks = []
      cursor = 0
      pending = []
      dirty = false
      component = Component
      tree = renderOnce()
      return flush()
    },
    flush,
    tree: () => tree,
  }
}

/** 走一棵 createElement 樹，攤平成元素清單（children 可能是陣列）。 */
function flatten(tree) {
  const nodes = []
  const stack = [tree]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || node === undefined || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      for (const child of node) stack.push(child)
      continue
    }
    nodes.push(node)
    for (const child of node.children) stack.push(child)
  }
  return nodes
}

const runtime = createReactRuntime()
const react = runtime.react

/** 最小的 document：styles 那段會 appendChild 一個 style。 */
const styles = []
const documentStub = {
  createElement: () => ({
    setAttribute() {},
    remove() {},
    textContent: '',
  }),
  head: {
    appendChild(element) {
      styles.push(element)
    },
  },
}

/** 攔下 loader 的 factory。 */
let factory = null
const windowStub = {
  __ModuleLoader__: {
    load(spec) {
      factory = spec.factory
    },
  },
}

/* ------------------------------ 載入 bundle ------------------------------ */

const here = dirname(fileURLToPath(import.meta.url))
const source = await readFile(join(here, '..', 'lib', 'client.js'), 'utf8')

// 把整份 bundle 當函式本體執行；window／document 由參數提供。
// eslint-disable-next-line no-new-func
new Function('window', 'document', source)(windowStub, documentStub)

console.log('\n瀏覽器半煙霧測試\n')

await check('bundle 呼叫了 __ModuleLoader__.load', () => {
  assert.equal(typeof factory, 'function')
})

const moduleExports = factory((id) => {
  if (id === 'react') return react
  throw new Error(`意料之外的 require：${id}`)
})

/* 1. 匯出形狀 ---------------------------------------------------------- */

await check('匯出 name／inject／apply／__build／__dicts', () => {
  assert.equal(moduleExports.name, 'dsh-whim')
  assert.deepEqual(moduleExports.inject, ['slots'])
  assert.equal(typeof moduleExports.apply, 'function')
  assert.equal(typeof moduleExports.__build, 'string')
  assert.equal(typeof moduleExports.__dicts, 'object')
})

/* 2. 字串表 ------------------------------------------------------------ */

await check('字串表有四份：en／zh／zh-CN／zh-TW', () => {
  const keys = Object.keys(moduleExports.__dicts).sort()
  assert.deepEqual(keys, ['en', 'zh', 'zh-CN', 'zh-TW'])
})

await check('四份字串表的 key 完全一致', () => {
  const dicts = moduleExports.__dicts
  const reference = Object.keys(dicts.en).sort()
  assert.ok(reference.length > 0, 'en 是空的')
  for (const localeId of ['zh', 'zh-CN', 'zh-TW']) {
    const keys = Object.keys(dicts[localeId]).sort()
    assert.deepEqual(keys, reference, `${localeId} 的 key 與 en 不一致`)
  }
})

await check('字串表沒有空值', () => {
  const dicts = moduleExports.__dicts
  for (const [localeId, dict] of Object.entries(dicts)) {
    for (const [key, value] of Object.entries(dict)) {
      assert.equal(typeof value, 'string', `${localeId}.${key} 不是字串`)
      assert.ok(value.trim() !== '', `${localeId}.${key} 是空的`)
    }
  }
})

await check('__whimFolderOf 拼出念頭的專屬資料夾', () => {
  const folderOf = moduleExports.__whimFolderOf
  assert.equal(typeof folderOf, 'function', '__whimFolderOf 不是函式')

  assert.equal(folderOf('C:\\root', 'w-20261203-frad'), 'C:\\root\\w-20261203-frad')
  // root 結尾的重複分隔符要先剝掉；Windows 磁碟機代號的 `/` 一律正規化成 `\`。
  assert.equal(folderOf('C:/root/', 'w-1'), 'C:\\root\\w-1')
  assert.equal(folderOf('//server/share/', 'w-1'), '\\\\server\\share\\w-1')
  assert.equal(folderOf('/home/me/whims/', 'w-1'), '/home/me/whims/w-1')
  assert.equal(folderOf('/', 'w-1'), '/w-1')
  assert.equal(folderOf('', 'w-1'), '')
})

/* 3. apply() 掛座位 ----------------------------------------------------- */

const registered = []
const injected = []
const effects = []
const localeRegistrations = []
let boundNs = null

const localeStub = {
  register(ns, localeId, dict) {
    localeRegistrations.push({ ns, localeId, keys: Object.keys(dict).length })
    return () => {}
  },
  bind(ns) {
    boundNs = ns
    return (key) => key
  },
}

const slotsStub = {
  inject(name, factoryFn, label) {
    injected.push({ name, label })
    return factoryFn()
  },
  register(spec, component) {
    registered.push({ spec, component })
    return () => {}
  },
  onEntryError() {
    return () => {}
  },
}

const ctx = {
  effect(fn, label) {
    const dispose = fn()
    effects.push({ label, dispose })
    return typeof dispose === 'function' ? dispose : () => {}
  },
  get(service) {
    if (service === 'locale') return localeStub
    if (service === 'slots') return slotsStub
    return undefined
  },
}

moduleExports.apply(ctx)

await check('apply() 註冊了四個語言字典', () => {
  assert.equal(localeRegistrations.length, 4)
  const ids = localeRegistrations.map((item) => item.localeId).sort()
  assert.deepEqual(ids, ['en', 'zh', 'zh-CN', 'zh-TW'])
  for (const item of localeRegistrations) {
    assert.equal(item.ns, 'dsh-whim')
    assert.ok(item.keys > 0)
  }
})

await check('apply() 綁定了 dsh-whim 命名空間', () => {
  assert.equal(boundNs, 'dsh-whim')
})

await check('apply() 注入並註冊了側欄入口與主面板', () => {
  const names = injected.map((item) => item.name).sort()
  assert.deepEqual(names, ['main', 'sidebar.panellist'])

  const specs = registered.map((item) => item.spec)
  const sidebar = specs.find((spec) => spec.name === 'sidebar.panellist')
  const main = specs.find((spec) => spec.name === 'main')
  assert.ok(sidebar, '沒有註冊 sidebar.panellist')
  assert.ok(main, '沒有註冊 main')

  assert.equal(sidebar.id, 'whim')
  assert.equal(sidebar.order, 30)
  assert.equal(typeof sidebar.label, 'function')
  assert.equal(main.key, 'whim')

  // 兩個座位都要有元件，不然畫面是空的。
  for (const item of registered) {
    assert.equal(typeof item.component, 'function', `${item.spec.name} 的元件不是函式`)
  }
})

await check('apply() 掛上了樣式 effect', () => {
  assert.ok(styles.length >= 1, '沒有把 style 加進 document.head')
  assert.ok(effects.some((item) => item.label === 'dsh-whim: styles'))
})

/* 4. 「開啟資料夾」的完整流程 -------------------------------------------- */

await check('「開啟資料夾」：用系統檔案管理器打開這一筆的專屬資料夾，唔切走面板', async () => {
  const main = registered.find((item) => item.spec.name === 'main')
  assert.ok(main, '沒有 main 座位')

  const meta = {
    id: 'w-20261203-frad',
    question: '測試問題',
    title: '測試念頭',
    status: 'answered',
    sessionId: 'session-abc',
    rounds: 1,
    createdAt: '2026-12-03T07:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
  }
  const listValue = {
    configured: true,
    workspaceId: 'ws-1',
    root: 'C:/root',
    source: 'config',
    defaultRoot: 'C:/root',
    defaultHasIndex: false,
    items: [meta],
  }
  const readValue = { meta, findings: '答案', log: '' }

  const previousFetch = globalThis.fetch
  const originalGet = ctx.get
  const openedPaths = []
  let desktop = true
  const remoteSession = {
    async canOpenWorkspacePath() {
      return { ok: true, value: desktop }
    },
    async openWorkspacePath(request) {
      openedPaths.push(String(request?.path ?? ''))
      return { ok: true, value: { opened: true } }
    },
  }

  ctx.get = function (service) {
    if (service === 'locale') return localeStub
    if (service === 'slots') return slotsStub
    if (service === 'remote.session') return remoteSession
    return undefined
  }
  globalThis.fetch = async function (input) {
    const op = new URL(String(input), 'http://127.0.0.1:54912').searchParams.get('op')
    const value = op === 'whim.list' ? listValue : readValue
    return { json: async () => ({ ok: true, value }) }
  }

  function findFolderButton(tree) {
    return flatten(tree).find((node) => node.type === 'button' && node.props.title === 'action.folderHint')
  }

  try {
    let tree = await runtime.mount(main.component)

    const row = flatten(tree).find(
      (node) => node.type === 'button' && String(node.props.className ?? '').includes('dsh-whim-row'),
    )
    assert.ok(row, '清單裡沒有那一筆')
    row.props.onClick()
    tree = await runtime.flush()

    const folderButton = findFolderButton(tree)
    assert.ok(folderButton, '找不到「開啟資料夾」按鈕')
    assert.ok(
      flatten(tree).some((node) => node.type === 'button' && node.props.title === 'action.openHint'),
      '「開啟對話」被弄掉了',
    )

    folderButton.props.onClick()
    tree = await runtime.flush()

    // 這是重點：開資料夾**不需要**先切 session，面板要留住。
    assert.deepEqual(openedPaths, ['C:\\root\\w-20261203-frad'], '交給檔案管理器的路徑不對')
    assert.equal(
      flatten(tree).some((node) => String(node.props?.className ?? '').includes('dsh-whim-alert')),
      false,
      '不應該顯示錯誤',
    )

    // 沒有本機桌面：清楚的錯誤，不假裝成功。
    desktop = false
    findFolderButton(tree).props.onClick()
    tree = await runtime.flush()
    assert.equal(openedPaths.length, 1, '沒有桌面時不應該硬開')
    assert.ok(
      flatten(tree).some((node) => String(node.props?.className ?? '').includes('dsh-whim-alert')),
      '沒有桌面時應該顯示錯誤',
    )
  } finally {
    globalThis.fetch = previousFetch
    ctx.get = originalGet
  }
})

await check('資料夾已被刪掉的殘骸（missing）不顯示「開啟資料夾」', async () => {
  const main = registered.find((item) => item.spec.name === 'main')
  assert.ok(main, '沒有 main 座位')

  const meta = {
    id: 'w-20261203-zzzz',
    question: '已刪除',
    title: '已刪除',
    status: 'missing',
    sessionId: '',
    rounds: 0,
    createdAt: '2026-12-03T07:00:00.000Z',
    updatedAt: '2026-12-03T08:00:00.000Z',
  }
  const listValue = {
    configured: true,
    workspaceId: 'ws-1',
    root: 'C:/root',
    source: 'config',
    defaultRoot: 'C:/root',
    defaultHasIndex: false,
    items: [meta],
  }

  const previousFetch = globalThis.fetch
  const originalGet = ctx.get
  const openedPaths = []

  ctx.get = function (service) {
    if (service === 'locale') return localeStub
    if (service === 'slots') return slotsStub
    if (service === 'remote.session') {
      return {
        async canOpenWorkspacePath() { return { ok: true, value: true } },
        async openWorkspacePath(request) { openedPaths.push(request.path); return { ok: true, value: {} } },
      }
    }
    return undefined
  }
  globalThis.fetch = async function (input) {
    const op = new URL(String(input), 'http://127.0.0.1:54912').searchParams.get('op')
    const value = op === 'whim.list' ? listValue : { meta, findings: '', log: '' }
    return { json: async () => ({ ok: true, value }) }
  }

  try {
    let tree = await runtime.mount(main.component)
    const row = flatten(tree).find(
      (node) => node.type === 'button' && String(node.props.className ?? '').includes('dsh-whim-row'),
    )
    assert.ok(row, '清單裡沒有那一筆')
    row.props.onClick()
    tree = await runtime.flush()

    assert.equal(
      flatten(tree).some((node) => node.type === 'button' && node.props.title === 'action.folderHint'),
      false,
      'missing 的殘骸不應該有「開啟資料夾」',
    )
    assert.deepEqual(openedPaths, [])
  } finally {
    globalThis.fetch = previousFetch
    ctx.get = originalGet
  }
})

/* ------------------------------- 收尾 ------------------------------- */

console.log(`\n${passed} 項通過，${failures.length} 項失敗\n`)
if (failures.length > 0) {
  for (const { label, error } of failures) {
    console.error(`✗ ${label}`)
    console.error(error)
  }
  process.exitCode = 1
}
