/* Structured annotations for daily MISC notes. Offsets use JavaScript UTF-16 indices and half-open ranges. */
(function(global){
  'use strict';
  const MAX_ITEMS=500,CONTEXT=48;
  const id=()=>global.crypto&&global.crypto.randomUUID?global.crypto.randomUUID():'ann-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const cleanText=value=>{if(typeof value!=='string'||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw new Error('批注文本无效');return value;};
  function validate(records){
    if(records==null)return [];
    if(!Array.isArray(records)||records.length>MAX_ITEMS)throw new Error('批注列表无效');
    const seen=new Set();return records.map(a=>{if(!a||typeof a!=='object'||Array.isArray(a))throw new Error('批注记录无效');
      const aid=String(a.id||'');if(!/^[A-Za-z0-9_-]{1,128}$/.test(aid)||seen.has(aid))throw new Error('批注标识无效或重复');seen.add(aid);
      if(!Number.isSafeInteger(a.start)||a.start<0||!Number.isSafeInteger(a.end)||a.end<=a.start)throw new Error('批注范围无效');
      const out={id:aid,text:cleanText(a.text),start:a.start,end:a.end,quote:cleanText(a.quote),prefix:cleanText(a.prefix||''),suffix:cleanText(a.suffix||'')};
      if(typeof a.detached==='boolean')out.detached=a.detached;
      if(a.created_at!==undefined){if(!Number.isFinite(a.created_at))throw new Error('批注时间无效');out.created_at=a.created_at;}
      return out;
    });
  }
  function create(source,start,end,text){if(typeof source!=='string'||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>source.length)throw new Error('所选文本范围无效');const quote=source.slice(start,end);return {id:id(),text:cleanText(text),start,end,quote,prefix:source.slice(Math.max(0,start-CONTEXT),start),suffix:source.slice(end,Math.min(source.length,end+CONTEXT)),created_at:Date.now()};}
  function changeWindow(before,after){let start=0;while(start<before.length&&start<after.length&&before[start]===after[start])start++;let oldEnd=before.length,newEnd=after.length;while(oldEnd>start&&newEnd>start&&before[oldEnd-1]===after[newEnd-1]){oldEnd--;newEnd--;}return {start,oldEnd,newEnd};}
  function rebase(records,oldText,newText){const valid=validate(records),change=changeWindow(oldText,newText);const rebased=valid.map(a=>{if(a.detached)return a;if(oldText===newText)return a;if(oldText.slice(a.start,a.end)!==a.quote)return Object.assign({},a,{detached:true});
    const delta=change.newEnd-change.oldEnd;
    if(change.oldEnd<=a.start){const start=a.start+delta,end=a.end+delta;if(newText.slice(start,end)!==a.quote)return Object.assign({},a,{detached:true});return Object.assign({},a,{start,end,prefix:newText.slice(Math.max(0,start-CONTEXT),start),suffix:newText.slice(end,Math.min(newText.length,end+CONTEXT))});}
    else if(change.start>=a.end){if(newText.slice(a.start,a.end)!==a.quote)return Object.assign({},a,{detached:true});return Object.assign({},a,{prefix:newText.slice(Math.max(0,a.start-CONTEXT),a.start),suffix:newText.slice(a.end,Math.min(newText.length,a.end+CONTEXT))});}
    else if(change.start<a.end&&change.oldEnd>a.start&&!newText.slice(change.start,change.newEnd).includes(a.quote))return Object.assign({},a,{detached:true});
    const exact=[];let from=0;while((from=newText.indexOf(a.quote,from))!==-1){exact.push(from);from+=Math.max(1,a.quote.length);}
    if(!exact.length)return Object.assign({},a,{detached:true});
    const ranked=exact.map(start=>{const end=start+a.quote.length,p=newText.slice(Math.max(0,start-a.prefix.length),start),s=newText.slice(end,end+a.suffix.length);let score=0;for(let i=1;i<=Math.min(p.length,a.prefix.length)&&p[p.length-i]===a.prefix[a.prefix.length-i];i++)score++;for(let i=0;i<Math.min(s.length,a.suffix.length)&&s[i]===a.suffix[i];i++)score++;return {start,end,score};}).sort((x,y)=>y.score-x.score||x.start-y.start);
    if(ranked.length>1&&ranked[0].score===ranked[1].score)return Object.assign({},a,{detached:true});
    const hit=ranked[0];return Object.assign({},a,{start:hit.start,end:hit.end,prefix:newText.slice(Math.max(0,hit.start-CONTEXT),hit.start),suffix:newText.slice(hit.end,Math.min(newText.length,hit.end+CONTEXT)),detached:false});
  });return resolveOverlaps(rebased);}
  function resolveOverlaps(records){const ordered=validate(records).sort((a,b)=>(a.created_at||0)-(b.created_at||0)||a.id.localeCompare(b.id));const kept=[],resolved=[];for(const a of ordered){if(a.detached){resolved.push(a);continue;}if(kept.some(k=>a.start<k.end&&k.start<a.end)){resolved.push(Object.assign({},a,{detached:true}));continue;}kept.push(a);resolved.push(a);}return resolved.sort((a,b)=>a.start-b.start||a.end-b.end||a.id.localeCompare(b.id));}
  global.CadenceMiscAnnotations={validate,create,rebase,resolveOverlaps,safeImport:value=>resolveOverlaps(value==null?[]:value)};
})(window);
