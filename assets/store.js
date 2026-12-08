/* IndexedDB mirror and transactional outbox. */
(function(global){
  'use strict';
  const TABLES=['daily_plans','projects','tasks','recurring','templates','template_groups','done_today','project_status_events','expenses','learning_items'];
  const isLocal=global.CADENCE_LOCAL_ONLY===true || global.location && (global.location.protocol==='file:' || ['localhost','127.0.0.1','[::1]'].includes(global.location.hostname));
  const DB_NAME=isLocal?'cadence-development':'cadence-local',DB_VER=7;
  let dbPromise,timer;
  const uid=()=>global.crypto.randomUUID();
  const now=()=>Date.now();
  function openDB(){
    if(dbPromise)return dbPromise;
    dbPromise=new Promise((resolve,reject)=>{
      const r=indexedDB.open(DB_NAME,DB_VER);
      r.onupgradeneeded=()=>{const idb=r.result;for(const table of TABLES)if(!idb.objectStoreNames.contains(table))idb.createObjectStore(table,{keyPath:'id'});if(!idb.objectStoreNames.contains('misc'))idb.createObjectStore('misc',{keyPath:'date'});if(!idb.objectStoreNames.contains('queue'))idb.createObjectStore('queue',{keyPath:'qid',autoIncrement:true});for(const [table,fields]of Object.entries({daily_plans:['date','project_id'],done_today:['date','plan_id','project_id'],tasks:['project_id'],templates:['group_id'],project_status_events:['project_id','effective_date'],expenses:['date'],learning_items:['added_date','completed_date']})){const os=r.transaction.objectStore(table);for(const field of fields)if(!os.indexNames.contains(field))os.createIndex(field,field,{unique:false});}
        const upgrade=r.transaction,pending=upgrade.objectStore('queue').getAll();pending.onsuccess=()=>{const keys=new Set(pending.result.map(q=>q.op==='misc'?'misc:'+q.date:q.table+':'+q.id));for(const table of [...TABLES,'misc']){const os=upgrade.objectStore(table),request=os.openCursor();request.onsuccess=event=>{const cursor=event.target.result;if(!cursor)return;const rec=cursor.value,id=table==='misc'?rec.date:rec.id,key=table+':'+id;if(id&&!keys.has(key)&&(rec.sync_status!=='synced'||(table==='misc'&&!rec.remote_id))){upgrade.objectStore('queue').add(table==='misc'?{op:'misc',date:id,version:rec.updated_at||0}:{op:'put',table,id,version:rec.updated_at||0});keys.add(key);}cursor.continue();};}};
      };
      r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result);};r.onerror=()=>reject(r.error);r.onblocked=()=>reject(new Error('请关闭其他 Cadence 页面后重试升级。'));
    });return dbPromise;
  }
  async function transaction(names,mode,work){const idb=await openDB();return new Promise((resolve,reject)=>{const tx=idb.transaction(names,mode);let result;tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('保存事务已取消'));try{work(tx,v=>{result=v;});}catch(e){tx.abort();reject(e);}});}
  const read=(table,method,key)=>transaction([table],'readonly',(tx,done)=>{tx.objectStore(table)[method](key).onsuccess=e=>done(e.target.result);});
  function schedule(){if(isLocal||!global.CadenceSync)return;clearTimeout(timer);timer=setTimeout(()=>global.CadenceSync.sync().catch(e=>console.warn('[sync]',e.message)),500);}
  function changed(){global.dispatchEvent(new Event('cadence-store-change'));schedule();}
  function validateSectionValues(table,values){
    if(table==='expenses'&&Object.prototype.hasOwnProperty.call(values,'amount_minor')&&values.amount_minor!==null&&(!Number.isSafeInteger(values.amount_minor)||values.amount_minor<0))throw new Error('支出金额必须为非负整数或空值；退款请关联原笔');
  }
  function projectPlanSnapshotStatus(status){return global.CadenceDomain?global.CadenceDomain.projectPlanSnapshotStatus(status):(['todo','doing','done'].includes(status)?status:'todo');}
  async function patchSectionFields(table,id,fields){
    const patch=Object.assign({},fields);delete patch.id;delete patch.created_at;delete patch.updated_at;delete patch.sync_status;delete patch.remote_id;delete patch.sync_conflict;
    if(table==='expenses'&&patch.payment_method==null)patch.payment_method='';
    validateSectionValues(table,patch);
    const result=await transaction([table,'queue'],'readwrite',(tx,done)=>{const os=tx.objectStore(table);os.get(id).onsuccess=e=>{const old=e.target.result;if(!old){done(null);return;}const value=Object.assign({},old,patch,{updated_at:Math.max(now(),(old.updated_at||0)+1),sync_status:'local',sync_conflict:null});os.put(value);tx.objectStore('queue').add({op:'put',table,id,version:value.updated_at,fields:Object.keys(patch)});done(value);};});if(result)changed();return result;
  }
  const parse=k=>{const [y,m,d]=k.split('-').map(Number);return new Date(y,m-1,d);};
  const key=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  const add=(k,n)=>{const d=parse(k);d.setDate(d.getDate()+n);return key(d);};
  const diff=(a,b)=>{const utc=k=>{const [y,m,d]=k.split('-').map(Number);return Date.UTC(y,m-1,d);};return Math.round((utc(b)-utc(a))/86400000);};
  function recurOcc(r,from,to){
    if(!from||!to||from>to||r.enabled===false)return [];
    const anchor=r.anchor_date||from,a=parse(anchor),interval=Math.max(1,Math.floor(Number(r.interval)||1)),out=[];
    for(let d=from;d<=to;d=add(d,1)){
      if(d<anchor)continue;
      const dt=parse(d),elapsed=diff(anchor,d);let hit=false;
      if(r.freq==='daily')hit=elapsed%interval===0;
      if(r.freq==='weekly'){const days=String(r.days||'').split(',').filter(s=>s.trim()!=='').map(Number);hit=days.includes(dt.getDay())&&Math.floor(elapsed/7)%interval===0;}
      if(r.freq==='monthly'){const last=new Date(dt.getFullYear(),dt.getMonth()+1,0).getDate();const dom=Math.min(Math.max(1,Number(r.dom)||a.getDate()),last);const months=(dt.getFullYear()-a.getFullYear())*12+dt.getMonth()-a.getMonth();hit=dt.getDate()===dom&&months%interval===0;}
      if(hit)out.push(d);
    }return out;
  }
  function classifyRecurringRules(rules,projectsById,from,to){
    const eligible=[];let skippedArchived=0,skippedUnavailable=0;
    for(const rule of rules||[]){const dates=recurOcc(rule,from,to);if(!dates.length)continue;const projectId=rule.project_id||'';if(!projectId){eligible.push({rule,dates});continue;}const project=projectsById.get(projectId);if(!project){skippedUnavailable++;continue;}if(project.archived===true){skippedArchived++;continue;}eligible.push({rule,dates});}
    return {eligible,skippedArchived,skippedUnavailable};
  }
  function inferLegacyProjectEvents(plans,projects,existingEvents,timestamp,idFactory){
    const projectById=new Map((projects||[]).filter(p=>p&&p.id).map(p=>[p.id,p]));
    const hasHistory=new Set((existingEvents||[]).map(e=>e&&e.project_id).filter(Boolean));
    const plansByProject=new Map(),events=[],warnings=[],warnedMissing=new Set();
    for(const plan of plans||[]){const projectId=plan&&plan.project_id;if(!projectId)continue;if(!projectById.has(projectId)){if(!warnedMissing.has(projectId)){warnings.push({code:'project-missing',project_id:projectId});warnedMissing.add(projectId);}continue;}if(!plansByProject.has(projectId))plansByProject.set(projectId,[]);plansByProject.get(projectId).push(plan);}
    const makeEvent=(projectId,date,status,source,sourcePlanId)=>({id:idFactory(),project_id:projectId,effective_date:String(date).slice(0,10),status,source,source_plan_id:sourcePlanId||'',created_at:timestamp,updated_at:timestamp,sync_status:'local'});
    for(const [projectId,project]of projectById){if(hasHistory.has(projectId))continue;const rows=plansByProject.get(projectId)||[],doneDate=String(project.done_date||'').slice(0,10);if(doneDate)events.push(makeEvent(projectId,doneDate,'done','legacy-import:project.done_date',''));
      const byDate=new Map();for(const plan of rows){const date=String(plan.date||'').slice(0,10);if(!date)continue;if(!byDate.has(date))byDate.set(date,[]);byDate.get(date).push(plan);}
      const ordered=[...byDate.entries()].sort((a,b)=>a[0].localeCompare(b[0]));let priorDoingDate='';
      for(const [date,dayPlans]of ordered){const doing=dayPlans.filter(p=>p.status==='doing').sort((a,b)=>String(a.id||'').localeCompare(String(b.id||'')));if(doing.length&&!priorDoingDate)priorDoingDate=date;if(priorDoingDate&&date>priorDoingDate&&dayPlans.some(p=>p.status==='todo'))warnings.push({code:'todo-after-doing-ignored',project_id:projectId,date,prior_doing_date:priorDoingDate});}
      const firstDoing=rows.filter(p=>p.status==='doing'&&p.date).sort((a,b)=>String(a.date).slice(0,10).localeCompare(String(b.date).slice(0,10))||String(a.id||'').localeCompare(String(b.id||'')))[0];
      if(firstDoing){const date=String(firstDoing.date).slice(0,10);if(doneDate&&date>=doneDate)warnings.push({code:'doing-on-or-after-done-date-ignored',project_id:projectId,date,done_date:doneDate,source_plan_id:firstDoing.id||''});else events.push(makeEvent(projectId,date,'doing','legacy-import:daily_plans',firstDoing.id));}
      const planDone=rows.find(p=>p.status==='done');if(planDone&&!doneDate)warnings.push({code:'plan-done-not-project-done',project_id:projectId,source_plan_id:planDone.id||''});
    }
    return {events,warnings};
  }
  const Store={TABLES,DB_NAME,isLocal,uid,now,recurOcc,classifyRecurringRules,inferLegacyProjectEvents,
    platformDB(){return isLocal?null:(global.__SMART_PAGE__&&global.__SMART_PAGE__.database)||null;},
    async list(table,where){
      if(where&&where.from&&where.to&&where.from>where.to)return [];
      const all=await transaction([table],'readonly',(tx,done)=>{const os=tx.objectStore(table);let source=os,range;
        if(where){const field=Object.keys(where).find(k=>where[k]!=null&&os.indexNames.contains(k));if(field){source=os.index(field);range=IDBKeyRange.only(where[field]);}
          else if(os.indexNames.contains('date')&&(where.from||where.to)){source=os.index('date');range=where.from&&where.to?IDBKeyRange.bound(where.from,where.to):where.from?IDBKeyRange.lowerBound(where.from):IDBKeyRange.upperBound(where.to);}}
        source.getAll(range).onsuccess=e=>done(e.target.result);
      });return all.filter(r=>Object.entries(where||{}).every(([k,v])=>v==null|| (k==='from'?r.date>=v:k==='to'?r.date<=v:r[k]===v))).sort((a,b)=>(a.date||'').localeCompare(b.date||'')||(a.created_at||0)-(b.created_at||0));},
    async dateKeys(table){return transaction([table],'readonly',(tx,done)=>{const keys=new Set();const os=tx.objectStore(table);if(!os.indexNames.contains('date')){os.getAll().onsuccess=e=>done(new Set(e.target.result.map(r=>r.date).filter(Boolean)));return;}const request=os.index('date').openKeyCursor(null,'nextunique');request.onsuccess=e=>{const cursor=e.target.result;if(cursor){keys.add(cursor.key);cursor.continue();}else done(keys);};});},
    get:(table,id)=>read(table,'get',id),
    async put(table,rec){
      if(['expenses','learning_items'].includes(table))validateSectionValues(table,rec);
      const id=rec.id||uid(),defaults=table==='expenses'?{payment_method:''}:(['daily_plans','templates','recurring'].includes(table)?{urgent:false}:{}),input=Object.assign({},rec);if(table==='expenses'&&input.payment_method==null)input.payment_method='';const r=await transaction([table,'queue'],'readwrite',(tx,done)=>{const os=tx.objectStore(table);os.get(id).onsuccess=e=>{const existed=!!e.target.result,old=e.target.result||{};const value=Object.assign({},defaults,old,input,{id,created_at:old.created_at||rec.created_at||now(),updated_at:Math.max(now(),(old.updated_at||0)+1),sync_status:'local',sync_conflict:null});const queue=tx.objectStore('queue'),save=()=>{os.put(value);queue.add({op:'put',table,id,version:value.updated_at});done(value);};if(table==='done_today'&&!existed&&input.sort_order==null){os.getAll().onsuccess=event=>{const sameDate=event.target.result.filter(row=>row.date===value.date),ordered=global.CadenceDomain?global.CadenceDomain.sortDoneByDateOrder(sameDate):sameDate.slice().sort((a,b)=>(a.created_at||0)-(b.created_at||0));let next=0;for(const row of ordered){if(row.sort_order!==next){const updatedAt=Math.max(now(),(row.updated_at||0)+1);os.put(Object.assign({},row,{sort_order:next,updated_at:updatedAt,sync_status:'local',sync_conflict:null}));queue.add({op:'put',table,id:row.id,version:updatedAt,fields:['sort_order']});}next++;}value.sort_order=next;save();};}else save();};});changed();return r;
    },
    async prependDailyRecord(table,rec){
      if(!['daily_plans','done_today'].includes(table)||!rec||typeof rec.date!=='string'||!rec.date)throw new Error('新增记录范围无效');
      const id=rec.id||uid(),input=Object.assign({},rec);
      const result=await transaction([table,'queue'],'readwrite',(tx,done)=>{const os=tx.objectStore(table);os.getAll().onsuccess=e=>{let minimum=0;for(const row of e.target.result)if(row.date===input.date&&Number.isFinite(row.sort_order))minimum=Math.min(minimum,row.sort_order);input.sort_order=minimum-1;os.get(id).onsuccess=event=>{const old=event.target.result||{},value=Object.assign({},old,input,{id,created_at:old.created_at||input.created_at||now(),updated_at:Math.max(now(),(old.updated_at||0)+1),sync_status:'local',sync_conflict:null});os.put(value);tx.objectStore('queue').add({op:'put',table,id,version:value.updated_at});done(value);};};});changed();return result;
    },
    async patchFields(table,id,fields){
      if(!['expenses','learning_items'].includes(table)||!fields||typeof fields!=='object'||Array.isArray(fields))throw new Error('无效的记录修改');
      const allowed=table==='learning_items'?new Set(['title','notes','url']):new Set(['date','content','amount_minor','currency','payment_method','notes','refund_of','source_refs']);
      if(Object.keys(fields).some(key=>!allowed.has(key)))throw new Error('该字段不能通过详情编辑修改');
      return patchSectionFields(table,id,fields);
    },
    async reorderPlans(date,orderedIds){return reorderScoped('daily_plans','date',date,orderedIds);},
    async reorderTemplates(groupId,orderedIds){return reorderScoped('templates','group_id',groupId,orderedIds);},
    async reorderDone(date,orderedIds){return reorderScoped('done_today','date',date,orderedIds);},
    async setLearningCompleted(id,completedDate){
      const row=await this.get('learning_items',id);if(!row)throw new Error('待办词条不存在');
      if(completedDate){const valid=typeof completedDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(completedDate)&&key(parse(completedDate))===completedDate;if(!valid)throw new Error('完成日期无效');if(completedDate<row.added_date)throw new Error('完成日期不能早于添加日期');const today=key(new Date());if(completedDate>today)throw new Error('不能把未来日期标为已完成');}
      return patchSectionFields('learning_items',id,{completed_date:completedDate||''});
    },
    async continuePlanToDate(sourceId,targetDate){
      const validDate=typeof targetDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(targetDate)&&key(parse(targetDate))===targetDate;
      if(!validDate)return {created:false,id:null,reason:'invalid-target-date'};
      const result=await transaction(['daily_plans','projects','project_status_events','queue'],'readwrite',(tx,done)=>{
        const plans=tx.objectStore('daily_plans');
        plans.getAll().onsuccess=event=>{
          const rows=event.target.result,source=rows.find(plan=>plan.id===sourceId);
          if(!source){done({created:false,id:null,reason:'source-missing'});return;}
          const continuationKey='continuation:'+source.id+':'+targetDate;
          const existing=rows.find(plan=>plan.recurring_key===continuationKey);
          if(existing){done({created:false,id:existing.id,reason:'already-continued'});return;}
          if(source.date===targetDate){done({created:false,id:source.id,reason:'same-date'});return;}
          if(global.CadenceDomain&&global.CadenceDomain.planCompleted(source)){done({created:false,id:source.id,reason:'already-completed'});return;}
          if(source.date>=targetDate){done({created:false,id:source.id,reason:'not-earlier-date'});return;}

          const create=status=>{
            const time=now(),plan={id:uid(),date:targetDate,category:source.category||'',content:source.content||'',status,completion_note:'',day_completion:'open',project_id:source.project_id||'',urgent:source.urgent===true,recurring_key:continuationKey,created_at:time,updated_at:time,sync_status:'local'};
            plans.put(plan);tx.objectStore('queue').add({op:'put',table:'daily_plans',id:plan.id,version:plan.updated_at});done({created:true,id:plan.id,reason:null});
          };
          if(!source.project_id){create('todo');return;}
          tx.objectStore('projects').get(source.project_id).onsuccess=projectEvent=>{
            const project=projectEvent.target.result;
            if(!project){done({created:false,id:source.id,reason:'project-unavailable'});return;}
            if(project.archived===true){done({created:false,id:source.id,reason:'project-archived'});return;}
            const eventStore=tx.objectStore('project_status_events');
            const request=eventStore.indexNames.contains('project_id')?eventStore.index('project_id').getAll(global.IDBKeyRange.only(source.project_id)):eventStore.getAll();
            request.onsuccess=eventsEvent=>{
              const events=eventsEvent.target.result.filter(item=>item.project_id===source.project_id);
              const status=global.CadenceDomain?global.CadenceDomain.projectStatus(source.project_id,targetDate,events).status:'todo';
              create(projectPlanSnapshotStatus(status));
            };
          };
        };
      });
      if(result.created)changed();
      return result;
    },
    async putRaw(table,rec){return transaction([table],'readwrite',(tx,done)=>{tx.objectStore(table).put(rec);done(rec);});},
    async removeRaw(table,id){return transaction([table],'readwrite',tx=>tx.objectStore(table).delete(id));},
    async remove(table,id){const removed=await transaction([table,'queue'],'readwrite',(tx,done)=>{const os=tx.objectStore(table);os.get(id).onsuccess=e=>{const old=e.target.result;if(!old){done(null);return;}os.delete(id);tx.objectStore('queue').add({op:'del',table,id,remote_id:old.remote_id||null});done(old);};});changed();return removed;},
    async restoreDeleted(table,snapshot){
      if(!['daily_plans','done_today','expenses','learning_items'].includes(table)||!snapshot||!snapshot.id)throw new Error('无效的撤销记录');
      const restored=await transaction([table,'queue'],'readwrite',(tx,done)=>{const os=tx.objectStore(table);os.get(snapshot.id).onsuccess=e=>{if(e.target.result){done(e.target.result);return;}const value=Object.assign({},snapshot,{remote_id:null,updated_at:Math.max(now(),(snapshot.updated_at||0)+1),sync_status:'local',sync_conflict:null});os.put(value);tx.objectStore('queue').add({op:'put',table,id:value.id,version:value.updated_at});done(value);};});changed();return restored;
    },
    async getMisc(date){const row=await read('misc','get',date);if(!row)return row;row.annotations=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.validate(row.annotations||[]):(row.annotations||[]);return row;},
    async putMisc(date,md,meta,attachments,annotations){const r=await transaction(['misc','queue'],'readwrite',(tx,done)=>{const os=tx.objectStore('misc');os.get(date).onsuccess=e=>{const old=e.target.result||{};const keepAnnotations=annotations===undefined?(old.annotations||[]):annotations;const normalized=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.validate(keepAnnotations):keepAnnotations;const r=Object.assign({},old,meta||{},{date,md,annotations:normalized,updated_at:Math.max(now(),(old.updated_at||0)+1),id:date,sync_status:'local',sync_conflict:null,attachments:(Array.isArray(attachments)?attachments:(old.attachments||[])).map(a=>{const cached=(old.attachments||[]).find(p=>(a.local_id&&p.local_id===a.local_id)||(a.attachmentId&&p.attachmentId===a.attachmentId)||(!a.local_id&&!a.attachmentId&&p.name===a.name&&p.data===a.data));return Object.assign({},cached||{},a,{local_id:a.local_id||cached&&cached.local_id||uid()});})});os.put(r);tx.objectStore('queue').add({op:'misc',date,version:r.updated_at});done(r);};});changed();return r;},
    async putMiscAnnotations(date,annotations){const normalized=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.validate(annotations):annotations;const result=await transaction(['misc','queue'],'readwrite',(tx,done)=>{const os=tx.objectStore('misc');os.get(date).onsuccess=e=>{const old=e.target.result||{},value=Object.assign({},old,{date,id:date,md:old.md||'',attachments:old.attachments||[],annotations:normalized,updated_at:Math.max(now(),(old.updated_at||0)+1),sync_status:'local',sync_conflict:null});os.put(value);tx.objectStore('queue').add({op:'misc',date,version:value.updated_at});done(value);};});changed();return result;},
    async prepareMisc(date){return transaction(['misc'],'readwrite',(tx,done)=>{const os=tx.objectStore('misc');os.get(date).onsuccess=e=>{const rec=e.target.result;if(!rec){done(null);return;}const value=Object.assign({},rec,{id:date,annotations:global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.validate(rec.annotations||[]):(rec.annotations||[]),attachments:(rec.attachments||[]).map(a=>Object.assign({},a,{local_id:a.local_id||uid()}))});os.put(value);done(value);};});},
    async completeAttachment(date,source,reference){await transaction(['misc'],'readwrite',tx=>{const os=tx.objectStore('misc');os.get(date).onsuccess=e=>{const rec=e.target.result;if(!rec)return;rec.attachments=(rec.attachments||[]).map(a=>a.local_id===source.local_id&&a.data===source.data?Object.assign({},a,reference):a);os.put(rec);};});},
    async completeMisc(sent,rid,qids,expectedVersion,annotationOnly){await transaction(['misc','queue'],'readwrite',tx=>{const os=tx.objectStore('misc');os.get(sent.date).onsuccess=e=>{const latest=e.target.result;if(latest){const value=Object.assign({},latest,{remote_id:rid,sync_conflict:null});if(annotationOnly){const unchanged=latest.updated_at===expectedVersion;if(unchanged){const anchorText=sent.annotation_anchor_md||sent.md||'',annotations=anchorText===latest.md?(sent.annotations||[]):(global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.rebase(sent.annotations||[],anchorText,latest.md||''):(sent.annotations||[]));value.annotations=annotations;value.updated_at=sent.updated_at;value.annotation_sync_repaired=true;value.sync_status='synced';delete value.annotation_repair_base_ids;}else value.sync_status='local';}else{const safeAdvance=sent.updated_at>=latest.updated_at,verified=safeAdvance||JSON.stringify(latest.annotations||[])===JSON.stringify(sent.annotations||[]);value.annotation_sync_repaired=verified?true:!!latest.annotation_sync_repaired;value.sync_status=safeAdvance?'synced':'local';if(safeAdvance){value.annotations=sent.annotations||[];value.updated_at=sent.updated_at;}delete value.annotation_repair_base_ids;}os.put(value);}for(const id of [].concat(qids))tx.objectStore('queue').delete(id);};});},
    async applyRemoteMisc(remote){let queuedRepairs=0;await transaction(['misc','queue'],'readwrite',tx=>{const os=tx.objectStore('misc');const queue=tx.objectStore('queue');queue.getAll().onsuccess=e=>{const pending=new Set(e.target.result.filter(q=>q.op==='misc').map(q=>q.date));const dates=new Set(remote.map(rec=>rec.date));const cursor=os.openCursor();cursor.onsuccess=event=>{const row=event.target.result;if(!row)return;const local=row.value;if(local.remote_id&&local.sync_status==='synced'&&!pending.has(local.date)&&!dates.has(local.date))row.delete();row.continue();};for(const rec of remote){if(pending.has(rec.date))continue;os.get(rec.date).onsuccess=event=>{const old=event.target.result;if(old&&(old.updated_at||0)>(rec.updated_at||0))return;const attachments=(rec.attachments||[]).map(a=>{const cached=old&&(old.attachments||[]).find(p=>p.attachmentId===a.attachmentId);return Object.assign({},cached||{},a,{local_id:cached&&cached.local_id||uid()});});let annotations=rec.annotations||[],repaired=rec.annotations!==undefined||!!(old&&old.annotation_sync_repaired),needsRepair=false;
        let updatedAt=rec.updated_at||0,repairBaseIds=old&&old.annotation_repair_base_ids;if(old&&!old.annotation_sync_repaired){const local=old.annotations||[],base=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.rebase(local,old.md||'',rec.md||''):local,merged=new Map(base.map(a=>[a.id,a]));for(const a of rec.annotations||[])merged.set(a.id,a);annotations=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.resolveOverlaps([...merged.values()]):[...merged.values()];const canonicalRemote=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.resolveOverlaps(rec.annotations||[]):(rec.annotations||[]);const differs=JSON.stringify(annotations)!==JSON.stringify(canonicalRemote);if(differs){repaired=false;needsRepair=true;repairBaseIds=rec.annotations===undefined?[]:canonicalRemote.map(a=>a.id);updatedAt=Math.max(rec.updated_at||0,old.updated_at||0)+1;queuedRepairs++;queue.add({op:'misc',date:rec.date,version:updatedAt,fields:['annotations_json']});}else if(rec.annotations!==undefined)repaired=true;}
        if(rec.annotations===undefined&&(!old||old.annotation_sync_repaired))annotations=old&&old.annotations||[];
        const value=Object.assign({},rec,{updated_at:updatedAt,annotations:global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.validate(annotations):annotations,annotation_sync_repaired:repaired,attachments,sync_status:needsRepair?'local':'synced',sync_conflict:null});if(repairBaseIds!==undefined)value.annotation_repair_base_ids=repairBaseIds;os.put(value);};}};});if(queuedRepairs)changed();},
    drainQueue:()=>read('queue','getAll'),
    ack:qid=>transaction(['queue'],'readwrite',tx=>{for(const id of [].concat(qid))tx.objectStore('queue').delete(id);}),
    async completePut(table,sent,rid,qid){await transaction([table,'queue'],'readwrite',tx=>{const os=tx.objectStore(table);os.get(sent.id).onsuccess=e=>{const latest=e.target.result;if(latest){os.put(Object.assign({},latest,{remote_id:rid,sync_status:latest.updated_at===sent.updated_at?'synced':'local'}));}for(const id of [].concat(qid))tx.objectStore('queue').delete(id);};});},
    async markConflict(table,id,remote){await transaction([table],'readwrite',tx=>{const os=tx.objectStore(table);os.get(id).onsuccess=e=>{const local=e.target.result;if(local&&(remote.updated_at||0)>(local.updated_at||0))os.put(Object.assign({},local,{sync_status:'conflict',sync_conflict:{local_version:local.updated_at,remote}}));};});global.dispatchEvent(new Event('cadence-store-change'));},
    async listConflicts(queue){const pending=queue||await this.drainQueue(),keys=new Map();for(const q of pending)if(q.op==='put')keys.set(q.table+':'+q.id,q);else if(q.op==='misc')keys.set('misc:'+q.date,{table:'misc',id:q.date});const rows=await Promise.all([...keys.values()].map(async q=>{const local=await this.get(q.table,q.id);return local&&local.sync_conflict?{table:q.table,local,remote:local.sync_conflict.remote}:null;}));return rows.filter(Boolean);},
    async resolveConflict(table,id,choice,expected){
      if(!['local','remote'].includes(choice))throw new Error('请选择保留的版本');
      await transaction([table,'queue'],'readwrite',tx=>{const os=tx.objectStore(table),queue=tx.objectStore('queue');os.get(id).onsuccess=e=>{const local=e.target.result,conflict=local&&local.sync_conflict;if(!conflict||local.updated_at!==expected){tx.abort();return;}
        queue.getAll().onsuccess=event=>{if(event.target.result.some(q=>q.table===table&&q.id===id&&q.op==='del')){tx.abort();return;}
          const pending=event.target.result.filter(q=>q.table===table&&q.id===id&&q.op==='put');
          for(const q of event.target.result)if((q.table===table&&q.id===id&&q.op==='put')||(table==='misc'&&q.op==='misc'&&q.date===id))queue.delete(q.qid);
          if(choice==='remote'){const remote=Object.assign({},conflict.remote);if(table==='misc'&&remote.annotations===undefined)remote.annotations=local.annotations||[];os.put(Object.assign(remote,{sync_status:'synced',sync_conflict:null}));}
          else{
          const onlyFieldPatches=pending.length>0&&pending.every(q=>Array.isArray(q.fields));
          const partial=onlyFieldPatches&&(['expenses','learning_items'].includes(table)||(['daily_plans','templates','done_today'].includes(table)&&pending.some(q=>(q.fields||[]).includes('sort_order'))));
            const fields=partial?[...new Set(pending.flatMap(q=>q.fields||[]))]:null;
            const value=partial?Object.assign({},conflict.remote,...fields.map(field=>({[field]:local[field]})),{updated_at:Math.max(now(),local.updated_at+1,(conflict.remote.updated_at||0)+1),sync_status:'local',sync_conflict:null}):Object.assign({},local,{updated_at:Math.max(now(),local.updated_at+1,(conflict.remote.updated_at||0)+1),sync_status:'local',sync_conflict:null});
            os.put(value);queue.add(table==='misc'?{op:'misc',date:id,version:value.updated_at}:{op:'put',table,id,version:value.updated_at,...(fields?{fields}: {})});
          }
        };};});changed();
    },
    async applyRemote(table,remote){return transaction([table,'queue'],'readwrite',(tx,done)=>{const os=tx.objectStore(table);const queue=tx.objectStore('queue').getAll();queue.onsuccess=()=>{const pending=new Set(queue.result.filter(q=>q.table===table).map(q=>q.id));const get=os.getAll();get.onsuccess=()=>{const locals=new Map(get.result.map(r=>[r.id,r])),ids=new Set(remote.map(r=>r.id));for(const r of get.result)if(!pending.has(r.id)&&r.sync_status==='synced'&&r.remote_id&&!ids.has(r.id))os.delete(r.id);for(const r of remote){if(pending.has(r.id))continue;const old=locals.get(r.id);if(!old||(r.updated_at||0)>=(old.updated_at||0))os.put(Object.assign({},r,{sync_status:'synced'}));}done(remote.length);};};});},
    async generateRecurring(from,to){return (await this.generateRecurringDetailed(from,to)).made;},
    async generateRecurringDetailed(from,to){const rules=await this.list('recurring'),eventsByProject=new Map(),projectsById=new Map();for(const r of rules)if(r.project_id&&!projectsById.has(r.project_id))projectsById.set(r.project_id,await this.get('projects',r.project_id));const eligibility=classifyRecurringRules(rules,projectsById,from,to);for(const item of eligibility.eligible){const r=item.rule;if(r.project_id&&!eventsByProject.has(r.project_id))eventsByProject.set(r.project_id,await this.list('project_status_events',{project_id:r.project_id}));}let made=0;await transaction(['daily_plans','queue'],'readwrite',tx=>{const os=tx.objectStore('daily_plans');os.getAll().onsuccess=e=>{const keys=new Set(e.target.result.map(p=>p.recurring_key).filter(Boolean));for(const item of eligibility.eligible){const r=item.rule;for(const date of item.dates){const rk=r.id+'|'+date;if(keys.has(rk))continue;const content=global.CadenceDomain?global.CadenceDomain.taskText(r,projectsById.get(r.project_id)):([r.category,r.content].filter(Boolean).join('：'));if(!r.project_id&&!content)continue;const status=r.project_id?projectPlanSnapshotStatus(global.CadenceDomain?global.CadenceDomain.projectStatus(r.project_id,date,eventsByProject.get(r.project_id)||[]).status:'todo'):(r.status||'todo'),time=now(),p={id:uid(),date,category:'',content,status,completion_note:'',day_completion:'open',project_id:r.project_id||'',urgent:r.urgent===true,recurring_key:rk,created_at:time,updated_at:time,sync_status:'local'};os.put(p);tx.objectStore('queue').add({op:'put',table:'daily_plans',id:p.id,version:time});keys.add(rk);made++;}}};});if(made)changed();return {made,skippedArchived:eligibility.skippedArchived,skippedUnavailable:eligibility.skippedUnavailable};},
    prepareImport(data){
      if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('无效的备份文件');
      if(data.schema_version!=null&&![1,2,3,4,5,6,7,8,9,10,11].includes(data.schema_version))throw new Error('不支持这个备份版本');
      const dateOK=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&key(parse(v))===v;
      const tables={};let total=0;
      for(const t of [...TABLES,'misc']){if(data[t]===undefined)continue;if(!Array.isArray(data[t]))throw new Error(t+' 应为数组');
        const seen=new Set();tables[t]=data[t].map(row=>{if(!row||typeof row!=='object')throw new Error(t+' 含无效记录');const id=t==='misc'?row.date:row.id;if(typeof id!=='string'||!/^[-A-Za-z0-9_:]{1,128}$/.test(id)||seen.has(id))throw new Error(t+' 标识无效或重复');seen.add(id);
          const fields=t==='misc'?{date:'date',md:'text',created_at:'number',updated_at:'number'}:global.CadenceSync.FIELDS[t];const clean={};
          for(const [name,type]of Object.entries(fields)){if(name==='sync_status'||row[name]===undefined)continue;let value=row[name];if(t==='expenses'&&name==='payment_method'&&value==null)value='';if(t==='recurring'&&name==='dom'){if(value==='')continue;if(typeof value==='string'&&/^\d+$/.test(value))value=Number(value);}const nullable=(t==='expenses'&&name==='amount_minor'&&value===null)||(t==='learning_items'&&name==='completed_date'&&value===null)||(t==='projects'&&name==='added_date'&&value===null)||(['daily_plans','templates','done_today'].includes(t)&&name==='sort_order'&&value===null);if(nullable){clean[name]=null;continue;}if(type==='date'&&value!==''&&!dateOK(value))throw new Error(t+'.'+name+' 日期无效');if(type==='number'&&(typeof value!=='number'||!Number.isFinite(value)))throw new Error(t+'.'+name+' 数字无效');if(type==='checkbox'&&typeof value!=='boolean')throw new Error(t+'.'+name+' 应为布尔值');if(['text','select','date'].includes(type)&&typeof value!=='string')throw new Error(t+'.'+name+' 应为文本');clean[name]=value;}
          if(['daily_plans','done_today','misc','expenses'].includes(t)&&!dateOK(clean.date))throw new Error(t+' 缺少有效日期');if(t==='learning_items'&&!dateOK(clean.added_date))throw new Error(t+' 缺少有效添加日期');if(t==='expenses'&&clean.amount_minor!=null&&(!Number.isSafeInteger(clean.amount_minor)||clean.amount_minor<0))throw new Error(t+'.amount_minor 必须为非负安全整数');if(t==='learning_items'&&clean.completed_date&&(!dateOK(clean.completed_date)||clean.completed_date<clean.added_date))throw new Error(t+'.completed_date 日期无效');
          if(['daily_plans','templates','recurring'].includes(t)&&clean.urgent===undefined)clean.urgent=false;if(t==='expenses'&&clean.payment_method===undefined)clean.payment_method='';if(clean.day_completion&&!['done','open'].includes(clean.day_completion))throw new Error('未知当日完成标记');if(clean.status&&!(t==='project_status_events'?['todo','doing','done','paused']:['todo','doing','done','overdue']).includes(clean.status))throw new Error(t==='project_status_events'?'未知项目状态':'未知计划状态');if(t==='project_status_events'&&(!clean.project_id||!clean.effective_date||!clean.status))throw new Error('项目状态事件缺少项目、日期或状态');if(clean.freq&&!['daily','weekly','monthly'].includes(clean.freq))throw new Error('未知周期频率');
          if(t==='misc'){if(row.attachments!=null&&!Array.isArray(row.attachments))throw new Error('附件列表无效');clean.attachments=(row.attachments||[]).map(a=>{if(!a||typeof a.name!=='string'||(!a.attachmentId&&(typeof a.data!=='string'||!/^data:image\/(png|jpeg|gif|webp|bmp);base64,/i.test(a.data))))throw new Error('附件格式无效');const item={name:a.name,mime:String(a.mime||a.fileType||'')};if(a.data)item.data=a.data;if(typeof a.refId==='string'){if(!/^[A-Za-z0-9_-]{1,128}$/.test(a.refId))throw new Error('附件引用标识无效');item.refId=a.refId;}if(typeof a.attachmentId==='string')for(const k of ['attachmentId','fileType','fileSize','mediaType','width','height'])if(a[k]!==undefined)item[k]=a[k];return item;});if(row.annotations!==undefined)clean.annotations=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.safeImport(row.annotations):row.annotations;}
          return clean;
        });total+=tables[t].length;
      }if(!Object.keys(tables).length)throw new Error('未找到 Cadence 数据表');return {tables,total,schema_version:data.schema_version==null?null:data.schema_version};
    },
    async importData(prepared){
      if(!isLocal)throw new Error('当前版本仅支持在本地开发环境导入');
      const tables=Object.assign({},prepared.tables);let inferredEvents=0,legacyWarnings=[];const hasExplicitEvents=Object.prototype.hasOwnProperty.call(tables,'project_status_events')||(prepared.schema_version||0)>=4;const hasLegacyProjectData=Object.prototype.hasOwnProperty.call(tables,'daily_plans')||Object.prototype.hasOwnProperty.call(tables,'projects');
      if(!hasExplicitEvents&&hasLegacyProjectData){const [localPlans,localProjects,localEvents]=await Promise.all([this.list('daily_plans'),this.list('projects'),this.list('project_status_events')]);const effective=(current,incoming)=>{const map=new Map((current||[]).map(row=>[row.id,row]));for(const row of incoming||[]){const old=map.get(row.id);if(!old||(old.updated_at||0)<(row.updated_at||0))map.set(row.id,row);}return [...map.values()];};const inferred=inferLegacyProjectEvents(effective(localPlans,tables.daily_plans),effective(localProjects,tables.projects),localEvents,now(),()=>uid());inferredEvents=inferred.events.length;legacyWarnings=inferred.warnings;if(inferredEvents)tables.project_status_events=inferred.events;}
      const names=Object.keys(tables);let added=0,updated=0,skipped=0;
      await transaction([...names,'queue'],'readwrite',tx=>{for(const t of names){const os=tx.objectStore(t);for(const rec of tables[t]){const id=t==='misc'?rec.date:rec.id;os.get(id).onsuccess=e=>{const old=e.target.result;if(old&&(old.updated_at||0)>=(rec.updated_at||0)){skipped++;return;}const value=Object.assign({},rec,{created_at:old&&old.created_at||rec.created_at||now(),updated_at:Math.max(now(),(old&&old.updated_at||0)+1),sync_status:'local'});if(t==='misc'&&rec.annotations===undefined)value.annotations=old&&old.annotations||[];if(old&&old.remote_id)value.remote_id=old.remote_id;os.put(value);tx.objectStore('queue').add(t==='misc'?{op:'misc',date:id,version:value.updated_at}:{op:'put',table:t,id,version:value.updated_at});if(old)updated++;else added++;};}}});changed();return {added,updated,skipped,inferredEvents,legacyWarnings};
    },
    async exportAll(){const data={schema_version:11,exported_at:now()};for(const t of [...TABLES,'misc']){data[t]=await this.list(t);if(t==='misc')data[t]=data[t].map(row=>Object.assign({},row,{annotations:global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.validate(row.annotations||[]):(row.annotations||[])}));}return data;}
  };global.CadenceStore=Store;
  async function reorderScoped(table,scopeField,scope,orderedIds){
    if(typeof scope!=='string'||!scope.trim())throw new Error('排序范围无效');
    if(!Array.isArray(orderedIds)||orderedIds.some(id=>typeof id!=='string'||!id)||new Set(orderedIds).size!==orderedIds.length)throw new Error('排序记录标识无效或重复');
    let validationError=null;const result=[];
    try{await transaction([table,'queue'],'readwrite',tx=>{const os=tx.objectStore(table);os.getAll().onsuccess=e=>{
      const scoped=e.target.result.filter(row=>row[scopeField]===scope),currentIds=new Set(scoped.map(row=>row.id));
      if(currentIds.size!==orderedIds.length||orderedIds.some(id=>!currentIds.has(id))){validationError=new Error('排序记录必须完整匹配当前范围');tx.abort();return;}
      const byId=new Map(scoped.map(row=>[row.id,row]));
      for(let index=0;index<orderedIds.length;index++){const id=orderedIds[index],old=byId.get(id),updatedAt=Math.max(now(),(old.updated_at||0)+1),value=Object.assign({},old,{sort_order:index,updated_at:updatedAt,sync_status:'local',sync_conflict:null});os.put(value);tx.objectStore('queue').add({op:'put',table,id,version:updatedAt,fields:['sort_order']});result.push(value);}
    };});}catch(error){throw validationError||error;}
    changed();return orderedIds.map(id=>result.find(row=>row.id===id));
  }
})(window);
