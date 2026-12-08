export interface Principal { tenant: string; groups: readonly string[] }
export interface DocKey { tenant: string; source: string; externalId: string }
export interface Block { section: string; page: number; text: string }
export interface Chunk { id: string; document: string; version: number; ordinal: number; section: string; page: number; text: string }
export interface Candidate { id: string; document: string; version: number }
export interface Job { document: string; version: number; digest: string; pipeline: string }
interface Revision { digest: string; pipeline: string; state: 'STAGING' | 'READY' | 'PUBLISHED' | 'SUPERSEDED'; chunks: Chunk[] }
interface Document { tenant: string; sourceSeq: number; desired: number; active?: number; deleted: boolean; groups: string[]; aclSeq: number; incarnation: number; revisions: Map<number, Revision> }
const keyOf = (k: DocKey) => JSON.stringify([k.tenant,k.source,k.externalId]);
const idOf = (doc: string, version: number, ordinal: number) => JSON.stringify([doc,version,ordinal]);
const clone = <T extends object>(x: T): T => ({...x});
function seq(n: number) { if (!Number.isSafeInteger(n) || n<1) throw Error('BAD_SEQUENCE'); }
function validateGroups(groups: readonly string[]) { if (groups.some(g=>!g.trim())) throw Error('BAD_GROUP'); }

// Preserves section/page provenance; character budget is NOT a tokenizer.
export function chunkBlocks(doc: string, version: number, blocks: readonly Block[], maxChars = 480): Chunk[] {
  if (!Number.isSafeInteger(maxChars) || maxChars<8) throw Error('BAD_BUDGET');
  const result: Chunk[]=[];
  for (const b of blocks) {
    if (!Number.isSafeInteger(b.page) || b.page<1 || !b.section.trim()) throw Error('BAD_BLOCK');
    const normalized=b.text.replace(/\r\n/g,'\n').trim();
    const chars=Array.from(normalized); // code points, not UTF-16 offsets
    for (let start=0;start<chars.length;start+=maxChars) {
      const text=chars.slice(start,start+maxChars).join('').trim();
      if (!text) continue;
      const ordinal=result.length;
      result.push({id:idOf(doc,version,ordinal),document:doc,version,ordinal,section:b.section,page:b.page,text});
    }
  }
  return result;
}

// In-memory canonical store: trusted adapter supplies sequence/digest/groups, no auth middleware.
export class Ingestion {
  private docs=new Map<string,Document>();
  begin(k:DocKey, sourceSeq:number, digest:string, pipeline:string): Job | undefined {
    seq(sourceSeq); if (!digest || !pipeline) throw Error('BAD_IDENTITY');
    const document=keyOf(k); let d=this.docs.get(document);
    if (!d) { d={tenant:k.tenant,sourceSeq:0,desired:0,deleted:false,groups:[],aclSeq:0,incarnation:0,revisions:new Map()}; this.docs.set(document,d); }
    if (sourceSeq<d.sourceSeq) return;
    if (sourceSeq===d.sourceSeq) {
      if (d.deleted) return;
      const r=d.revisions.get(d.desired)!;
      if (r.digest!==digest || r.pipeline!==pipeline) throw Error('SOURCE_SEQUENCE_CONFLICT');
      return {document,version:d.desired,digest,pipeline};
    }
    const current=d.revisions.get(d.desired);
    d.sourceSeq=sourceSeq;
    // Identical newer source event does not invalidate an identical in-flight build.
    if (!d.deleted && current?.digest===digest && current.pipeline===pipeline) return {document,version:d.desired,digest,pipeline};
    if (current && current.state!=='PUBLISHED') current.state='SUPERSEDED';
    d.desired++; d.deleted=false;
    d.revisions.set(d.desired,{digest,pipeline,state:'STAGING',chunks:[]});
    return {document,version:d.desired,digest,pipeline};
  }
  setAcl(k:DocKey, incarnation:number, aclSeq:number, groups:readonly string[]): boolean {
    seq(aclSeq); validateGroups(groups); const d=this.docs.get(keyOf(k));
    if (!d || d.deleted || d.incarnation!==incarnation || aclSeq<=d.aclSeq) return false;
    d.aclSeq=aclSeq; d.groups=[...new Set(groups)]; return true;
  }
  private requireJob(j:Job) {
    const d=this.docs.get(j.document),r=d?.revisions.get(j.version);
    if (!d || !r || r.digest!==j.digest || r.pipeline!==j.pipeline) throw Error('UNKNOWN_JOB');
    if (d.deleted || d.desired!==j.version) throw Error('STALE_JOB');
    return {d,r};
  }
  stage(j:Job, blocks:readonly Block[], maxChars=480): Chunk[] {
    const {r}=this.requireJob(j); const chunks=chunkBlocks(j.document,j.version,blocks,maxChars);
    if (!chunks.length) throw Error('EMPTY_PARSE');
    if (r.state!=='STAGING') {
      if (JSON.stringify(r.chunks)!==JSON.stringify(chunks)) throw Error('IMMUTABLE_REVISION');
      return r.chunks.map(clone);
    }
    r.chunks=chunks; r.state='READY'; return chunks.map(clone);
  }
  publish(j:Job, indexed:readonly string[]): void {
    const {d,r}=this.requireJob(j);
    if (r.state==='PUBLISHED') return;
    if (r.state!=='READY') throw Error('NOT_READY');
    const ids=new Set(indexed);
    if (ids.size!==r.chunks.length || r.chunks.some(c=>!ids.has(c.id))) throw Error('INCOMPLETE_INDEX');
    if (d.active!==undefined) d.revisions.get(d.active)!.state='SUPERSEDED';
    r.state='PUBLISHED'; d.active=j.version;
  }
  remove(k:DocKey, sourceSeq:number): boolean {
    seq(sourceSeq); const id=keyOf(k); let d=this.docs.get(id);
    if (!d) { d={tenant:k.tenant,sourceSeq:0,desired:0,deleted:true,groups:[],aclSeq:0,incarnation:0,revisions:new Map()}; this.docs.set(id,d); }
    if (sourceSeq<=d.sourceSeq) return false;
    d.sourceSeq=sourceSeq; d.deleted=true; d.active=undefined; d.groups=[]; d.incarnation=sourceSeq; d.aclSeq=0;
    for (const r of d.revisions.values()) r.state='SUPERSEDED';
    return true;
  }
  // Reject stale or foreign candidates before their text leaves the trusted service.
  retrieve(p:Principal, candidates:readonly Candidate[]): Chunk[] {
    const seen=new Set<string>(); const out:Chunk[]=[];
    for (const c of candidates) {
      const d=this.docs.get(c.document);
      if (!d || d.tenant!==p.tenant || d.deleted || d.active!==c.version || !d.groups.some(g=>p.groups.includes(g))) continue;
      const r=d.revisions.get(c.version); if (r?.state!=='PUBLISHED') continue;
      const chunk=r.chunks.find(x=>x.id===c.id); if (!chunk || seen.has(chunk.id)) continue;
      seen.add(chunk.id); out.push(clone(chunk));
    }
    return out;
  }
}

// Fake search projection, deliberately keeps stale rows to simulate delayed deletion.
export class FakeIndex {
  private rows=new Map<string,Chunk>();
  put(chunks:readonly Chunk[]): string[] { for (const c of chunks) this.rows.set(c.id,clone(c)); return chunks.map(c=>c.id); }
  search(q:string): Candidate[] { return [...this.rows.values()].filter(c=>c.text.includes(q)).map(({id,document,version})=>({id,document,version})); }
}
