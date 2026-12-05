import test from 'node:test';
import assert from 'node:assert/strict';
import {createMailbox} from '../mailbox.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const setup = (deliver=()=>{}) => { const box=createMailbox({deliver}); box.join('B',box.open('A')); return box; };
test('single-use scoped invitation, no self-join, revocation and expiration',()=>{
 let t=0;const b=createMailbox({deliver(){},now:()=>t}); const old=b.open('A'), code=b.open('A'); assert.throws(()=>b.join('X',old)); assert.throws(()=>b.join('A',code)); b.join('B',code); assert.throws(()=>b.join('X',code)); assert.throws(()=>b.open('A')); b.leave('B'); assert.deepEqual(b.status('A'),{paired:false}); const stale=b.open('A');t=600000;assert.throws(()=>b.join('C',stale));
});
test('bidirectional routing, replies bound to request and receiver, no echo',async()=>{
 const seen=[], b=setup((...x)=>seen.push(x)); const {requestId}=await b.send('A','review'); assert.deepEqual(seen[0],['B',{type:'request',id:requestId,from:'A',text:'review'}]); await assert.rejects(b.reply('A',requestId,'fake')); await assert.rejects(b.reply('X',requestId,'fake')); await b.reply('B',requestId,'done');assert.deepEqual(seen[1],['A',{type:'reply',id:requestId,from:'B',text:'done'}]); await assert.rejects(b.reply('B',requestId,'duplicate'));assert.equal(b.status('A').pending.length,0);
});
test('delivery failure is not success; reply is retryable',async()=>{
 let fail=true;const b=setup(()=>{if(fail)throw Error('offline')}); await assert.rejects(b.send('A','hi'),/offline/);assert.equal(b.status('A').pending.length,0);fail=false;const {requestId}=await b.send('A','hi');fail=true;await assert.rejects(b.reply('B',requestId,'done'));fail=false;await b.reply('B',requestId,'done');
});
test('text and in-flight bounds; unpair cancels pending',async()=>{const b=setup();await assert.rejects(b.send('A',' '));await assert.rejects(b.send('A','x'.repeat(12001)));let r;for(let i=0;i<16;i++)r=await b.send('B','x');await assert.rejects(b.send('B','x'));b.leave('A');await assert.rejects(b.reply('A',r.requestId,'hi'));});
