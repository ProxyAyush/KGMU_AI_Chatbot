import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const read = path => readFileSync(new URL(path,import.meta.url),'utf8');
const source = read('../script6.js');
const baseline = read('baseline-script6.js');
function region(text, start, end) {
    const i = start ? text.indexOf(start) : 0;
    const j = end ? text.indexOf(end,i) : text.length;
    assert.ok(i >= 0 && j > i, 'Missing code region: '+start);
    return text.slice(i,j);
}
test('KGMU styles, consent UI, premade replies, events and cooldown unchanged', () => {
    for(const [start,end] of [
        ['', '    // Retry & Resilience Configuration'],
        ['    // Premade responses','    function resetChat()'],
        ['    function startTimer()', '\n});']
    ]) assert.ok(region(source,start,end) === region(baseline,start,end),start || 'CSS and consent');
});

function harness() {
    const sent=[], replies=[], saves=[], timers=new Map();
    const context={
        AbortController,
        setTimeout(fn,ms){timers.set(fn,ms);return fn;},
        clearTimeout(fn){timers.delete(fn);},
        userInput:{value:''}, sendButton:{}, consentBanner:null, autosize:{update(){}},
        hasUserConsented:()=>true, flashConsentRequired(){}, addUserMessage(){},
        checkPremadeResponse:()=>null, addBotMessage:text=>replies.push(text),
        saveToFirestore:(...args)=>saves.push(args), scrollToBottom(){},
        showTypingIndicator(){}, removeTypingIndicator(){}, startTimer(){}, resetTimer(){},
        console:{error(){}}, PROXY_URL:'https://example.invalid',
        fetch:async(_,options)=>{
            sent.push(JSON.parse(options.body));
            return Response.json({text:'verified'});
        }
    };
    const api=runInNewContext([
        region(source,'    const API_TIMEOUT_MS','    // Firebase config'),
        region(source,'    function updateSendButtonState()', '    // --- Message rendering'),
        '({sendMessage,rememberExchange,count:()=>messages.length,waiting:()=>awaitingResponse})'
    ].join('\n'),context);
    return {context,sent,replies,saves,timers,...api,
        send(q){context.userInput.value=q;return api.sendMessage();}};
}

test('failed questions stay out of later requests and do not replace new drafts',async()=>{
    const h=harness();
    const good=h.context.fetch;
    h.context.fetch=async()=>new Response('',{status:429});
    await h.send('first');
    assert.equal(h.context.userInput.value,'first');
    assert.match(h.replies.at(-1),/wait a minute/);
    const pending=h.send('second');
    h.context.userInput.value='draft';
    await pending;
    assert.equal(h.context.userInput.value,'draft');
    h.context.fetch=good;
    await h.send('draft');
    assert.deepEqual(h.sent,[{message:'draft',history:[]}]);
    assert.deepEqual(h.saves,[['draft','verified']]);
    assert.equal(h.timers.size,0);
});
test('bounded history retains complete recent pairs and observes total character cap',async()=>{
    const h=harness();
    for(let i=0;i<100;i++)h.rememberExchange(String(i),'reply');
    assert.equal(h.count(),8);
    await h.send('next');
    assert.equal(h.sent[0].history[0].text,'96');
    for(let i=0;i<4;i++)h.rememberExchange('x'.repeat(4000),'y'.repeat(8000));
    await h.send('z'.repeat(4000));
    assert.deepEqual(h.sent[1].history.map(t=>t.role),['user','model']);
});
test('timeout aborts once, releases send lock, never persists failed answers',async()=>{
    const h=harness();
    h.context.fetch=(_,opts)=>new Promise((resolve,reject)=>{
        opts.signal.addEventListener('abort',()=>reject(opts.signal.reason));
    });
    const pending=h.send('timeout');
    assert.equal(h.waiting(),true);
    assert.equal(h.timers.size,1);
    for(const [fn,ms] of h.timers){assert.equal(ms,32000);fn();}
    await pending;
    assert.equal(h.waiting(),false);
    assert.equal(h.saves.length,0);
    assert.equal(h.replies.length,1);
    assert.match(h.replies[0],/timed out/);
    assert.equal(h.timers.size,0);
});
test('consent gate and invalid model outputs',async()=>{
    const h=harness();
    h.context.hasUserConsented=()=>false;
    await h.send('withheld');
    assert.equal(h.sent.length,0);
    h.context.hasUserConsented=()=>true;
    for(const text of [null,' ','x'.repeat(8001)]){
        h.context.fetch=async()=>Response.json({text});
        await h.send('question');
    }
    assert.equal(h.count(),0);
    assert.equal(h.saves.length,0);
});
test('Firebase initialization retries after timeout and rechecks consent before write',async()=>{
    const h=harness();
    let attempts=0, checks=0;
    h.context.fetch=(_,opts)=>{
        attempts++;
        return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason)));
    };
    const storage=runInNewContext(region(source,'    // Firebase config fetched','    // The Worker fetches')+
        '\n({saveToFirestore,ready:p=>{firebaseReady=p;}})',h.context);
    for(let i=0;i<2;i++){
        const pending=storage.saveToFirestore('q','a');
        for(const [fn,ms] of h.timers){assert.equal(ms,10000);fn();}
        await pending;
    }
    assert.equal(attempts,2);
    storage.ready(Promise.resolve());
    h.context.hasUserConsented=()=>++checks===1;
    await storage.saveToFirestore('q','a');
    assert.equal(checks,2);
});
