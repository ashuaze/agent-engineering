import test from 'node:test';
import assert from 'node:assert/strict';
import {bm25, tokens, dense, rrf, retrieve, rerank} from '../dist/retrieval.js';
import {fixture, user, cases} from '../src/fixtures.mjs';

const q = cases[3][1];
const ids = r => r.items.map(x=>x.id);
const run = (options={}, f=fixture(), question=q)=>retrieve(question,user,f.index,f.load,options);
const fixed = (...keys)=>async()=>keys.map((id,i)=>({id,score:100-i}));
const fail=async()=>{throw Error('OFFLINE')};

test('NFKC and error code token',()=>{
  assert.deepEqual(tokens('ＥＲＲ-４０３ 改签，v2.1'),['err-403','改签','v2.1']);
});
test('single-term BM25 has calculable IDF and no score for unknown terms',()=>{
  const d=[{id:'one',text:'aa'},{id:'two',text:'bb'}];
  assert.ok(Math.abs(bm25('aa aa',d)[0].score-Math.log(2))<1e-12);
  assert.deepEqual(bm25('xx',d),[]);
  assert.deepEqual(bm25('a',[]),[]);
});
test('zero vector has no candidates, lexical can still match',async()=>{
  const f=fixture();
  assert.deepEqual(await dense('ERR-403',f.index),[]);
  assert.deepEqual(ids(await run({},f,'ERR-403')),['f']);
});
test('concept vocabulary bridges synonyms',async()=>{
  assert.deepEqual(ids(await run({mode:'lexical'},fixture(),'口令 忘记')),[]);
  assert.deepEqual(ids(await run({mode:'dense'},fixture(),'口令 忘记')),['e']);
});
test('RRF assigns ranks after deduplication and breaks ties by id',()=>{
  assert.deepEqual(rrf([['b','b','a'],['a','b']],1),[
    {id:'a',score:1/2+1/3},{id:'b',score:1/2+1/3}
  ]);
  assert.throws(()=>rrf([],0),/BAD_RRF/);
});
test('scoping precedes both recall calls',async()=>{
  const seen=[];
  const check=async(_,docs)=>{seen.push(docs.some(d=>d.tenant!=='cn'||!d.groups.includes('staff')));return []};
  const result=await run({sources:{lexical:check,dense:check}});
  assert.deepEqual(seen,[false,false]);assert.equal(result.status,'empty');
});
test('untrusted hit ids, duplicates, stale ACL, deletion and old version cannot reach rank',async()=>{
  let input=[];
  const attack=fixed('foreign','unknown','old','secret','removed','a','a','b');
  const r=await run({depth:20,sources:{lexical:attack,dense:attack},
    rank:async(s,docs,signal)=>{input=docs;return rerank(s,docs,signal)}});
  assert.deepEqual(input.map(x=>x.id),['a','b']);
  assert.deepEqual(Object.keys(input[0]).sort(),['id','text']);
  assert.deepEqual(ids(r),['b','a']);
});
test('matching id but wrong document or version is denied',async()=>{
  for(const change of [{version:3},{document:'different'},{tenant:'different'}]){
    const f=fixture();Object.assign(f.current.get('a'),change);
    assert.equal((await run({mode:'lexical',sources:{lexical:fixed('a')}},f)).status,'empty');
  }
});
test('index text never substitutes for source text',async()=>{
  const f=fixture();f.index.find(d=>d.id==='a').text='POISON';
  const r=await run({mode:'lexical',sources:{lexical:fixed('a')}},f);
  assert.equal(r.items[0].text,f.current.get('a').text);
  assert.equal(r.items[0].page,3);
});
test('authority failure propagates even if one branch succeeds',async()=>{
  const f=fixture();f.load=()=>{throw Error('AUTHORITY_DOWN')};
  await assert.rejects(run({sources:{lexical:fail}},f),/AUTHORITY_DOWN/);
});
test('access revoked during ranking triggers final read and refill',async()=>{
  const f=fixture();
  const r=await run({top:1,mode:'lexical',sources:{lexical:fixed('b','a')},rank:async()=>{
    f.current.get('b').groups=['board'];return fixed('b','a')();
  }},f);
  assert.deepEqual(ids(r),['a']);
});
test('real deadline aborts one hanging adapter without losing the other',async()=>{
  let aborted=false;
  const hang=(_,__,signal)=>new Promise(()=>signal.addEventListener('abort',()=>{aborted=true}));
  const r=await run({sources:{dense:hang},timeoutMs:20});
  assert.equal(r.status,'ok');assert.equal(aborted,true);assert.deepEqual(r.degraded,['dense']);
});
test('no successful service differs from successful empty result',async()=>{
  assert.equal((await run({sources:{dense:fail,lexical:fail}})).status,'unavailable');
  assert.equal((await run({},fixture(),'zzz')).status,'empty');
});
test('NaN from a channel does not corrupt the other ranking',async()=>{
  const r=await run({sources:{dense:async()=>[{id:'a',score:NaN}]}});
  assert.deepEqual(r.degraded,['dense']);
});
test('injected, duplicate, partial or nonfinite rank response falls back to RRF',async()=>{
  for(const rank of [fixed('foreign','a'),fixed('a','a'),fixed('b'),async()=>[{id:'a',score:1},{id:'b',score:Infinity}],fail]){
    const r=await run({mode:'lexical',sources:{lexical:fixed('a','b')},rank});
    assert.deepEqual(ids(r),['a','b']);assert.deepEqual(r.degraded,['rank']);
  }
});
test('one document can supply distinct evidence on two pages',async()=>{
  const r=await run({mode:'dense',top:2,rank:false});
  assert.deepEqual(r.items.map(x=>x.page),[4,3]);
  assert.equal(r.items[0].document,r.items[1].document);
});
test('failure case is intentional: top hit is right but the answer lacks approval evidence',async()=>{
  assert.deepEqual(ids(await run({top:2})),['b','g']);
  assert.deepEqual(ids(await run({top:3})),['b','g','a']);
});
test('a small window removes the code hit before the ranker sees it',async()=>{
  const query=cases[7][1];
  assert.deepEqual(ids(await run({top:2,window:2},fixture(),query)),['g','a']);
  assert.equal(ids(await run({top:2},fixture(),query))[0],'f');
});
test('malformed limits and duplicate ids fail closed',async()=>{
  for (const opt of [{top:7},{c:NaN},{top:0},{depth:1.5},{timeoutMs:0}])
    await assert.rejects(run(opt),/BAD_LIMIT/);
  const f=fixture();f.index.push(f.index[0]);await assert.rejects(run({},f),/AMBIGUOUS/);
});
test('same query is reproducible even with reversed input order',async()=>{
  const f=fixture(), first=await run({},f);
  f.index.reverse();
  assert.deepEqual(await run({},f),first);
});
