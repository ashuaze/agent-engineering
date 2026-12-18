// Offline Week 11 practice. All tools are fake; nothing leaves this process.
export type Intent = "status" | "exception" | "ambiguous";
export const route = (intent: Intent) => ({status:"fixed", exception:"planner", ambiguous:"clarify"} as const)[intent];
type Cap = "read_case" | "inspect_policy" | "submit_review";
const capabilities: Record<Cap, {cost:number; effect:"read"|"write"}> = {
  read_case:{cost:1,effect:"read"},inspect_policy:{cost:1,effect:"read"},submit_review:{cost:2,effect:"write"}
};
export type Step = { id:string; cap:Cap; dependsOn:string[]; caseId:string };
export type Plan = { runId:string; revision:number; steps:Step[] };
export function validate(candidate:unknown, budget:number, caseId:string):Step[] {
  if(!Number.isInteger(budget)||budget<0) throw Error("invalid budget");
  const p = candidate as Partial<Plan> | null;
  if(!p||typeof p.runId!=="string"||!p.runId||!Number.isInteger(p.revision)||Number(p.revision)<1||!Array.isArray(p.steps)||p.steps.length<1||p.steps.length>16) throw Error("invalid plan");
  const byId = new Map<string,Step>();
  const edges = new Map<string,string[]>();
  const indegree = new Map<string,number>();
  let cost=0, writes=0;
  for(const s of p.steps) {
    if(!s||typeof s.id!=="string"||!s.id||typeof s.cap!=="string"||s.caseId!==caseId||!Array.isArray(s.dependsOn)||s.dependsOn.length>16||!s.dependsOn.every(d=>typeof d==="string")) throw Error("invalid step");
    if(!Object.hasOwn(capabilities,s.cap)) throw Error("unknown capability");
    if(byId.has(s.id)) throw Error("duplicate step");
    if(new Set(s.dependsOn).size!==s.dependsOn.length) throw Error("duplicate dependency");
    byId.set(s.id,{id:s.id,cap:s.cap,dependsOn:[...s.dependsOn],caseId:s.caseId});
    indegree.set(s.id,s.dependsOn.length);
    edges.set(s.id,[]);
    cost+=capabilities[s.cap].cost;
    if(capabilities[s.cap].effect==="write") writes+=1;
  }
  if(cost>budget) throw Error("budget exceeded");
  if(writes>1) throw Error("one write per run");
  for(const s of byId.values()) {
    for(const d of s.dependsOn) {
      if(!byId.has(d)) throw Error("unknown dependency");
      edges.get(d)!.push(s.id);
    }
    if(s.cap==="submit_review"&&!["read_case","inspect_policy"].every(cap=>s.dependsOn.some(d=>byId.get(d)?.cap===cap))) throw Error("missing write prerequisite");
  }
  const ids=[...byId.keys()].filter(id=>indegree.get(id)===0);
  for(let i=0;i<ids.length;i++) {
    for(const id of edges.get(ids[i]!)!) {
      const left=indegree.get(id)!-1;
      indegree.set(id,left);
      if(left===0) ids.push(id);
    }
  }
  if(ids.length!==byId.size) throw Error("cyclic plan");
  if(writes && byId.get(ids.at(-1)!)?.cap!=="submit_review") throw Error("write must be terminal");
  return ids.map(id=>byId.get(id)!);
}
export const fakePlan = (caseId:string, revision=1):Plan => ({
  runId:"R-1",revision,steps:[
    {id:"s1",cap:"read_case",dependsOn:[],caseId},
    {id:"s2",cap:"inspect_policy",dependsOn:[],caseId},
    {id:"s3",cap:"submit_review",dependsOn:["s1","s2"],caseId}
  ]
});
export type Command = { tenant:string; caseId:string; runId:string; revision:number; policyVersion:string; evidenceVersion:string };
export type Snapshot = { revision:number; policyVersion:string; evidenceVersion:string; permitted:boolean };
export type Receipt = "not_attempted" | "unknown" | "accepted" | "confirmed_absent";
export const approvalKey = (c:Command) => JSON.stringify([c.tenant,c.caseId,c.runId,c.revision,c.policyVersion,c.evidenceVersion,"submit_review"]);
export const operationKey = (c:Command) => JSON.stringify([c.tenant,c.caseId,"open_case_review"]);
export function decide(c:Command, now:Snapshot, receipt:Receipt, approval:string|undefined) {
  if(!now.permitted) return "denied";
  if(receipt==="accepted") return "reuse";
  if(receipt==="unknown") return "reconcile";
  if(now.revision!==c.revision || now.policyVersion!==c.policyVersion || now.evidenceVersion!==c.evidenceVersion) return "stale";
  if(approval!==approvalKey(c)) return "approval_required";
  return "simulate";
}
export class OfflineGateway {
  #records = new Map<string,Receipt>();
  writes=0;
  observe(c:Command) {return this.#records.get(operationKey(c))??"not_attempted";}
  reconcile(c:Command, evidence:"accepted"|"confirmed_absent") {
    if(this.observe(c)!=="unknown") throw Error("not awaiting reconciliation");
    this.#records.set(operationKey(c),evidence);
  }
  execute(c:Command, now:Snapshot, approval:string|undefined, loseReceipt=false) {
    const action=decide(c,now,this.observe(c),approval);
    if(action!=="simulate") return action;
    this.writes++;
    this.#records.set(operationKey(c),loseReceipt?"unknown":"accepted");
    return loseReceipt?"unknown":"accepted";
  }
}

// Driver uses server-supplied case and budget, not a Planner-controlled grant.
export function drive(input:{
  intent:Intent; command:Command; now:Snapshot; budget:number; gateway:OfflineGateway;
  candidate?:unknown; approval?:string; loseReceipt?:boolean;
  read:(kind:"read_case"|"inspect_policy",caseId:string)=>boolean;
}) {
  const mode=route(input.intent);
  if(!input.now.permitted) return {mode,result:"denied",completed:[]};
  if(mode==="clarify") return {mode,result:"clarify",completed:[]};
  if(input.command.revision!==input.now.revision || input.command.policyVersion!==input.now.policyVersion || input.command.evidenceVersion!==input.now.evidenceVersion) return {mode,result:"stale",completed:[]};
  if(mode==="fixed") {
    if(input.budget<1) return {mode,result:"budget_exceeded",completed:[]};
    const ok=input.read("read_case",input.command.caseId);
    return {mode,result:ok?"status_read":"read_failed",completed:ok?["fixed-status"]:[]};
  }
  const steps=validate(input.candidate,input.budget,input.command.caseId);
  const p=input.candidate as Plan;
  if(p.runId!==input.command.runId||p.revision!==input.command.revision) return {mode,result:"stale_plan",completed:[]};
  const completed:string[]=[];
  for(const s of steps) {
    if(s.cap==="submit_review") {
      const result=input.gateway.execute(input.command,input.now,input.approval,input.loseReceipt);
      return {mode,result,completed:result==="accepted"||result==="reuse"?[...completed,s.id]:completed};
    }
    if(!input.read(s.cap,s.caseId)) return {mode,result:"read_failed",completed};
    completed.push(s.id);
  }
  return {mode,result:"evidence_only",completed};
}
