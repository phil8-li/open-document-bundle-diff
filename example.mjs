import {compare} from './index.js'
const before={scope:'demo',bundle:'release',version:'1',complete:true,
  items:[{id:'manual',label:'Manual.pdf',content:'revision-a'}]}
console.log(compare(before,{...before,version:'2',complete:false,items:[]}))
