import {randomBytes, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createMailbox({deliver, now = Date.now, dir} = {}) {
  const invites = new Map(), peers = new Map(), registry = new Map(), memory = new Map();
  // Passing `dir` opts into durable multi-session mode; omission preserves the original in-memory pair API.
  const root = dir ? path.resolve(dir) : null;
  if (root) for (const box of ['inbox', 'done', 'expired']) fs.mkdirSync(path.join(root, box), {recursive: true});
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  const textOf = text => { check(typeof text === 'string' && text.trim() && text.length <= 12000, 'Expected 1–12000 characters.'); return text.trim(); };
  const purge = owner => { for (const [code, entry] of invites) if (entry.until <= now() || entry.owner === owner) invites.delete(code); };
  const fileFor = (box, id) => path.join(root, box, `${id}.json`);
  const write = (box, msg) => { const stored={...msg,box}; memory.set(msg.id,stored); if(root) fs.writeFileSync(fileFor(box,msg.id),JSON.stringify(stored,null,2),'utf8'); };
  const readFile = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const files = box => { if (!root) return [...memory.values()].filter(m => box === 'all' || m.box === box); const names = box === 'all' ? ['inbox', 'done', 'expired'] : [box]; return names.flatMap(b => { try { return fs.readdirSync(path.join(root,b)).filter(f=>f.endsWith('.json')).map(f=>readFile(path.join(root,b,f))).filter(Boolean); } catch { return []; } }); };
  const find = id => files('all').find(m => m.id === id || m.id.startsWith(id));
  const lookup = to => registry.get(to) || [...registry.values()].find(x => x.name === to);
  const legacyReady = id => { const p=peers.get(id); check(p, 'Not paired. Use the mailbox pairing command in both sessions.'); return p; };
  const api = { persistent: Boolean(root),
    open(id) { check(!peers.has(id), 'Already paired; disconnect first.'); purge(id); const code=randomBytes(12).toString('hex'); invites.set(code,{owner:id,until:now()+600000}); return code; },
    join(id, code) { purge(); const e=invites.get(code); check(e&&e.owner!==id,'Invalid, expired or self-issued pairing code.'); check(!peers.has(id)&&!peers.has(e.owner),'Already paired; disconnect first.'); const pending=new Map(); peers.set(id,{other:e.owner,pending}); peers.set(e.owner,{other:id,pending}); invites.delete(code); return {paired:true,peer:e.owner}; },
    leave(id) { const p=peers.get(id); if(p){peers.delete(p.other);peers.delete(id);p.pending.clear();} registry.delete(id); return {paired:false}; },
    status(id) { const p=peers.get(id); if(p)return {paired:true,peer:p.other,pending:[...p.pending].map(([key,x])=>({id:key,from:x.from,state:x.state,direction:x.from===id?'outgoing':'incoming',summary:x.summary}))}; const inv=[...invites.values()].find(e=>e.owner===id); return inv?{paired:false,waitingForJoin:true,expiresAt:inv.until}:{paired:false}; },
    register(id,name,fn) { check(id&&typeof fn==='function','register requires id, name and deliver function.'); registry.set(id,{id,name:name||id,deliver:fn}); return ()=>registry.delete(id); },
    who() { return [...registry.values()].map(({id,name})=>({id,name,online:true})); },
    list(id,box='inbox') { check(['inbox','done','expired','all'].includes(box),'Unknown mailbox.'); return files(box).filter(m=>m.from===id||m.to===id); },
    all(box='all', includeDeleted=true) { check(['inbox','done','expired','all'].includes(box),'Unknown mailbox.'); return files(box).filter(m => includeDeleted || !m.delete); },
    read(id) { const m=find(id); check(m,'Message not found.'); return m; },
    done(id,msgId) { const m=find(msgId); check(m&&(m.to===id||m.from===id),'Message not found.'); const src=root?fileFor(m.box,m.id):null; m.status='done';m.doneAt=new Date(now()).toISOString();write('done',m);if(src&&m.box!=='done'&&fs.existsSync(src))fs.unlinkSync(src);return m; },
    remove(id,msgId) { const m=find(msgId); check(m&&(m.to===id||m.from===id),'Only the sender or recipient can delete this message.'); m.delete=true; m.deletedAt=new Date(now()).toISOString(); write(m.box||'inbox',m); return {id:m.id,deleted:true,logical:true}; },
    removeAny(msgId) { const m=find(msgId); check(m,'Message not found.'); m.delete=true; m.deletedAt=new Date(now()).toISOString(); write(m.box||'inbox',m); return {id:m.id,deleted:true,logical:true}; },
    restore(msgId) { const m=find(msgId); check(m,'Message not found.'); m.delete=false; delete m.deletedAt; write(m.box||'inbox',m); return {id:m.id,restored:true}; },
    removeAll() { const items=files('all').filter(m=>!m.delete); for(const m of items){m.delete=true;m.deletedAt=new Date(now()).toISOString();write(m.box||'inbox',m);} return {count:items.length,deleted:true,logical:true}; },
    restoreAll() { const items=files('all').filter(m=>m.delete); for(const m of items){m.delete=false;delete m.deletedAt;write(m.box||'inbox',m);} return {count:items.length,restored:true}; },
    purge(msgId) { const m=find(msgId); check(m&&m.delete,'Only logically deleted messages can be permanently deleted.'); const src=root?fileFor(m.box,m.id):null; if(src&&fs.existsSync(src))fs.unlinkSync(src); memory.delete(m.id); return {id:m.id,purged:true,physical:true}; },
    purgeAll() { const items=files('all').filter(m=>m.delete); for(const m of items){const src=root?fileFor(m.box,m.id):null;if(src&&fs.existsSync(src))fs.unlinkSync(src);memory.delete(m.id);} return {count:items.length,purged:true,physical:true}; },
    async send(...args) {
      let from,to,text,kind='note',ref='',legacy=false,options={};
      if(args.length===2){legacy=true;[from,text]=args; const p=legacyReady(from);to=p.other;}
      else {[from,to,text,kind,ref]=args; kind ||= 'note'; ref ||= ''; if(args[5] && typeof args[5]==='object') options=args[5];}
      text=textOf(text); if(legacy && peers.get(from)?.pending.size >= 16) throw new Error('Too many outstanding requests.'); const target=lookup(to), key=randomUUID();
      // autoRounds: how many further hops this exchange runs without the peers opting in each time.
      const auto = Number(options.autoRounds) || 0;
      // room: opaque label from the host. Persisting it keeps a conversation attached to the group it
      // happened in, even after that group is renamed or deleted.
      const room = typeof options.room==='string' ? options.room : '';
      const msg={id:key,type:'request',from,to:target?.id??to,text,kind,ref,status:'undeliverable',createdAt:new Date(now()).toISOString(),...(auto>0?{autoRounds:auto,round:0}:{}),...(room?{room}:{})}; write('inbox',msg);
      if (from && peers.has(from)){ const p=peers.get(from); check(p.pending.size < 16, 'Too many outstanding requests.'); p.pending.set(key,{from,state:'awaiting-reply',summary:text.split(/[\\r\\n]/,1)[0].slice(0,100)}); }
      try { const notice=legacy ? {type:'request',id:key,from,text} : msg; const ok=target ? await target.deliver(notice) : (deliver ? await deliver(to,notice) : false); if(ok!==false){msg.status='delivered';write('inbox',msg);} }
      catch(e) { if(legacy){ if (from && peers.has(from)) peers.get(from).pending.delete(key); throw e; } }
      return {requestId:key,status:msg.status==='delivered'?'submitted':'queued'};
    },
    async reply(...args) {
      let from,key,text,legacy=false,options={};
      if(args.length>=3){
        [from,key,text]=args;
        if(args.length>3 && args[3] && typeof args[3]==='object') options=args[3];
        // Durable mode routes by the explicit sender; only the in-memory pair API keeps the legacy checks.
        if(!root){legacy=true; const p=legacyReady(from); const pending=p.pending.get(key); check(pending&&pending.from===p.other&&pending.state==='awaiting-reply','Unknown, already answered, or not an incoming request.');}
      }
      else { [key,text]=args; from=[...registry.keys()][0]; }
      text=textOf(text); const req=find(key); check(req&&req.type==='request','Unknown mailbox request.');
      if(root) check(from===req.to, 'Only the request recipient can reply to this mailbox request.');
      // One request accepts exactly one reply. A model that re-processes an old relay message would otherwise
      // answer it a second time and mint a duplicate hop; refusing here keeps both sides' histories unique.
      const answered = files('all').find(m => m.type === 'reply' && m.replyTo === key && m.status === 'delivered');
      check(!answered, `This request was already answered at ${answered?.createdAt || 'an earlier time'}; do not reply to it again. If the work needs a new exchange, send a new message.`);
      // The host resolves the group before replying. For old callers that do not pass one, inherit
      // the request's group so the regular reply notice is filed in the same exchange.
      const room = typeof options.room==='string' && options.room ? options.room : (typeof req.room==='string' ? req.room : '');
      const target=lookup(req.from); const msg={id:randomUUID(),replyTo:key,type:'reply',from,to:req.from,text,status:'undeliverable',createdAt:new Date(now()).toISOString(),...(room?{room}:{})}; write('inbox',msg);
      // A reply that asks the peer to continue becomes its OWN persisted request, so the peer replies to a
      // fresh id instead of the id it already answered (which would route back to itself).
      let continuation;
      if(!legacy && options.actionable===true && from!==req.from){
        const auto = Number(options.autoRounds) || 0;
        continuation={id:randomUUID(),type:'request',from,to:req.from,text,kind:options.kind||'task',ref:options.ref||'',round:Number(options.round)||0,status:'undeliverable',createdAt:new Date(now()).toISOString(),...(auto>0?{autoRounds:auto}:{}),...(room?{room}:{})};
        write('inbox',continuation);
      }
      const notice = continuation ?? {type:'reply',id:key,from,text,...(room?{room}:{})};
      try { const ok=target ? await target.deliver(notice) : (deliver ? await deliver(req.from,notice) : false); if(ok!==false){ if(continuation){continuation.status='delivered';write('inbox',continuation);} msg.status='delivered';write('inbox',msg); if(legacy) peers.get(from).pending.delete(key); } } catch(e) { if(legacy) throw e; }
      return {requestId:key,status:msg.status==='delivered'?'reply-submitted':'reply-queued',...(continuation?{continuationId:continuation.id,round:continuation.round}:{})};
    }
  };
  return api;
}
