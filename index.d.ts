export type Item={id:string;label:string;content:string}
export type Manifest={scope:string;bundle:string;version:string;complete:boolean;items:readonly Item[]}
export type Change={id:string;kind:'added'|'removed'|'renamed'|'replaced'|'unknownBefore'|'unknownAfter'}
export function compare(before:Manifest,after:Manifest):{complete:boolean;changes:Change[]}
