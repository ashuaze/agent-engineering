import assert from 'node:assert/strict';
import {retrieve} from '../dist/retrieval.js';
import {user,fixture,cases} from '../src/fixtures.mjs';
const {index,load}=fixture();
const rows=[];
for(const [mode,rank] of [['lexical',false],['dense',false],['hybrid',false],['hybrid',undefined]]){
  const run=mode+(rank===false?'':'+rule');
  let recall=0,rr=0,covered=0,exposure=0;
  const ids=[];
  for(const [,q,truth] of cases) {
    const r=await retrieve(q,user,index,load,{mode,rank,top:2});
    assert.deepEqual(r.degraded,[]);
    const got=r.items.map(d=>d.id);
    const found=truth.filter(id=>got.includes(id)).length;
    const i=got.findIndex(id=>truth.includes(id));
    recall+=found/truth.length;
    rr+=i<0?0:1/(1+i);
    covered+=Number(found===truth.length);
    exposure+=got.filter(id=>['old','secret','foreign','removed'].includes(id)).length;
    ids.push(got.join(',')||'-');
  }
  assert.equal(exposure,0);
  const mean=n=>+(n/cases.length).toFixed(4);
  rows.push({run,recall2:mean(recall),mrr2:mean(rr),all2:mean(covered),exposure,ids});
}
console.log(JSON.stringify(rows,null,2));
