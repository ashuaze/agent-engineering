import {retrieve} from '../dist/retrieval.js';
import {fixture,user,cases} from './fixtures.mjs';
const {index,load}=fixture();
const q=cases[3][1];
console.log('Query:', q);
for(const [mode,rank] of [['lexical',false],['dense',false],['hybrid',false],['hybrid',undefined]]){
  const result=await retrieve(q,user,index,load,{mode,rank,top:2});
  console.log(mode+(rank===false?'':'+rule'),result.counts,result.items.map(d=>d.id));
}
const fallback=await retrieve(q,user,index,load,{
  sources:{dense:async()=>{throw Error('SIMULATED_UNAVAILABLE')}},top:2
});
console.log('Fallback:',fallback.degraded,fallback.items.map(d=>d.id));
