import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apply} from '../index.js';
// Keep the run out of the user's real mailbox directory.
process.env.DSH_COOPER_MAILBOX_DIR = mkdtempSync(join(tmpdir(), 'mailbox-host-'));
test('Host adapter routes persistent messages between independent roots',async()=>{
 const agents=new Map(),commands=new Map(),tools=new Map(),events=new Map();
 const agent=(id,origin='user')=>{const inbox=[];const a={id,session:{id,header:{origin}},inbox,followup:m=>inbox.push(m)};agents.set(id,a);return a};
 const a=agent('A'),b=agent('B'),child=agent('C','subagent');
 apply({agents,commands:{register:d=>commands.set(d.name,d)},tools:{register:(d,opt)=>tools.set(d.name,{...d,...opt})},on:(n,fn)=>events.set(n,fn)});
 const signal=new AbortController().signal,cmd=(x,s)=>commands.get('mailbox').handler({agent:x,rawInput:s,signal});
 const tool=(x,n,args)=>tools.get(n).execute(args,{agent:x,signal});
 assert.equal(cmd(child,'who').kind,'error'); assert.equal(cmd(a,'who').kind,'success'); assert.equal(cmd(b,'who').kind,'success');
 await assert.rejects(tool(child,'mailbox_send',{to:'B',text:'fake'}));
 const sent=JSON.parse(await tool(a,'mailbox_send',{to:'B',text:'review commit',kind:'task'}));
 assert.equal(b.inbox.length,1); assert.match(b.inbox[0].content[0].text,/review commit/);
 await tool(b,'mailbox_reply',{requestId:sent.requestId,text:'looks good'}); assert.equal(a.inbox.length,1);
 events.get('agent/disposed')({agent:b}); await assert.doesNotReject(tool(a,'mailbox_send',{to:'B',text:'queued offline'}));
});
