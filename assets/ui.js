/*
 * Cadence · ui.js
 * 渲染工具：转义、日期、状态派生、甘特 SVG（复用 mizuki 段逻辑 A4）、搜索筛选、临近提醒、通知。
 */
(function (global) {
  "use strict";
  const pad = (n) => String(n).padStart(2, "0");
  const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  function addDays(k, n) {
    const [y, m, d] = k.split("-").map(Number);
    const dt = new Date(y, m - 1, d); dt.setDate(dt.getDate() + n);
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  }
  function fmt(k) {
    if (!k) return "";
    const [y, m, d] = k.split("-"); const dt = new Date(y, m - 1, d);
    const wk = ["日", "一", "二", "三", "四", "五", "六"][dt.getDay()];
    return `${m}月${d}日 周${wk}`;
  }
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const STATUS = {
    todo: { label: "未开始", color: "#888780" },
    doing: { label: "进行中", color: "var(--warning)" },
    done: { label: "完成", color: "var(--success)" },
    paused: { label: "搁置", color: "#94a3b8" },
    overdue: { label: "逾期", color: "var(--danger)" },
  };
  function planStatus(s) { return STATUS[s] || STATUS.todo; }

  // 项目派生状态（A6）
  function projectStatus(p, today) {
    today = today || todayKey();
    if (p.done_date) return "done";
    if (p.due_date && p.due_date < today) return "overdue";
    return "active";
  }

  // 段状态着色（对齐 mizuki statusColor）：done 绿 / overdue 红 / active 琥珀 / 无日期 灰
  function segColor(t, today) {
    today = today || todayKey();
    if (t.done_date) return "var(--success)";
    if (t.due_date && t.due_date < today && !t.done_date) return "var(--danger)";
    if (t.due_date && t.start_date) return "var(--warning)";
    return "#94a3b8";
  }

  /*
   * 甘特 SVG（A4）：每条 project 一条条，按 tasks 子任务/里程碑在时间轴分段，段按状态着色。
   * 复用 mizuki 段逻辑：连续同状态合并、段宽按天数。
   */
  function renderGantt(projects, tasks, opts) {
    opts = opts || {};
    const all = (projects || []).concat();
    if (!all.length) return `<div class="empty">还没有项目。在下方添加一条吧。</div>`;
    const dates = [];
    all.forEach((p) => {
      if (p.start_date) dates.push(p.start_date);
      if (p.due_date) dates.push(p.due_date);
      if (p.done_date) dates.push(p.done_date);
      (tasks || []).filter((t) => t.project_id === p.id).forEach((t) => {
        if (t.start_date) dates.push(t.start_date);
        if (t.due_date) dates.push(t.due_date);
      });
    });
    if (!dates.length) return `<div class="empty">项目暂无起止日期，无法绘制甘特。</div>`;
    dates.sort();
    let axS = dates[0], axE = dates[dates.length - 1];
    if (axS === axE) { axS = addDays(axS, -3); axE = addDays(axE, 3); }
    const ax0 = new Date(axS), ax1 = new Date(axE);
    const span = Math.max(1, (ax1 - ax0) / 86400000);
    const trackStart=240,trackWidth=560,trackEnd=trackStart+trackWidth,chartWidth=840;
    const wrapName=name=>{const tokens=String(name||'').match(/[\u3400-\u9fff]|[^\s\u3400-\u9fff]+|\s+/g)||[''],lines=[];let line='',width=0;const limit=18,flush=()=>{if(line.trim())lines.push(line.trim());line='';width=0;};for(const token of tokens){if(/^\s+$/.test(token)){if(line&&width+.5<=limit){line+=' ';width+=.5;}continue;}const han=/^[\u3400-\u9fff]$/.test(token),tokenWidth=han?1:Array.from(token).length*.55;if(tokenWidth<=limit){if(line&&width+tokenWidth>limit)flush();line+=token;width+=tokenWidth;}else{for(const ch of Array.from(token)){const unit=/[\u3400-\u9fff]/.test(ch)?1:.55;if(line&&width+unit>limit)flush();line+=ch;width+=unit;}}}flush();return lines.length?lines:[''];};
    const labelLines=all.map(p=>wrapName(p.name));
    const rowH=Math.max(54,...labelLines.map(lines=>18+lines.length*14)),top=40;
    const X = (k) => { if (!k) return null; const dt = new Date(k); return trackStart + (Math.max(0, (dt - ax0) / 86400000) / span) * trackWidth; };

    let svg = `<svg viewBox="0 0 ${chartWidth} ${top + all.length * rowH + 20}" width="100%" class="gantt">`;
    // 轴线
    svg += `<line x1="${trackStart}" y1="${top - 14}" x2="${trackEnd}" y2="${top - 14}" stroke="var(--line)" stroke-width="1"/>`;
    // 月刻度
    let mk = axS.slice(0, 7);
    for (let i = 0; i <= span; i += 1) {
      const dk = addDays(axS, i);
      if (dk.slice(0, 7) !== mk) {
        mk = dk.slice(0, 7);
        const x = X(dk);
        svg += `<line x1="${x}" y1="${top - 18}" x2="${x}" y2="${top + all.length * rowH}" stroke="var(--line)" stroke-width="0.5"/>`;
        svg += `<text x="${x}" y="${top - 22}" fill="var(--text-3)" font-size="10">${mk.slice(2)}</text>`;
      }
    }
    all.forEach((p, i) => {
      const y = top + i * rowH + 18;
      const ps = p.start_date || (p.created_at ? new Date(p.created_at).toISOString().slice(0, 10) : axS);
      const pe = p.due_date || p.done_date || axE;
      const x0 = X(ps), x1 = X(pe);
      const st = projectStatus(p);
      const col = st === "done" ? "var(--success)" : st === "overdue" ? "var(--danger)" : "var(--accent)";
      svg += `<text class="gantt-project-label" x="8" y="${y - 2}" fill="var(--text-1)" font-size="12"><title>${esc(p.name)}</title>${labelLines[i].map((line,j)=>`<tspan x="8" dy="${j?14:0}">${esc(line)}</tspan>`).join("")}</text>`;
      svg += `<rect x="${x0}" y="${y - 8}" width="${Math.max(6, x1 - x0)}" height="14" rx="2" fill="${col}" opacity="0.28"/>`;
      // 子任务分段
      const ts = (tasks || []).filter((t) => t.project_id === p.id).sort((a, b) => (a.start_date || "").localeCompare(b.start_date || ""));
      ts.forEach((t) => {
        const s = t.start_date || ps, e = t.due_date || t.done_date || ps;
        const sx = X(s), ex = X(e);
        const c = segColor(t);
        svg += `<rect x="${sx}" y="${y - 4}" width="${Math.max(4, ex - sx)}" height="8" rx="2" fill="${c}" opacity="0.9"><title>${esc(t.title)}</title></rect>`;
      });
      if (p.progress != null) svg += `<text x="804" y="${y + 4}" fill="var(--text-3)" font-size="10">${p.progress}%</text>`;
    });
    svg += `</svg>`;
    return svg;
  }

  // 临近 due 提醒（D2）
  function nearDue(projects, today, withinDays) {
    today = today || todayKey();
    const lim = addDays(today, withinDays == null ? 3 : withinDays);
    return (projects || []).filter((p) => !p.done_date && p.due_date && p.due_date >= today && p.due_date <= lim);
  }
  function overdue(projects, today) {
    today = today || todayKey();
    return (projects || []).filter((p) => !p.done_date && p.due_date && p.due_date < today);
  }
  function notify(title,body){let box=document.getElementById('cadenceToast');if(!box){box=document.createElement('div');box.id='cadenceToast';box.className='toast';box.setAttribute('role','status');document.body.append(box);}box.textContent=body||title;clearTimeout(notify.timer);notify.timer=setTimeout(()=>box.remove(),4500);}
  const addIcon='<svg aria-hidden="true" viewBox="0 0 24 24" focusable="false"><path d="M12 5v14M5 12h14"/></svg>';
  function addButton(attrs,label){return '<button type="button" class="icon-btn add-action" '+attrs+' aria-label="'+esc(label)+'" title="'+esc(label)+'">'+addIcon+'</button>';}
  const editIcon='<svg aria-hidden="true" viewBox="0 0 24 24" focusable="false"><path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4M8 8h3M8 12h1"/><path d="m11 14 .5-3 7-7a1.4 1.4 0 0 1 2 2l-7 7-2.5 1Z"/></svg>';
  function editButton(attrs,label){return '<button type="button" class="icon-btn edit-action" '+attrs+' aria-label="'+esc(label)+'" title="'+esc(label)+'">'+editIcon+'</button>';}
  function trashButton(attrs,label){return '<button type="button" class="icon-btn trash-action" '+attrs+' aria-label="'+esc(label)+'" title="'+esc(label)+'"><svg aria-hidden="true" viewBox="0 0 24 24" focusable="false"><path d="M4 7h16M9 7V4h6v3m3 0-.8 13H6.8L6 7m4 4v6m4-6v6"/></svg></button>';}
  function confirmDelete(title,body){return new Promise(resolve=>{const dialog=document.createElement('dialog');dialog.className='edit-dialog delete-confirm-dialog';dialog.innerHTML=sanitizeHtml('<h2>'+esc(title||'确认删除')+'</h2><p>'+esc(body||'删除后可在 10 秒内撤销。')+'</p><div class="dialog-actions"><button type="button" class="ghost-btn" data-delete-cancel>取消</button><button type="button" class="btn danger-btn" data-delete-confirm>删除</button></div>');let result=false;dialog.querySelector('[data-delete-cancel]').onclick=()=>dialog.close();dialog.querySelector('[data-delete-confirm]').onclick=()=>{result=true;dialog.close();};dialog.onclose=()=>{dialog.remove();resolve(result);};document.body.append(dialog);dialog.showModal();});}
  let recentPointerType='',recentPointerAt=0,outsideDialogPress=null;
  document.addEventListener('pointerdown',event=>{recentPointerType=event.pointerType;recentPointerAt=Date.now();const dialog=[...document.querySelectorAll('dialog[open]')].at(-1);if(!dialog){outsideDialogPress=null;return;}const rect=dialog.getBoundingClientRect(),outside=event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom;outsideDialogPress=outside?{dialog,pointerId:event.pointerId}:null;},true);
  document.addEventListener('pointerup',event=>{const press=outsideDialogPress;outsideDialogPress=null;if(!press||press.pointerId!==event.pointerId||!press.dialog.isConnected||!press.dialog.open)return;const rect=press.dialog.getBoundingClientRect(),outside=event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom;if(outside)press.dialog.close();},true);
  function positionDialog(dialog,anchor,force=false){if(force){if(!dialog.classList.contains('anchored'))return;}else{if(!anchor||!anchor.isTrusted||!anchor.detail||anchor.clientX<=0||anchor.clientY<=0||recentPointerType!=='mouse'||Date.now()-recentPointerAt>3000)return;dialog.classList.add('anchored');}const box=dialog.getBoundingClientRect(),gap=12,maxLeft=Math.max(gap,global.innerWidth-box.width-gap),maxTop=Math.max(gap,global.innerHeight-box.height-gap);dialog.style.left=Math.min(Math.max(gap,anchor.clientX+gap),maxLeft)+'px';dialog.style.top=Math.min(Math.max(gap,anchor.clientY+gap),maxTop)+'px';}
  async function deleteWithUndo(table,id,refresh){
    const record=await global.CadenceStore.remove(table,id);if(!record)return;
    let stack=document.getElementById('deleteUndoNotices');if(!stack){stack=document.createElement('div');stack.id='deleteUndoNotices';stack.className='undo-stack';stack.setAttribute('role','region');stack.setAttribute('aria-label','撤销删除');document.body.append(stack);}
    const notice=document.createElement('div'),text=document.createElement('span'),button=document.createElement('button');notice.className='undo-notice';notice.setAttribute('role','status');notice.dataset.table=table;text.textContent=(table==='daily_plans'?'计划':'今日记录')+'已删除（10 秒内可撤销）：'+record.content;button.className='ghost-btn';button.textContent='撤销';notice.append(text,button);stack.append(notice);
    const expires=Date.now()+10000,close=()=>{notice.remove();if(!stack.children.length)stack.remove();},timer=setTimeout(close,10000);
    button.onclick=async()=>{if(Date.now()>=expires){close();notify('Cadence','已超过撤销时限');return;}button.disabled=true;try{await global.CadenceStore.restoreDeleted(table,record);clearTimeout(timer);close();await refresh();notify('Cadence','已撤销删除');}catch(error){button.disabled=false;notify('撤销失败',error.message);}};
    await refresh();
  }
  function editForm(title,fields,options={}){return new Promise(resolve=>{
    const scrollState=captureScrollState();
    const dialog=document.createElement('dialog');dialog.className='edit-dialog';
    const fieldHtml=fields.map(f=>{
      const id='edit-'+f.name,attrs=' id="'+id+'" name="'+esc(f.name)+'"'+(f.required?' required':'');let input='';
      if(f.type==='note')return '<p class="meta project-selection-note" data-field-name="'+esc(f.name)+'">'+esc(f.value||'')+'</p>';
      if(f.type==='select')input='<select'+attrs+'>'+f.options.map(([v,t])=>'<option value="'+esc(v)+'"'+(String(v)===String(f.value)?' selected':'')+'>'+esc(t)+'</option>').join('')+'</select>';
      else if(f.type==='textarea')input='<textarea rows="'+Math.max(1,Number(f.rows)||4)+'"'+attrs+'>'+esc(f.value||'')+'</textarea>';
      else if(f.type==='checkbox')input='<input'+attrs+' type="checkbox" value="true"'+(f.value?' checked':'')+'>';
      else if(f.suggestions){const choices=[...new Set(f.suggestions.map(value=>String(value||'').trim()).filter(Boolean))];input='<div class="edit-suggestion-control"><input'+attrs+' type="text" value="'+esc(f.value??'')+'" aria-autocomplete="list" aria-expanded="false" aria-controls="'+id+'-choices"><button type="button" class="edit-suggestion-toggle" aria-label="选择'+esc(f.label||'已有选项')+'" aria-haspopup="listbox" aria-expanded="false">选择</button></div><div class="edit-suggestion-list" id="'+id+'-choices" role="listbox" aria-label="已有'+esc(f.label||'选项')+'" hidden>'+choices.map(value=>'<button type="button" role="option" class="edit-suggestion-option" data-suggestion-value="'+esc(value)+'">'+esc(value)+'</button>').join('')+'<span class="edit-suggestion-empty"'+(choices.length?' hidden':'')+'>暂无历史方式</span></div>';}
      else if(f.type==='multiselect'){const selected=new Set(String(f.value||'').split(',').map(v=>v.trim()).filter(Boolean));input='<div class="edit-multiselect">'+f.options.map(([v,t])=>'<label class="edit-check"><input type="checkbox" name="'+esc(f.name)+'" value="'+esc(v)+'"'+(selected.has(String(v))?' checked':'')+'>'+esc(t)+'</label>').join('')+'</div>';}
      else input='<input'+attrs+' type="'+(f.type||'text')+'" value="'+esc(f.value??'')+'"'+(f.min!=null?' min="'+f.min+'"':'')+(f.max!=null?' max="'+f.max+'"':'')+'>';
      const condition=f.showWhen?' data-show-field="'+esc(f.showWhen.field)+'" data-show-value="'+esc(f.showWhen.value)+'"':'';
      const unit=f.unitFor?'<span class="edit-unit" data-unit-for="'+esc(f.unitFor)+'" data-units="'+esc(JSON.stringify(f.units||{}))+'"></span>':'';
      return '<div class="edit-field" data-field-name="'+esc(f.name)+'"'+condition+'><label for="'+id+'">'+esc(f.label)+'</label>'+input+unit+'</div>';
    }).join('');
    const extraActions=Array.isArray(options.extraActions)?options.extraActions:[];
    dialog.innerHTML=sanitizeHtml('<form method="dialog"><h2>'+esc(title)+'</h2>'+fieldHtml+'<p class="form-error" role="alert"></p><div class="dialog-actions">'+(options.deleteLabel?'<button type="button" class="ghost-btn danger-btn" data-delete>'+esc(options.deleteLabel)+'</button>':'')+extraActions.map(item=>'<button type="button" class="ghost-btn" data-extra-action="'+esc(item.action)+'">'+esc(item.label)+'</button>').join('')+'<button type="button" class="ghost-btn" data-cancel>取消</button><button class="btn" type="submit">保存</button></div></form>');
    document.body.append(dialog);let result=null;const form=dialog.querySelector('form');
    const refreshFields=()=>{for(const field of fields){const wrapper=form.querySelector('[data-field-name="'+CSS.escape(field.name)+'"]');if(field.showWhen){const dependency=form.querySelector('[name="'+CSS.escape(field.showWhen.field)+'"]'),expected=String(field.showWhen.value);wrapper.hidden=!dependency||(expected==='__nonempty__'?!dependency.value:dependency.value!==expected);}if(field.unitFor){const unit=form.querySelector('[data-unit-for="'+CSS.escape(field.unitFor)+'"]'),dependency=form.querySelector('[name="'+CSS.escape(field.unitFor)+'"]');if(unit&&dependency)unit.textContent=JSON.parse(unit.dataset.units||'{}')[dependency.value]||'';}}positionDialog(dialog,options.anchor,true);};
    const bindSuggestions=()=>{for(const field of fields.filter(item=>item.suggestions)){const wrapper=form.querySelector('[data-field-name="'+CSS.escape(field.name)+'"]'),input=wrapper.querySelector('input[name="'+CSS.escape(field.name)+'"]'),toggle=wrapper.querySelector('.edit-suggestion-toggle'),list=wrapper.querySelector('[role="listbox"]'),allOptions=[...list.querySelectorAll('[role="option"]')],empty=list.querySelector('.edit-suggestion-empty');let active=-1;const options=()=>allOptions.filter(option=>!option.hidden),filter=()=>{const query=input.value.trim().toLocaleLowerCase(),matches=allOptions.filter(option=>option.textContent.toLocaleLowerCase().includes(query));for(const option of allOptions){option.hidden=!matches.includes(option);option.setAttribute('aria-selected','false');}if(empty)empty.hidden=matches.length>0;active=matches.length?0:-1;if(active>=0)matches[active].setAttribute('aria-selected','true');},open=()=>{filter();list.hidden=false;toggle.setAttribute('aria-expanded','true');input.setAttribute('aria-expanded','true');},close=()=>{list.hidden=true;toggle.setAttribute('aria-expanded','false');input.setAttribute('aria-expanded','false');active=-1;};toggle.addEventListener('click',()=>{if(list.hidden){open();input.focus({preventScroll:true});}else close();});input.addEventListener('input',()=>{if(!list.hidden)filter();});list.addEventListener('click',event=>{const option=event.target.closest('[role="option"]');if(!option)return;input.value=option.dataset.suggestionValue;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));close();input.focus({preventScroll:true});});input.addEventListener('keydown',event=>{if(event.key==='Escape'&&!list.hidden){event.preventDefault();close();return;}if(event.key==='ArrowDown'||event.key==='ArrowUp'){const wasHidden=list.hidden;if(wasHidden)open();const choices=options();if(choices.length){event.preventDefault();active=wasHidden?(event.key==='ArrowDown'?0:choices.length-1):(active+(event.key==='ArrowDown'?1:-1)+choices.length)%choices.length;choices.forEach((option,index)=>option.setAttribute('aria-selected',String(index===active)));}}else if(event.key==='Enter'&&!event.ctrlKey&&!list.hidden){const option=options()[active];if(option){event.preventDefault();option.click();}}});dialog.addEventListener('pointerdown',event=>{if(!wrapper.contains(event.target))close();});}};
    form.addEventListener('change',event=>{refreshFields();if(options.onFieldChange)options.onFieldChange(form,event.target.name);});form.addEventListener('keydown',event=>{if(event.key!=='Enter'||!event.ctrlKey||event.isComposing||event.keyCode===229||!event.target.matches('textarea'))return;event.preventDefault();form.requestSubmit();});bindSuggestions();refreshFields();dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();const deleteButton=dialog.querySelector('[data-delete]');if(deleteButton)deleteButton.onclick=()=>{result={__action:'delete'};dialog.close();};dialog.onclose=()=>{dialog.remove();requestAnimationFrame(()=>{restoreScrollState(scrollState);resolve(result);});};
    const readValues=()=>{const values=Object.fromEntries(new FormData(form));for(const field of fields){if(field.type==='multiselect')values[field.name]=[...form.querySelectorAll('input[type="checkbox"][name="'+CSS.escape(field.name)+'"]:checked')].map(input=>input.value).join(',');else if(field.type==='checkbox')values[field.name]=!!form.querySelector('input[type="checkbox"][name="'+CSS.escape(field.name)+'"]:checked');}return values;};
    const validateValues=async values=>{if(fields.some(f=>f.required&&!String(values[f.name]||'').trim()))return '请填写必填内容';if(values.start_date&&values.due_date&&values.start_date>values.due_date)return '截止日期不能早于开始日期';if(options.validateValues){const error=await options.validateValues(values);if(error)return String(error);}return '';};
    for(const button of dialog.querySelectorAll('[data-extra-action]'))button.onclick=async()=>{button.disabled=true;try{const values=readValues(),error=await validateValues(values);if(error){dialog.querySelector('.form-error').textContent=error;return;}result=Object.assign({__action:button.dataset.extraAction},values);dialog.close();}finally{button.disabled=false;}};
    form.onsubmit=async e=>{e.preventDefault();const values=readValues(),error=await validateValues(values);if(error){dialog.querySelector('.form-error').textContent=error;return;}result=values;dialog.close();};
    dialog.showModal();
    positionDialog(dialog,options.anchor);
    const focusField=fields.find(f=>f.focus)||fields.find(f=>f.name==='completion_note')||fields.find(f=>f.name==='content')||fields.find(f=>f.required&&f.type!=='note')||fields.find(f=>f.type!=='note');
    const focusInput=focusField&&form.querySelector('[name="'+CSS.escape(focusField.name)+'"]');
    if(focusInput){focusInput.focus({preventScroll:true});if(typeof focusInput.setSelectionRange==='function'){const end=focusInput.value.length;focusInput.setSelectionRange(end,end);}}
  });}

  function captureScrollState(){
    const page=document.scrollingElement||document.documentElement,targets=[...document.querySelectorAll('#ganttScroll,.project-history')];
    const active=document.activeElement;let activeSelector=active&&active.id?'#'+CSS.escape(active.id):null;if(!activeSelector&&active&&active.matches)for(const attr of ['data-editproj','data-archiveproj','data-restoreproj','data-project-status','data-focus-project'])if(active.hasAttribute(attr)){activeSelector='['+attr+'="'+CSS.escape(active.getAttribute(attr))+'"]';break;}
    return {pageTop:page.scrollTop,pageLeft:page.scrollLeft,targets:targets.map(el=>({selector:el.id?'#'+CSS.escape(el.id):'.'+[...el.classList].map(CSS.escape).join('.'),top:el.scrollTop,left:el.scrollLeft})),active:activeSelector};
  }
  function restoreScrollState(state){if(!state)return;const page=document.scrollingElement||document.documentElement;page.scrollTop=state.pageTop;page.scrollLeft=state.pageLeft;for(const item of state.targets){const el=document.querySelector(item.selector);if(el){el.scrollTop=item.top;el.scrollLeft=item.left;}}if(state.active){const el=document.querySelector(state.active);if(el)el.focus({preventScroll:true});}}

  // 全局搜索 + 筛选（D3）
  function searchPlans(plans, q) {
    if (!q) return plans;
    const t = q.toLowerCase();
    return plans.filter((p) => (p.content || "").toLowerCase().includes(t) || (p.category || "").toLowerCase().includes(t) || (p.completion_note || "").toLowerCase().includes(t));
  }

  const draftTimers=new Map();
  function draftKey(key){return 'cadence-form:'+key;}
  function flushDrafts(){for(const [key,pending]of draftTimers){clearTimeout(pending.timer);try{localStorage.setItem(draftKey(key),JSON.stringify(pending.values));}catch{}draftTimers.delete(key);}}
  function clearDraft(key){const pending=draftTimers.get(key);if(pending)clearTimeout(pending.timer);draftTimers.delete(key);try{localStorage.removeItem(draftKey(key));}catch{}}
  function restoreDraft(key,fields){try{const values=JSON.parse(localStorage.getItem(draftKey(key))||'null');if(values)for(const field of fields){const input=document.getElementById(field);if(input&&typeof values[field]==='string')input.value=values[field];}}catch{}}
  function bindDraft(keyFor,fields){for(const field of fields){const input=document.getElementById(field);if(!input)continue;const save=()=>{const key=keyFor(),values={};for(const name of fields){const el=document.getElementById(name);if(el)values[name]=el.value;}const pending=draftTimers.get(key);if(pending)clearTimeout(pending.timer);const entry={values,timer:setTimeout(()=>{try{localStorage.setItem(draftKey(key),JSON.stringify(values));}catch{}draftTimers.delete(key);},300)};draftTimers.set(key,entry);};input.addEventListener('input',save);input.addEventListener('change',save);}restoreDraft(keyFor(),fields);}
  function bindingAttrs(table){const id=global.CadenceSync.TABLE_DBID[table];return id?'data-sp-bindable="database" data-sp-database-id="'+esc(id)+'"':'';}
  global.addEventListener('beforeunload',flushDrafts);
  function sanitizeHtml(markup){const parsed=new DOMParser().parseFromString(String(markup),'text/html');for(const node of parsed.body.querySelectorAll('*')){if(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','LINK','META','BASE','FOREIGNOBJECT'].includes(node.tagName.toUpperCase())){node.remove();continue;}for(const attr of [...node.attributes]){const name=attr.name.toLowerCase(),value=attr.value.trim();if(name.startsWith('on')||name==='srcdoc'||(name==='style'&&/url\s*\(|expression\s*\(|@import/i.test(value))){node.removeAttribute(attr.name);continue;}if(['href','src','xlink:href','action','formaction'].includes(name)){const compact=value.replace(/[\u0000-\u0020]/g,'');if(/^(?:javascript|vbscript):/i.test(compact)||(/^data:/i.test(compact)&&!(node.tagName==='IMG'&&/^data:image\/(?:png|jpeg|gif|webp|bmp);base64,/i.test(compact))))node.removeAttribute(attr.name);}}}return parsed.body.innerHTML;}
  global.CadenceUI = {
    esc, sanitizeHtml,bindDraft,restoreDraft,clearDraft,flushDrafts,bindingAttrs,pad,todayKey, addDays, fmt, planStatus, projectStatus, segColor,
    renderGantt, nearDue, overdue, notify, deleteWithUndo, confirmDelete, addIcon, addButton, editIcon, editButton, trashButton, editForm, positionDialog, searchPlans, STATUS, captureScrollState, restoreScrollState,
  };
})(window);
