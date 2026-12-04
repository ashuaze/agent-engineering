import { readFileSync } from 'node:fs';
import { MemoryLifecycle } from '../dist/lifecycle.js';
import { FakeVectorIndex, project, retrieve } from '../dist/fake-index.js';
const cases=JSON.parse(readFileSync(new URL('./memory-cases.json',import.meta.url),'utf8'));
const p={tenantId:'a',userId:'u'},key='preferences.language';
const scores={none:0,appendLast:0,managed:0};
for(const c of cases){
  const s=new MemoryLifecycle(),i=new FakeVectorIndex();let naive=null;
  for(const [n,e] of c.events.entries()){
    const old=s.read(p,key);
    if('forgetAt' in e){s.forget(p,key,old?.revision??0,e.forgetAt);/* naive append-only has no deletion */}
    else{naive=e.value;s.write(p,{...e,eventId:`event-${n}`,key,generation:e.generation??1},old?.revision??0)}
    for(const event of s.outbox())project(s,i,event);
  }
  const actual=retrieve(s,i,p,'')[0]?.value??null;
  const predictions={none:null,appendLast:naive,managed:actual};
  for(const [k,v] of Object.entries(predictions)) if(v===c.expected)scores[k]++;
  console.log(c.id,JSON.stringify({expected:c.expected,...predictions}));
}
console.log('exact match (synthetic fixture, not LLM benchmark):',scores,'/',cases.length);
if(scores.managed!==cases.length)process.exitCode=1;
