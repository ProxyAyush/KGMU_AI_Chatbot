import {test} from 'node:test';
import assert from 'node:assert/strict';
const limit = async () => ({success:true});
const env = {GEMINI_API_KEY:'test',CHAT_RATE_LIMITER:{limit},GLOBAL_RATE_LIMITER:{limit}};
for (const stage of ['prompt','model','overall']) {
  test('stalled body at '+stage, async t=>{
    const worker=(await import('./worker.mjs?'+stage)).default;
    const timeouts=new Map();
    t.mock.method(AbortSignal,'timeout',ms=>{
      const controller=new AbortController();
      timeouts.set(ms,controller);
      return controller.signal;
    });
    let tries=0,cancelled=0;
    const stall=ms=>new Response(new ReadableStream({
      start(){ setTimeout(()=>timeouts.get(ms).abort(),1); },
      cancel(){cancelled++}
    }));
    t.mock.method(globalThis,'fetch',async url=>{
      if(url.includes('raw.githubusercontent'))return stage==='prompt'?stall(5000):new Response('KGMU '.repeat(50));
      if(++tries===1)return stall(stage==='model'?12000:28000);
      return Response.json({candidates:[{content:{parts:[{text:'Recovered'}]}}]});
    });
    const request=new Request('https://test.example/',{method:'POST',headers:{Origin:'https://kgmu.org','CF-Connecting-IP':'192.0.2.2','Content-Type':'application/json'},body:JSON.stringify({message:'Office?',history:[]})});
    const reply=await worker.fetch(request,env);
    assert.equal(cancelled,1);
    assert.equal(tries,{prompt:0,model:2,overall:1}[stage]);
    assert.equal(reply.status,{prompt:408,model:200,overall:503}[stage]);
    if(stage==='model')assert.equal((await reply.json()).text,'Recovered');
  });
}
