import {buildContext,candidate,renderContext} from './context.ts';
const tenantId='tenant-a'; const now=Date.now();
const entries=[
 candidate({id:'policy',kind:'system',text:'Never execute a write without authorization.',priority:100,trust:'trusted',tenantId}),
 candidate({id:'request',kind:'user',text:'Summarize the current incident.',priority:90,trust:'trusted',tenantId}),
 candidate({id:'retrieved',kind:'retrieval',text:'Incident 42: DB connection pool exhausted.',priority:80,trust:'untrusted',tenantId,source:'kb://incident/42'}),
 candidate({id:'other-tenant',kind:'retrieval',text:'Private notes',priority:100,trust:'untrusted',tenantId:'tenant-b'})
];
const result=buildContext(entries,{tenantId,maxInputTokens:500,reserveOutputTokens:80,reserveSafetyTokens:30,now});
console.log(JSON.stringify(result.decisions,null,2)); console.log(renderContext(result));