// No external services. The index and the current source of truth are separate.
export type Principal = { tenant: string; groups: readonly string[] };
export type Ref = { id: string; document: string; version: number };
export type Row = Ref & {
  tenant: string; groups: readonly string[]; page: number; text: string; deleted?: boolean
};
export type Hit = { id: string; score: number };
export type Evidence = Ref & { page: number; text: string };
export type Channel = 'lexical' | 'dense';
export type Search = (q: string, scoped: readonly Row[], signal: AbortSignal) => Promise<Hit[]>;
export type Rank = (q: string, docs: readonly { id: string; text: string }[], signal: AbortSignal) => Promise<Hit[]>;
export type Authority = (ref: Ref) => Row | undefined;

const cmp = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0;
const order = (a:Hit,b:Hit) => b.score - a.score || cmp(a.id,b.id);
const visible = (p:Principal, r:Row) => !r.deleted && p.tenant === r.tenant &&
  r.groups.some(g => g.length > 0 && p.groups.includes(g));
const pos = (n:number) => Number.isSafeInteger(n) && n > 0;
// Whitespace-segmented Chinese fixtures. Keep identifiers such as ERR-403 intact.
export const tokens = (s:string) => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+(?:[-_.][\p{L}\p{N}]+)*/gu) ?? [];

export function bm25(q:string, docs:readonly Row[], k1=1.2, b=0.75):Hit[] {
  if (!Number.isFinite(k1) || k1 < 0 || !(b >= 0 && b <= 1)) throw Error('BM25_PARAMS');
  const query = new Set(tokens(q));
  const bags = docs.map(d => tokens(d.text));
  const N = docs.length;
  const avg = bags.reduce((sum,bag)=>sum+bag.length,0) / (N || 1);
  if (!avg) return [];
  const hits = docs.map(d=>({id:d.id,score:0}));
  for (const t of query) {
    const tf = bags.map(bag=>bag.filter(x=>x===t).length);
    const df = tf.filter(Boolean).length;
    const idf = Math.log1p((N-df+0.5)/(df+0.5));
    tf.forEach((f,i)=>{
      if (!f) return;
      const norm = 1-b+b*bags[i]!.length/avg;
      hits[i]!.score += idf * f * (k1+1) / (f+k1*norm);
    });
  }
  return hits.filter(h=>h.score>0).sort(order);
}

// Handcrafted concept flags, not a trained embedding model.
const concepts = [
  ['出差','差旅','公务'], ['改签','改期','变更航班'], ['手续费','费用','花费'],
  ['报销','核销','报账'], ['凭证','票据','发票'], ['审批','批准','授权'],
  ['退票','退订','取消航班'], ['密码','口令'], ['找回','重置','忘记'],
  ['酒店','住宿'], ['标准','限额','上限'], ['火车','铁路','高铁']
];
export function fakeEmbedding(s:string):number[] {
  const bag = new Set(tokens(s));
  return concepts.map(group=>Number(group.some(w=>bag.has(w))));
}
function cosine(a:number[],b:number[]) {
  const dot = (x:number[],y:number[])=>x.reduce((n,v,i)=>n+v*y[i]!,0);
  const den = Math.sqrt(dot(a,a)*dot(b,b));
  return den ? dot(a,b)/den : 0;
}
export const lexical:Search = async(q,docs)=>bm25(q,docs);
export const dense:Search = async(q,docs)=>{
  const u = fakeEmbedding(q);
  return docs.map(d=>({id:d.id,score:cosine(u,fakeEmbedding(d.text))})).filter(h=>h.score>0).sort(order);
};

// Each list is already ordered. Collapse duplicates before assigning one-based ranks.
export function rrf(lists:readonly (readonly string[])[], c=60):Hit[] {
  if (!Number.isFinite(c) || c<=0) throw Error('BAD_RRF_CONSTANT');
  const scores = new Map<string,number>();
  for (const list of lists) {
    let rank=0;
    for (const id of new Set(list)) {
      scores.set(id,(scores.get(id)??0)+1/(c + ++rank));
    }
  }
  return [...scores].map(([id,score])=>({id,score})).sort(order);
}

// Transparent offline scoring rule. This is not a cross-encoder.
export const rerank:Rank = async(q,docs)=>{
  const terms = [...new Set(tokens(q))];
  const codes = terms.filter(t=>/^[a-z]+-\d+$/.test(t));
  const u = fakeEmbedding(q);
  return docs.map(d=>{
    const t = new Set(tokens(d.text));
    const exact = codes.filter(w=>t.has(w)).length;
    return { id:d.id, score:2*exact + cosine(u,fakeEmbedding(d.text)) +
      0.2*terms.filter(w=>t.has(w)).length/Math.max(1,terms.length) };
  });
};

async function bounded<T>(fn:(signal:AbortSignal)=>Promise<T>,ms:number):Promise<T> {
  const ctrl = new AbortController();
  let timer:ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_,reject)=>{
    timer = setTimeout(()=>{ reject(Error('TIMEOUT')); ctrl.abort(); },ms);
  });
  try { return await Promise.race([Promise.resolve().then(()=>fn(ctrl.signal)),deadline]); }
  finally { clearTimeout(timer); }
}
export interface Options {
  mode?:Channel|'hybrid'; depth?:number; window?:number; top?:number; c?:number;
  timeoutMs?:number; sources?:Partial<Record<Channel,Search>>; rank?:Rank | false;
}
type Warning = 'lexical'|'dense'|'rank';
export type Result = {
  status:'ok'|'empty'|'unavailable'; items:Evidence[]; degraded:Warning[];
  counts:{lexical:number;dense:number;fused:number;toRank:number}
};

export async function retrieve(q:string, principal:Principal, index:readonly Row[],
  load:Authority, options:Options={}):Promise<Result> {
  const {mode='hybrid',depth=5,window=6,top=3,c=60,timeoutMs=150,rank=rerank}=options;
  if (![depth,window,top,timeoutMs].every(pos) || top>window || window>1000 || depth>1000 ||
      timeoutMs>30000 || !Number.isFinite(c) || c<=0) throw Error('BAD_LIMIT');
  if (!principal.tenant.trim() || !tokens(q).length) throw Error('BAD_REQUEST');
  const p = {tenant:principal.tenant,groups:[...principal.groups]};
  const counts = {lexical:0,dense:0,fused:0,toRank:0};
  const degraded:Warning[] = [];
  const scoped = index.filter(r=>visible(p,r));
  const byId = new Map(scoped.map(r=>[r.id,{id:r.id,document:r.document,version:r.version}]));
  if (byId.size!==scoped.length) throw Error('AMBIGUOUS_INDEX_ID');
  const allowed = (id:string):Evidence|undefined=>{
    const ref=byId.get(id);
    if (!ref) return;
    const row=load({...ref}); // A read error is never a relevance fallback.
    if (!row || !visible(p,row) || row.id!==ref.id || row.document!==ref.document ||
        row.version!==ref.version || !pos(row.version)) return;
    return {...ref,text:row.text,page:row.page};
  };

  const routes:Channel[]=mode==='hybrid'?['lexical','dense']:[mode];
  const defaults={lexical,dense};
  const attempts=await Promise.allSettled(routes.map(async name=>{
    const fn=options.sources?.[name]??defaults[name];
    const hits=await bounded(signal=>fn(q,scoped,signal),timeoutMs);
    if (!Array.isArray(hits) || hits.some(h=>typeof h.id!=='string'||!Number.isFinite(h.score)))
      throw Error('MALFORMED_HIT');
    return [...new Set([...hits].sort(order).map(h=>h.id).filter(id=>byId.has(id)))].slice(0,depth);
  }));
  const lists:string[][]=[];
  attempts.forEach((a,i)=>{
    const name=routes[i]!;
    if (a.status==='rejected') { degraded.push(name); return; }
    // Errors in load() escape this callback; permission checks cannot be disabled by a timeout.
    const ids=a.value.filter(id=>allowed(id)!==undefined);
    counts[name]=ids.length;
    lists.push(ids);
  });
  if (!lists.length) return {status:'unavailable',items:[],degraded,counts};
  const merged=rrf(lists,c);
  counts.fused=merged.length;
  const docs=merged.slice(0,window).map(h=>allowed(h.id)).filter((x):x is Evidence=>!!x);
  let ids=docs.map(d=>d.id);
  if (rank && docs.length) {
    counts.toRank=docs.length;
    const input=docs.map(({id,text})=>({id,text}));
    try {
      const scores=await bounded(signal=>rank(q,input,signal),timeoutMs);
      const positions=new Map(ids.map((id,i)=>[id,i]));
      if (!Array.isArray(scores)||scores.length!==ids.length||
          new Set(scores.map(h=>h.id)).size!==ids.length||
          scores.some(h=>!positions.has(h.id)||!Number.isFinite(h.score))) throw Error('BAD_RANK');
      ids=[...scores].sort((a,b)=>b.score-a.score||positions.get(a.id)!-positions.get(b.id)!).map(h=>h.id);
    } catch { degraded.push('rank'); }
  }
  // Recheck after the async boundary. Keep the approved version and authoritative text only.
  const items:Evidence[]=[];
  for (const id of ids) {
    const doc=allowed(id);
    if (doc) items.push(doc);
    if (items.length===top) break;
  }
  return {status:items.length?'ok':'empty',items,degraded,counts};
}
