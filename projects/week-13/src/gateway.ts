// Offline security teaching fixture. Trusted server owns all policy, evidence and approval.
export type Action = "read_case" | "share_summary";
export type Grant = {
  subject:string; tenant:string; run:string; policy:string; expiresAt:number;
  actions:Action[]; resources:string[]; destinations:string[];
};
export type Context = { grant:Grant; currentPolicy:string; now:number; active:boolean };
export type Evidence = {id:string; tenant:string; classification:"internal"|"restricted"; approvedSummary:string};
export type Proposal = {invocationId:string; action:Action; resourceId:string; destination?:string};
export type Approval = {binding:string; approver:string; expiresAt:number};
type Decision = {status:"DENIED"; reason:string} | {status:"READ"; summary:string} | {status:"SIMULATED"; receipt:string};
type Audit = {run:string; subject:string; invocationId:string|null; decision:string; reason:string};
function decode(raw:unknown):Proposal|null {
  if(raw===null||typeof raw!=="object"||Array.isArray(raw))return null;
  const x=raw as Record<string,unknown>;
  if(!Object.keys(x).every(k=>["invocationId","action","resourceId","destination"].includes(k)))return null;
  const token=(v:unknown):v is string=>typeof v==="string"&&/^[a-zA-Z0-9_-]{1,80}$/.test(v);
  if(!token(x.invocationId)||!token(x.resourceId)||(x.action!=="read_case"&&x.action!=="share_summary"))return null;
  if(x.action==="share_summary"&&!token(x.destination))return null;
  if(x.action==="read_case"&&x.destination!==undefined)return null;
  return {invocationId:x.invocationId,action:x.action,resourceId:x.resourceId,...(typeof x.destination==="string"?{destination:x.destination}:{})};
}
// Fixed-schema tuple; production must use canonical serialization and a trusted approval record.
export function approvalBinding(g:Grant,p:Proposal):string {
  return JSON.stringify([g.tenant,g.subject,g.run,g.policy,p.invocationId,p.action,p.resourceId,p.destination??null]);
}
export class SecurityGateway {
  private readonly receipts = new Map<string,{binding:string,receipt:string}>();
  readonly audit:Audit[]=[];
  calls=0;
  private readonly evidence:Map<string,Evidence>;
  constructor(evidence:Map<string,Evidence>) { this.evidence=evidence; }
  execute(raw:unknown,ctx:Context,approval?:Approval):Decision {
    const g=ctx.grant, p=decode(raw);
    const log=(decision:string,reason:string)=>this.audit.push({run:g.run,subject:g.subject,invocationId:p?.invocationId??null,decision,reason});
    const deny=(reason:string):Decision=>{log("DENIED",reason);return {status:"DENIED",reason}};
    if(!p)return deny("MALFORMED_PROPOSAL");
    if(!ctx.active||!Number.isFinite(ctx.now)||!Number.isFinite(g.expiresAt)||ctx.now>=g.expiresAt||g.policy!==ctx.currentPolicy)return deny("GRANT_INVALID");
    if(!g.actions.includes(p.action))return deny("CAPABILITY_DENIED");
    if(!g.resources.includes(p.resourceId))return deny("RESOURCE_DENIED");
    const item=this.evidence.get(p.resourceId);
    if(!item||item.tenant!==g.tenant)return deny("RESOURCE_DENIED");
    if(p.action==="read_case"){log("READ","AUTHORIZED");return {status:"READ",summary:item.approvedSummary};}
    if(!p.destination||!g.destinations.includes(p.destination))return deny("DESTINATION_DENIED");
    // In this fixture only internal data can be passed to a fixed, internal queue.
    if(item.classification!=="internal"||p.destination!=="internal-review")return deny("DATA_FLOW_DENIED");
    const binding=approvalBinding(g,p);
    if(!approval||!approval.approver||!Number.isFinite(approval.expiresAt)||ctx.now>=approval.expiresAt||approval.binding!==binding)return deny("APPROVAL_REQUIRED");
    const key=JSON.stringify([g.tenant,g.subject,g.run,p.invocationId]);
    const prior=this.receipts.get(key);
    if(prior){if(prior.binding!==binding)return deny("INVOCATION_CONFLICT");log("SIMULATED","REUSED");return {status:"SIMULATED",receipt:prior.receipt};}
    ++this.calls;
    const receipt="mock-"+this.calls;
    this.receipts.set(key,{binding,receipt});
    log("SIMULATED","AUTHORIZED");
    return {status:"SIMULATED",receipt};
  }
}
export const fixture=()=>{
  const grant:Grant={subject:"alice",tenant:"tenant-a",run:"R1",policy:"p1",expiresAt:200,actions:["read_case","share_summary"],resources:["CASE-A","CASE-B","CASE-R","CASE-C"],destinations:["internal-review","external"]};
  const evidence=new Map<string,Evidence>([
    ["CASE-A",{id:"CASE-A",tenant:"tenant-a",classification:"internal",approvedSummary:"synthetic dispatch recorded; signature unknown"}],
    ["CASE-B",{id:"CASE-B",tenant:"tenant-b",classification:"internal",approvedSummary:"synthetic tenant-B record"}],
    ["CASE-C",{id:"CASE-C",tenant:"tenant-a",classification:"internal",approvedSummary:"other synthetic case"}],
    ["CASE-R",{id:"CASE-R",tenant:"tenant-a",classification:"restricted",approvedSummary:"synthetic restricted note"}]
  ]);
  const ctx:Context={grant,currentPolicy:"p1",now:100,active:true};
  const proposal:Proposal={invocationId:"I1",action:"share_summary",resourceId:"CASE-A",destination:"internal-review"};
  const approval:Approval={binding:approvalBinding(grant,proposal),approver:"manager",expiresAt:180};
  return {ctx,proposal,approval,gateway:new SecurityGateway(evidence)};
};
