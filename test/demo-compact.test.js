import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { compact } from '../scripts/build-demo.mjs'

test('demo compaction joins neighboring declarations and keeps what the code does', () => {
  const run = (code) => {
    const scope = vm.createContext({ n: 0 })
    return vm.runInContext(code, scope)
  }
  for (const [code, joined] of [
    ['const a = 1\nconst b = 2\n;[a, b].join()', true],
    ['const a = 1\n++n\nconst b = n\n;[a, b].join()', false],
    ['const a = 1\nlet b = 2\nb += a\nb', false],
    ['const f = (x) => x\n\n// note\nfunction g() { return 3 }\nconst h = g()\n;[f(1), h].join()', false],
    ['const a = 5\n  - 1\nconst b = a\n  ? 2\n  : 3\nconst c = [\n  a,\n  b,\n]\nc.join()', true],
    ['const z = `${(() => {\n const q = 1\n const r = 2\n return q + r\n})()}`\nz', true],
    ['let i = 0\nfor (const x of [1, 2]) i += x\nconst k = i\nif (k) i = 9\nconst m = i\n;[i, k, m].join()', false],
    ['switch (1) {\n  case 1:\n    const t = 2\n    n = t\n}\nconst v = n\nv', false],
    ["const s = 1\n'x'.trim()\nconst t = 2\ns + t", false],
  ]) {
    const out = compact(code)
    assert.equal(run(out), run(code), out)
    assert.equal((out.match(/\b(?:const|let) /g) ?? []).length < (code.match(/\b(?:const|let) /g) ?? []).length, joined, out)
  }
})

test('demo compaction never carries a declaration over a block comment', () => {
  for (const [code, value] of [
    ["'use strict'\nlet n=0\nconst a = 1\n/* c */ n = 5\nconst b = 2\n;[a,b,n].join()", '1,2,5'],
    ["'use strict'\nlet n=0\nconst a = 1\n/* c\n d */ n = 5\nconst b = 2\n;[a,b,n].join()", '1,2,5'],
    ["'use strict'\nlet n=0\nconst a = 1 /* c\n d */ n = 5\nconst b = 2\n;[a,b,n].join()", '1,2,5'],
    ["'use strict'\nlet n=0\nconst a = 1 /* license\n d */ n = 5\nconst b = 2\n;[a,b,n].join()", '1,2,5'],
    // The inner `b` must not become an assignment to the outer one.
    ["'use strict'\nlet n=0\nlet b = 0\nlet inner\n{\nconst a = 1\n/* c */ n = 5\nconst b = 2\ninner = b\n}\n;[b,inner].join()", '0,2'],
  ]) {
    const out = compact(code)
    assert.equal(vm.runInNewContext(code), value, code)
    assert.equal(vm.runInNewContext(out), value, out)
    assert.doesNotMatch(out, /n\s*=\s*5,/)
  }
})
