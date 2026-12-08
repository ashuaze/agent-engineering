import {test} from 'node:test'; import assert from 'node:assert/strict';
import {Ingestion,FakeIndex,chunkBlocks} from '../dist/ingestion.js';
const k={tenant:'a',source:'wiki',externalId:'vpn'}, p={tenant:'a',groups:['it']};
const blocks=text=>[{section:'VPN',page:1,text}];
function fixture(){const s=new Ingestion(),i=new FakeIndex();const j=s.begin(k,1,'h1','p1');s.setAcl(k,0,1,['it']);return {s,i,j};}
function publish(s,i,j,text='VPN old'){s.publish(j,i.put(s.stage(j,blocks(text))));}
test('default deny',()=>{const s=new Ingestion(),i=new FakeIndex(),j=s.begin(k,1,'h','p');publish(s,i,j);assert.deepEqual(s.retrieve(p,i.search('VPN')),[])});
test('duplicate source event',()=>{const {s,j}=fixture();assert.deepEqual(s.begin(k,1,'h1','p1'),j);assert.deepEqual(s.begin(k,2,'h1','p1'),j)});
test('same sequence different payload',()=>{const {s}=fixture();assert.throws(()=>s.begin(k,1,'different','p1'),/SOURCE_SEQUENCE_CONFLICT/)});
test('older event ignored',()=>{const {s}=fixture();s.begin(k,3,'h3','p1');assert.equal(s.begin(k,2,'h2','p1'),undefined)});
test('chunk unicode and provenance',()=>{const c=chunkBlocks('doc',1,[{section:'A',page:4,text:'😀中文测试😀中文测试'}],8);assert.equal(c.length,2);assert.equal(c[0].page,4);assert.equal(c.map(x=>x.text).join(''),'😀中文测试😀中文测试');assert.ok(c.every(x=>Array.from(x.text).length<=8))});
test('empty extraction rejected',()=>{const {s,j}=fixture();assert.throws(()=>s.stage(j,blocks('  ')),/EMPTY_PARSE/)});
test('incomplete index cannot publish',()=>{const {s,j}=fixture();s.stage(j,blocks('VPN old'));assert.throws(()=>s.publish(j,[]),/INCOMPLETE_INDEX/)});
test('staged generation invisible until publish; old result hidden after switch',()=>{const {s,i,j}=fixture();publish(s,i,j);const j2=s.begin(k,2,'h2','p1'),c=s.stage(j2,blocks('VPN new'));i.put(c);assert.deepEqual(s.retrieve(p,i.search('VPN')).map(x=>x.text),['VPN old']);s.publish(j2,c.map(x=>x.id));assert.deepEqual(s.retrieve(p,i.search('VPN')).map(x=>x.text),['VPN new'])});
test('old worker cannot publish after supersession',()=>{const {s,i,j}=fixture();const c=s.stage(j,blocks('VPN old'));s.begin(k,2,'h2','p1');assert.throws(()=>s.publish(j,i.put(c)),/STALE_JOB/)});
test('ACL revoked immediately and old ACL ignored',()=>{const {s,i,j}=fixture();publish(s,i,j);s.setAcl(k,0,2,[]);assert.equal(s.setAcl(k,0,1,['it']),false);assert.deepEqual(s.retrieve(p,i.search('VPN')),[])});
test('cross tenant and group denied',()=>{const {s,i,j}=fixture();publish(s,i,j);assert.deepEqual(s.retrieve({tenant:'b',groups:['it']},i.search('VPN')),[]);assert.deepEqual(s.retrieve({tenant:'a',groups:['hr']},i.search('VPN')),[])});
test('delete prevents late staging and retrieval; recreation defaults deny',()=>{const {s,i,j}=fixture();publish(s,i,j);s.remove(k,2);assert.throws(()=>s.stage(j,blocks('VPN old')),/STALE_JOB/);assert.deepEqual(s.retrieve(p,i.search('VPN')),[]);assert.equal(s.begin(k,1,'h1','p1'),undefined);const j3=s.begin(k,3,'h3','p1');publish(s,i,j3,'VPN new');assert.deepEqual(s.retrieve(p,i.search('VPN')),[])});
test('delete before create retains watermark',()=>{const s=new Ingestion();s.remove(k,9);assert.equal(s.begin(k,8,'h8','p'),undefined)});
test('ready version immutable and repeated publish safe',()=>{const {s,i,j}=fixture();publish(s,i,j);assert.throws(()=>s.stage(j,blocks('changed')),/IMMUTABLE_REVISION/);s.publish(j,[]);assert.equal(s.retrieve(p,i.search('VPN')).length,1)});
test('forged candidate and duplicate filtered',()=>{const {s,i,j}=fixture();publish(s,i,j);const [c]=i.search('VPN');assert.equal(s.retrieve(p,[c,c,{...c,id:'fake'}]).length,1)});
test('late ACL from deleted incarnation cannot grant access to recreated document',()=>{const {s,i,j}=fixture();publish(s,i,j);s.remove(k,2);const j3=s.begin(k,3,'h3','p1');publish(s,i,j3,'VPN new');assert.equal(s.setAcl(k,0,99,['it']),false);assert.deepEqual(s.retrieve(p,i.search('VPN')),[]);assert.equal(s.setAcl(k,2,1,['it']),true);assert.deepEqual(s.retrieve(p,i.search('VPN')).map(x=>x.text),['VPN new'])});
