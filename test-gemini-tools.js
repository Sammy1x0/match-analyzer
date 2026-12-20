const fs=require('fs'),vm=require('vm'),assert=require('assert');
const src=fs.readFileSync(''+__dirname+'/public/ai.js','utf8');
const a=src.indexOf('const baseOf'), b=src.indexOf('// ---------- Chat view');
const code=src.slice(a,b)+';this.answerCompat=answerCompat;this.geminiSafe=geminiSafe;';
const sent=[]; let n=0, lastBody=null;
const sse=o=>'data: '+JSON.stringify(o)+'\n\n';
const ctx={console,JSON,Map,TextDecoder,AbortController,setTimeout,clearTimeout,
 TOOLS:[{name:'list_fixtures',description:'x',input_schema:{type:'object'}}],SYSTEM:'s',BRAINS:{gemini:{}},
 shortName:()=>'G',errBody:async r=>'err',ServiceError:class extends Error{},checkInput:()=>null,
 RUN:{list_fixtures:async()=>({fixtures:[]})},STATUS:{},chat:{history:[{role:'user',content:'hi'}]},
 fetch:async(u,o)=>{const body=JSON.parse(o.body);lastBody=body;sent.push(body.messages);n++;
  // call 1&2: tool call w/ signature streamed in two chunks (2nd identical call => duplicate), then text
  const chunks = n<=2 ? [sse({choices:[{delta:{tool_calls:[{index:0,id:'c'+n,function:{name:'list_fixtures',arguments:'{}'},extra_content:{google:{thought_signature:'SIG'+n}}}]}}]}),sse({choices:[{finish_reason:'tool_calls',delta:{}}]})]
    : [sse({choices:[{delta:{content:'done'},finish_reason:'stop'}]}),'data: [DONE]\n\n'];
  const enc=new TextEncoder().encode(chunks.join('')); let sent2=false;
  return {ok:true,headers:{get:()=>'text/event-stream'},body:{getReader:()=>({read:async()=>sent2?{done:true}:(sent2=true,{value:enc})})}};}};
ctx.App={};vm.createContext(ctx);vm.runInContext(code.replace(/\bconst (RUN|chat)\b/g,'var $1'),ctx);
const ui={newSegment(){},status(){},text(){},note(){}};
(async()=>{
 await ctx.answerCompat(ui,null,{provider:'gemini',model:'gemini-4-hydrogen',key:'k',base:'https://x'});
 assert.equal(lastBody.reasoning_effort,'low');
 const h=ctx.chat.history;
 const calls=h.filter(m=>m.tool_calls);
 assert.equal(calls.length,2);
 assert.equal(calls[0].tool_calls[0].extra_content.google.thought_signature,'SIG1');
 // signatures were sent back on the next request
 assert.equal(sent[1].find(m=>m.tool_calls).tool_calls[0].extra_content.google.thought_signature,'SIG1');
 assert.equal(sent[2].filter(m=>m.tool_calls).length,2);
 assert.ok(/Duplicate/.test(h.filter(m=>m.role==='tool')[1].content));
 assert.equal(n,3);
 // legacy history without signature is dropped, not faked
 const old=[{role:'user',content:'q'},{role:'assistant',content:'',tool_calls:[{id:'1',function:{name:'list_fixtures'}}]},{role:'tool',tool_call_id:'1',content:'{}'},{role:'assistant',content:'ans'}];
 assert.deepEqual(ctx.geminiSafe(old).map(m=>m.role),['user','assistant']);
 console.log('all passed');
})().catch(e=>{console.error(e);process.exit(1)});
