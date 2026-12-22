import test from 'node:test'
import assert from 'node:assert/strict'
import {compare} from './index.js'
const item={id:'a',label:'x',content:'v1'}
const a={scope:'s',bundle:'b',version:'1',complete:true,items:[item]}
const b={...a,version:'2',items:[]}
test('inaccessible is not removed',()=>assert.deepEqual(compare(a,{...b,complete:false}),{complete:false,changes:[{id:'a',kind:'unknownAfter'}]}))
test('old coverage unknown',()=>assert.equal(compare({...b,complete:false},a).changes[0].kind,'unknownBefore'))
test('identical bytes do not merge IDs',()=>assert.deepEqual(compare(a,{...b,items:[{...item,id:'b'}]}).changes,[{id:'a',kind:'removed'},{id:'b',kind:'added'}]))
test('same ID can change both content and label',()=>assert.deepEqual(compare(a,{...b,items:[{...item,content:'v2',label:'y'}]}).changes.map(c=>c.kind),['replaced','renamed']))
test('order has no meaning',()=>{
 const items=[item,{...item,id:'__proto__'}]
 assert.deepEqual(compare({...a,items},{...b,items:items.slice().reverse()}).changes,[])
})
test('reject duplicates, same revision and wrong scope',()=>{
 for(const patch of [{items:[item,item]},{version:'1'},{scope:'z'},{bundle:'q'}])
   assert.throws(()=>compare(a,{...b,...patch}))
})
