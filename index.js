const code=x=>typeof x==='string' && x.trim().length>0
function index(snapshot) {
  const {scope,bundle,version,complete,items}=snapshot
  if(![scope,bundle,version].every(code)||typeof complete!=='boolean'||!Array.isArray(items))
    throw Error('invalid manifest')
  const map=new Map()
  for(const {id,label,content} of items){
    if(![id,label,content].every(code)||map.has(id)) throw Error('invalid item')
    map.set(id,{label,content})
  }
  return map
}
export function compare(before,after){
  if(before.scope!==after.scope||before.bundle!==after.bundle||before.version===after.version)
    throw Error('incompatible manifests')
  const a=index(before), b=index(after)
  const changes=[]
  for(const id of [...new Set([...a.keys(),...b.keys()])].sort()){
    const left=a.get(id),right=b.get(id)
    if(!left||!right){
      const kind=!left?(before.complete?'added':'unknownBefore'):(after.complete?'removed':'unknownAfter')
      changes.push({id,kind})
      continue
    }
    if(left.content!==right.content) changes.push({id,kind:'replaced'})
    if(left.label!==right.label) changes.push({id,kind:'renamed'})
  }
  return {complete:before.complete&&after.complete,changes}
}
