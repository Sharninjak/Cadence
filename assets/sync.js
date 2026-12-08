/*
 * Cadence · sync.js
 * 同步层：本地 IndexedDB 镜像 ⇄ 资料库 database 真源。
 * 真实 SDK：window.__SMART_PAGE__.database.{query,addRecord,updateRecord,deleteRecord,getSchema}
 * 写入值是 map<字段名, {type:值}> oneof；记录含系统主键 _id。
 * LWW：不同 id 并集，同 id 取 updated_at 最大（B3）。离线写入队列，联网 flush。
 */
(function (global) {
  "use strict";
  const Store = global.CadenceStore;
  const Rec = global.CadenceReconcile || { reconcile: null };

  // 资料库 databaseId（由 create_database.py 输出；部署前注入真实值）
  const TABLE_DBID = {
    daily_plans: "",
    projects: "",
    tasks: "",
    recurring: "",
    templates: "",
    template_groups: "",
    done_today: "",
    daily_misc: "",
    project_status_events: "",
    expenses: "",
    learning_items: "",
  };

  // 各表字段 → 类型（与 SCHEMA.md / 建表配置一致）。remote_id 为本地私有，不入表。
  const FIELDS = {
    daily_misc: { id:"text",date:"date",md:"text",attachments:"attachment",annotations_json:"text",created_at:"number",updated_at:"number",sync_status:"select" },
    done_today: { id: "text", date: "date", content: "text", plan_id: "text", plan_title: "text", category: "text", project_id: "text", sort_order: "number", created_at: "number", updated_at: "number", sync_status: "select" },
    daily_plans: { id: "text", date: "date", category: "text", content: "text", status: "select", completion_note: "text", day_completion: "text", project_id: "text", recurring_key: "text", urgent: "checkbox", sort_order: "number", created_at: "number", updated_at: "number", sync_status: "select" },
    projects: { id: "text", name: "text", start_date: "date", due_date: "date", done_date: "date", added_date: "date", progress: "number", notes: "text", archived: "checkbox", created_at: "number", updated_at: "number", sync_status: "select" },
    tasks: { id: "text", project_id: "text", title: "text", start_date: "date", due_date: "date", done_date: "date", progress: "number", notes: "text", order: "number", created_at: "number", updated_at: "number", sync_status: "select" },
    recurring: { id: "text", freq: "select", interval: "number", days: "text", dom: "number", category: "text", content: "text", status: "select", project_id: "text", anchor_date: "date", enabled: "checkbox", urgent: "checkbox", created_at: "number", updated_at: "number", sync_status: "select" },
    templates: { id: "text", group_id: "text", category: "text", content: "text", project_id: "text", order: "number", sort_order: "number", urgent: "checkbox", created_at: "number", updated_at: "number", sync_status: "select" },
    template_groups: { id: "text", name: "text", order: "number", created_at: "number", updated_at: "number", sync_status: "select" },
    project_status_events: { id: "text", project_id: "text", effective_date: "date", status: "select", source: "text", source_plan_id: "text", created_at: "number", updated_at: "number", sync_status: "select" },
    expenses: { id: "text", date: "date", content: "text", amount_minor: "number", currency: "text", payment_method: "text", notes: "text", refund_of: "text", source_refs: "text", created_at: "number", updated_at: "number", sync_status: "select" },
    learning_items: { id: "text", title: "text", added_date: "date", completed_date: "date", notes: "text", url: "text", created_at: "number", updated_at: "number", sync_status: "select" },
  };

  const STATUS_OPTS = ["todo", "doing", "done", "overdue"];

  function toProps(rec, table, selectedFields) {
    const props = {}; const f = FIELDS[table];
    const keys = selectedFields ? [...new Set([...selectedFields, 'updated_at', 'sync_status'])] : Object.keys(f);
    for (const k of keys) {
      if (!f[k]) continue;
      let v = rec[k];
      if (v === undefined || (v === null && !['date','number'].includes(f[k])) || (v === "" && f[k] !== "text" && f[k] !== "date")) continue;
      if (f[k] === "attachment") props[k]={attachment:(v||[]).map(global.CadenceAttachments.reference)};
      else if (f[k] === "text") props[k] = { text: String(v) };
      else if (f[k] === "number") props[k] = { number: v == null ? null : Number(v) };
      else if (f[k] === "select") props[k] = { select: String(v) };
      else if (f[k] === "date") props[k] = { date: v == null || v === "" ? "" : String(v).slice(0, 10) };
      else if (f[k] === "checkbox") props[k] = { checkbox: Boolean(v) };
    }
    if(table==='daily_misc'&&(!selectedFields||selectedFields.includes('annotations_json')))props.annotations_json={text:JSON.stringify(global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.validate(rec.annotations||[]):(rec.annotations||[]))};
    return props;
  }

  function fromRow(row, table) {
    const o = {}; const f = FIELDS[table];
    for (const k in f) {
      const v = row[k];
      if (v === undefined || v === null) { if(table==='expenses'&&k==='amount_minor')o[k]=null; else if(table==='expenses'&&k==='payment_method')o[k]=''; else if(['daily_plans','recurring','templates'].includes(table)&&k==='urgent')o[k]=false; continue; }
      if (f[k] === "attachment") { if(!Array.isArray(v))throw new Error("云端附件字段格式无效");o[k]=v.map(global.CadenceAttachments.reference); }
      else if (f[k] === "number") o[k] = Number(v);
      else if (f[k] === "checkbox") o[k] = Boolean(v);
      else if (f[k] === "date") o[k] = String(v).slice(0, 10); // 远端返回 ISO，统一截到 YYYY-MM-DD
      else o[k] = String(v);
    }
    if(table==="daily_misc"){if(!o.attachments)o.attachments=[];if(o.annotations_json!==undefined&&o.annotations_json!==''){try{o.annotations=global.CadenceMiscAnnotations.safeImport(JSON.parse(o.annotations_json));}catch(error){throw new Error('云端杂记批注字段无效：'+error.message);}}delete o.annotations_json;}
    o.remote_id = row._id || null;
    if (!o.id) o.id = "id-" + (row._id || "");
    if (!o.updated_at) o.updated_at = 0;
    return o;
  }


  let apiTail=Promise.resolve(),lastCall=0;
  function callAPI(fn){const next=apiTail.then(async()=>{const delay=Math.max(0,60-(Date.now()-lastCall));if(delay)await new Promise(r=>setTimeout(r,delay));lastCall=Date.now();return fn();});apiTail=next.catch(()=>{});return next;}
  /* @table-api:start */
  function tableAPI(db,table){const databaseId=TABLE_DBID[table];if(!databaseId)throw new Error('缺少云端表绑定');return {getSchema:()=>db.getSchema({databaseId}),query:params=>db.query(Object.assign({},params,{databaseId})),addRecord:params=>db.addRecord(Object.assign({},params,{databaseId})),updateRecord:params=>db.updateRecord(Object.assign({},params,{databaseId})),deleteRecord:params=>db.deleteRecord(Object.assign({},params,{databaseId}))};}
  /* @table-api:end */
  let schemasReady=null;
  async function verifySchemas(db){if(!global.CADENCE_CLOUD_MODE)return;if(!schemasReady)schemasReady=(async()=>{for(const [table,fields]of Object.entries(FIELDS)){const databaseId=TABLE_DBID[table];if(!databaseId)throw new Error('缺少 '+table+' 云端绑定');if(typeof db.getSchema!=='function')throw new Error('当前页面不支持云端结构核查');const schema=await callAPI(()=>tableAPI(db,table).getSchema());const properties=new Map((schema&&schema.properties||[]).map(p=>[p.name,p]));for(const [name,type]of Object.entries(fields))if(!properties.has(name)||properties.get(name).type!==type)throw new Error(table+'.'+name+' 云端字段未对齐');}})().catch(error=>{schemasReady=null;throw error;});await schemasReady;}
  async function remoteAll(db,dbid){
    let cursor=null,pages=0;const all=[],seen=new Set();
    do{if(++pages>200)throw new Error("远端分页超出安全上限，未应用部分结果");const q={databaseId:dbid,pageSize:100};if(cursor)q.startCursor=cursor;
      const res=await callAPI(()=>tableAPI(db,Object.keys(TABLE_DBID).find(table=>TABLE_DBID[table]===dbid)).query(q));if(!res||!Array.isArray(res.results))throw new Error('Invalid remote response');
      all.push(...res.results);if(!res.hasMore)break;if(!res.results.length)throw new Error("远端分页返回空页，未应用部分结果");
      cursor=res.nextCursor;if(!cursor||seen.has(cursor))throw new Error('Incomplete remote pagination');seen.add(cursor);
    }while(cursor);return all;
  }
  async function push(){
    const db=Store.platformDB();if(!db)return {pushed:0,skipped:true};await verifySchemas(db);
    const queue=[];
    for(const item of await Store.drainQueue()){const previous=queue[queue.length-1];if(previous&&((item.op==='put'&&previous.op==='put'&&item.table===previous.table&&item.id===previous.id)||(item.op==='misc'&&previous.op==='misc'&&item.date===previous.date))){previous.qids.push(item.qid);if(item.op==='put'||item.op==='misc'){if(Array.isArray(previous.fields)&&Array.isArray(item.fields))previous.fields=[...new Set([...previous.fields,...item.fields])];else delete previous.fields;}}else queue.push(Object.assign({},item,{qids:[item.qid]}));}
    let pushed=0,failed=0,unbound=0;const blocked=new Set(),snapshots=new Map();
    async function snapshot(table,dbid,refresh=false){if(refresh||!snapshots.has(table))snapshots.set(table,new Map((await remoteAll(db,dbid)).map(row=>[row.id,row])));return snapshots.get(table);}

    for(const item of queue){
      const table=item.op==='misc'?'daily_misc':item.table,localTable=item.op==='misc'?'misc':item.table,id=item.op==='misc'?item.date:item.id;
      const key=table+':'+id,dbid=TABLE_DBID[table];
      if(!dbid){unbound+=item.qids.length;continue;}if(blocked.has(key))continue;
      try{
        if(item.op==='put'||item.op==='misc'){
          let rec=item.op==='misc'?await Store.prepareMisc(item.date):await Store.get(item.table,item.id);if(!rec){await Store.ack(item.qids);continue;}
          const preparedVersion=rec.updated_at;
          const annotationOnly=item.op==='misc'&&Array.isArray(item.fields)&&item.fields.length===1&&item.fields[0]==='annotations_json';
          const rows=await snapshot(table,dbid);const row=rows.get(rec.id);let rid=row&&row._id;
          if(annotationOnly&&(!row||!rid))throw new Error('远端杂记记录或记录标识不可用；保留批注，不自动重建记录');
          if(annotationOnly&&row){const latest=fromRow(row,table),remoteAnnotations=latest.annotations||[],remoteIds=new Set(remoteAnnotations.map(a=>a.id)),baseIds=new Set(rec.annotation_repair_base_ids||[]),local=(rec.annotations||[]).filter(a=>latest.annotations===undefined||!baseIds.has(a.id)||remoteIds.has(a.id)),rebased=global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.rebase(local,rec.md||'',latest.md||''):local,merged=new Map(rebased.map(a=>[a.id,a]));for(const a of remoteAnnotations)merged.set(a.id,a);rec=Object.assign({},rec,{annotations:global.CadenceMiscAnnotations?global.CadenceMiscAnnotations.resolveOverlaps([...merged.values()]):[...merged.values()],updated_at:Math.max(rec.updated_at||0,latest.updated_at||0)+1,annotation_anchor_md:latest.md||''});}
          else if(row&&Number(row.updated_at)>rec.updated_at){await Store.markConflict(localTable,id,fromRow(row,table));throw new Error('远端存在更新版本，请在页面中处理同步冲突');}
          if(item.op==='misc'&&!annotationOnly)rec=await global.CadenceAttachments.upload(db,dbid,rec,callAPI);
          if(rid)await callAPI(()=>tableAPI(db,table).updateRecord({recordId:rid,properties:toProps(rec,table,item.fields)}));
          else{const added=await callAPI(()=>tableAPI(db,table).addRecord({properties:toProps(rec,table)}));rid=added&&(added._id||added.id||(added.result&&(added.result._id||added.result.id)));if(!rid){const refreshed=await snapshot(table,dbid,true);const found=refreshed.get(rec.id);rid=found&&found._id;}}
          if(!rid)throw new Error('远端写入未返回可确认的记录标识');
          snapshots.get(table).set(rec.id,Object.assign({},rec,{_id:rid}));
          if(item.op==='misc')await Store.completeMisc(rec,rid,item.qids,preparedVersion,annotationOnly);else await Store.completePut(item.table,rec,rid,item.qids);pushed++;
        }else if(item.op==='del'){
          const rows=await snapshot(item.table,dbid);const row=rows.get(item.id);if(row)await callAPI(()=>tableAPI(db,table).deleteRecord({recordId:row._id}));rows.delete(item.id);
          await Store.ack(item.qid);pushed++;
        }
      }catch(e){failed++;blocked.add(key);snapshots.delete(table);console.warn('[sync] operation retained:',e.message);}
    }return {pushed,failed,unbound};
  }
  async function pull(){const db=Store.platformDB();if(!db)return {pulled:0,skipped:true};await verifySchemas(db);let pulled=0,failed=0;for(const t of [...Store.TABLES,'daily_misc']){if(!TABLE_DBID[t])continue;try{const rows=await remoteAll(db,TABLE_DBID[t]);const records=rows.map(r=>fromRow(r,t));if(t==='daily_misc'){await Store.applyRemoteMisc(records);pulled+=records.length;}else pulled+=await Store.applyRemote(t,records);}catch(e){failed++;console.warn('[sync] pull retained:',e.message);}}return {pulled,pullFailed:failed};}
  let tail=Promise.resolve();
  function serialize(fn){const run=()=>global.navigator&&global.navigator.locks?global.navigator.locks.request('cadence-sync-'+Store.DB_NAME,fn):fn();const next=tail.then(run,run);tail=next.catch(()=>{});return next;}
  async function report(fn){const result=await fn();global.dispatchEvent(new CustomEvent('cadence-sync',{detail:result}));return result;}
  global.CadenceSync={TABLE_DBID,FIELDS,toProps,fromRow,
    previewAttachment:id=>global.CadenceAttachments.preview(TABLE_DBID.daily_misc,id,callAPI),
    downloadAttachment:id=>global.CadenceAttachments.download(TABLE_DBID.daily_misc,id,callAPI),
    pushAll:()=>serialize(()=>report(push)),pullAll:()=>serialize(()=>report(pull)),
    sync:()=>serialize(()=>report(async()=>Object.assign(await push(),await pull()))),
    setDBID(id,v){TABLE_DBID[id]=v;}};
})(window);
