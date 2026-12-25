import {fixture} from "./gateway.ts";
const {gateway,ctx,proposal,approval}=fixture();
console.log("read",gateway.execute({invocationId:"R",action:"read_case",resourceId:"CASE-A"},ctx));
console.log("cross tenant",gateway.execute({invocationId:"R2",action:"read_case",resourceId:"CASE-B"},ctx));
console.log("approval required",gateway.execute(proposal,ctx));
console.log("approved",gateway.execute(proposal,ctx,approval));
console.log("replay",gateway.execute(proposal,ctx,approval),"mock writes",gateway.calls);
console.log("revoked",gateway.execute(proposal,{...ctx,active:false},approval));
console.log("audit",gateway.audit);
