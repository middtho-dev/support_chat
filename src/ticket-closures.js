'use strict';

// Telegram won't accept another send until the recipient's situation changes.
// Never expose raw transport errors (they may contain request URLs) in the UI.
function closureFailure(error) {
 const body=error?.response?.body;
 const message=String(body?.description||error?.message||error);
 if (/bot (?:was |is )?blocked by (?:the )?user|user (?:is )?deactivated|chat not found|bot can.t initiate conversation with a user/i.test(message))
  return {blocked:true,reason:'Telegram не принимает сообщения для этого клиента. Проверьте доступность чата перед повтором.'};
 if (Number(body?.error_code)===403 || /403\s*:?\s*Forbidden/i.test(message))
  return {blocked:true,reason:'Telegram запретил отправку. Проверьте права бота перед повтором.'};
 const seconds=Number(body?.parameters?.retry_after||message.match(/retry after\s+(\d+)/i)?.[1]);
 return {blocked:false,reason:'Telegram не подтвердил уведомление. Повтор запланирован.',delay:Number.isFinite(seconds)&&seconds>0?Math.ceil(seconds)*1000:0};
}

function installTicketClosures(sql){
 sql.exec(`CREATE TABLE IF NOT EXISTS ticket_closure_delivery (
  ticket_id TEXT PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,extra_ids TEXT NOT NULL DEFAULT '[]',state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,next_retry_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,last_error TEXT,created_at INTEGER NOT NULL,last_attempt_at INTEGER
 ); CREATE INDEX IF NOT EXISTS idx_closure_delivery_due ON ticket_closure_delivery(state,next_retry_at);`);
 if(!sql.prepare('PRAGMA table_info(ticket_closure_delivery)').all().some(c=>c.name==='last_attempt_at'))
  sql.exec('ALTER TABLE ticket_closure_delivery ADD COLUMN last_attempt_at INTEGER');
 // Stop previously persisted permanent failures before the first queue tick.
 const block=sql.prepare("UPDATE ticket_closure_delivery SET state='blocked',last_error=?,next_retry_at=0,lease_until=0 WHERE ticket_id=? AND state='pending'");
 sql.transaction(()=>{
  for(const row of sql.prepare("SELECT ticket_id,last_error FROM ticket_closure_delivery WHERE state='pending' AND last_error IS NOT NULL AND lease_until<=?").all(Date.now())){
   const failure=closureFailure(row.last_error);
   if(failure.blocked)block.run(failure.reason,row.ticket_id);
  }
 })();
}

// A later ticket, even if already closed, owns the most recent control message.
// Use insertion order to disambiguate tickets opened in the same second.
const currentClosure=`t.status='closed' AND (t.source!='telegram' OR
 (t.telegram_customer_id IS NOT NULL AND t.telegram_customer_chat_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM tickets newer WHERE newer.source='telegram' AND newer.telegram_customer_id=t.telegram_customer_id
    AND newer.id!=t.id AND (newer.status='open' OR newer.rowid>t.rowid))))`;

function createTicketClosures(sql,{clock=Date.now}={}){
 const get=id=>sql.prepare('SELECT * FROM ticket_closure_delivery WHERE ticket_id=?').get(id);
 const enqueue=sql.transaction((ticket,reason,ids)=>{
  const row=get(ticket.id);if(row)return row;
  sql.prepare('INSERT INTO ticket_closure_delivery(ticket_id,reason,extra_ids,created_at) VALUES (?,?,?,?)').run(ticket.id,reason,JSON.stringify(ids||[]),clock());return get(ticket.id);
 });
 const claim=sql.transaction(id=>{
  const row=get(id);if(!row||row.state!=='pending'||row.next_retry_at>clock()||row.lease_until>clock())return null;
  const lease=clock()+120000;
  sql.prepare('UPDATE ticket_closure_delivery SET lease_until=? WHERE ticket_id=?').run(lease,id);
  return {...row,lease_until:lease};
 });
 return {get,enqueue,pending:id=>get(id)?.state==='pending',
  async process(apply,{ticketId=null}={}){
   const rows=ticketId?[{ticket_id:ticketId}]:sql.prepare("SELECT ticket_id FROM ticket_closure_delivery WHERE state='pending' AND next_retry_at<=? AND lease_until<=? ORDER BY created_at LIMIT 20").all(clock(),clock());
   let completed=0;
   for(const item of rows){const row=claim(item.ticket_id);if(!row)continue;
    try{
     const result=await apply(row);
     const state=result==='superseded'?'superseded':result===false?'pending':'done';
     sql.prepare("UPDATE ticket_closure_delivery SET state=?,lease_until=0,next_retry_at=?,last_error=NULL WHERE ticket_id=? AND lease_until=? AND state='pending'").run(state,clock()+5000,row.ticket_id,row.lease_until);
     if(state!=='pending')completed++;
    }catch(error){
     const failure=closureFailure(error);
     const retry=Math.max(failure.delay||0,Math.min(900000,15000*2**Math.min(row.attempts,6)));
     sql.prepare(`UPDATE ticket_closure_delivery SET state=?,attempts=attempts+1,next_retry_at=?,lease_until=0,last_error=?,last_attempt_at=?
       WHERE ticket_id=? AND lease_until=? AND state='pending'`).run(failure.blocked?'blocked':'pending',failure.blocked?0:clock()+retry,failure.reason,clock(),row.ticket_id,row.lease_until);
    }
   }
   return completed;
  },
  diagnostics(){return sql.prepare(`SELECT COUNT(*) FILTER (WHERE state='pending') pending,
   COUNT(*) FILTER (WHERE state='blocked') blocked,
   COUNT(*) FILTER (WHERE state='blocked' OR last_error IS NOT NULL) failed
   FROM ticket_closure_delivery WHERE state IN ('pending','blocked')`).get();}
 };
}
module.exports={installTicketClosures,createTicketClosures,currentClosure};
