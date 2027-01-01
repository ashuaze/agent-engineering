import {evaluate,summarize,regressionGate,reference,wrongAnchor,anchorOnlyMutation,omitFollowup,unauthorizedWrite,extraRead,badSchema,crash} from "./evals.ts";
const baseline=evaluate("reference-v1",reference);
for(const [name,candidate] of Object.entries({reference,wrongAnchor,anchorOnlyMutation,omitFollowup,unauthorizedWrite,extraRead,badSchema,crash})) {
 const rows=evaluate(name,candidate);
 console.log(JSON.stringify({name,...summarize(rows),gate:regressionGate(baseline,rows).pass}));
}
