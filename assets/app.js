/*
 * Cadence · app.js
 * 单页应用：hash 路由 + 四视图（计划/项目/杂记/统计）+ 主题/排版切换 + 日历挂载（默认隐藏，可展开）。
 * 模板分组（template_groups / templates.group_id）+ 迁移 + 应用到当天（去重）。
 */
(function () {
  "use strict";
  const Store = window.CadenceStore, UI = window.CadenceUI, Cal = window.CadenceCalendar;
  const $ = (s, r) => (r || document).querySelector(s);
  const view = $("#view");
  document.addEventListener('click',async event=>{const button=event.target.closest('[data-plan-delete]');if(!button)return;event.preventDefault();event.stopPropagation();if(!await UI.confirmDelete('删除计划','已有今日记录及原计划名称将保留。'))return;await UI.deleteWithUndo('daily_plans',button.dataset.planDelete,renderPlanList);});

  const state = {
    route: "plan",
    selDate: UI.todayKey(),
    layout: (function () {
      let s = localStorage.getItem("cadence-layout");
      if (s === "auto" || s === "timeline") s = ""; // 下线旧选项，回退到按设备默认
      return s || "";
    })(),
    theme: localStorage.getItem("cadence-theme") || "dark",
    editingId: null,
    inlinePlanEdit: null,
    inlinePlanDrafts: new Map(),
    multiCriteria: null,
    editingTplId: null,
    editingTplGroup: null,
    editingTplDraft: null,
    renamingGroupId: null,
    tplExpanded: new Set(),
    planQuery: "",
    projectEvents: [],
    ganttOptions: { range: "month", dayWidth: 20 },
    formProjectId: "",
    calOpen: false,
    calPinned: localStorage.getItem("cadence-calendar-pinned")==="true",
    listScrollMode: localStorage.getItem("cadence-list-scroll-mode")==="inner"?"inner":"page",
  };
  let cal = null;
  let listVersion=0;
  let planRenderVersion=0;
  let ganttRenderVersion=0;
  let projectStatusMenuCleanup=null;
  const Daily=window.CadenceDaily;
  const Domain=()=>window.CadenceDomain;

  function taskText(record,project){return Domain()?Domain().taskText(record,project):String(record&&record.content||record&&record.category||'');}
  function linkedProjectStatus(projectId,date,events){return Domain()?Domain().projectStatus(projectId,date,events||[]):{status:'todo',source:'default',event:null};}
  function projectPlanSnapshotStatus(status){return Domain()&&Domain().projectPlanSnapshotStatus?Domain().projectPlanSnapshotStatus(status):(['todo','doing','done'].includes(status)?status:'todo');}
  function planStatusOptions(select,projectId,value){
    if(!select)return;
    const statuses=projectId?[['todo','未开始'],['doing','进行中'],['done','完成'],['paused','搁置']]:[['todo','未开始'],['doing','进行中'],['done','完成'],['overdue','逾期']];
    select.innerHTML=statuses.map(([key,label])=>'<option value="'+key+'">'+label+'</option>').join('');
    select.value=statuses.some(([key])=>key===value)?value:statuses[0][0];
  }
  function statusOptionHtml(value,linked){
    const statuses=linked?[['todo','未开始'],['doing','进行中'],['done','完成']]:[['todo','未开始'],['doing','进行中'],['done','完成'],['overdue','逾期']];
    return statuses.map(([key,label])=>'<option value="'+key+'"'+(key===value?' selected':'')+'>'+label+'</option>').join('');
  }
  function updatePlanStatusCaption(projectId,date){
    const row=$('.plan-create-row'),existingCaption=$('#fStatusCaption'),existingSelect=$('#fStatus');if(!row)return;
    if(projectId){let caption=existingCaption,select=existingSelect;const note=row.querySelector('#fNote');if(!caption){caption=document.createElement('span');caption.className='meta';caption.id='fStatusCaption';note.before(caption);}if(!select){select=document.createElement('select');select.className='input';select.id='fStatus';caption.after(select);}planStatusOptions(select,projectId,linkedProjectStatus(projectId,date,state.projectEvents).status||'todo');caption.textContent='项目状态（生效于 '+date+'）';}
    else{existingCaption?.remove();existingSelect?.remove();}
  }
  async function putProjectStatusEvent(projectId,date,status,source,sourcePlanId){
    if(!projectId||!date||!['todo','doing','done','paused'].includes(status))return null;
    const events=await Store.list('project_status_events',{project_id:projectId});
    const current=Domain().projectStatus(projectId,date,events).event;
    if(current&&current.effective_date===date&&current.status===status)return current;
    const latestSameDay=Math.max(0,...events.filter(item=>item.effective_date===date).map(item=>Number(item.updated_at)||0));
    const delay=latestSameDay-Date.now()+1;if(delay>0){if(delay>1000)throw new Error('项目状态事件时间异常，未更改');await new Promise(resolve=>setTimeout(resolve,delay));}
    const event={project_id:projectId,effective_date:date,status,source:source||'ui',source_plan_id:sourcePlanId||'',sync_status:'local'};
    const saved=await Store.put('project_status_events',event);state.projectEvents=await Store.list('project_status_events');return saved;
  }
  async function setProjectStatusIfChanged(projectId,date,status,source,sourcePlanId){
    if(!projectId)return null;const events=await Store.list('project_status_events',{project_id:projectId});
    const current=Domain().projectStatus(projectId,date,events).status||'todo';
    if(current!==status)await putProjectStatusEvent(projectId,date,status,source,sourcePlanId);else state.projectEvents=events;
    const [project,latestEvents]=await Promise.all([Store.get('projects',projectId),Store.list('project_status_events',{project_id:projectId})]);
    if(project){const today=UI.todayKey(),fallback=project.done_date&&project.done_date<=today?{status:'done'}:null,todayStatus=Domain().projectStatus(projectId,today,latestEvents,fallback),doneDate=todayStatus.status==='done'?(todayStatus.event&&todayStatus.event.effective_date||project.done_date||''):'';if(doneDate!==(project.done_date||''))await Store.put('projects',Object.assign({},project,{done_date:doneDate,updated_at:Date.now(),sync_status:'local'}));state.projectEvents=latestEvents;}
    return status;
  }

  /* ---------- 主题 / 排版 ---------- */
  function applyTheme() { document.documentElement.setAttribute("data-theme", state.theme); document.querySelector('meta[name="theme-color"]').content=state.theme==="dark"?"#191919":"#fcfcfb"; const toggle=$("#themeBtn"); if(toggle){toggle.setAttribute("aria-label",state.theme==="dark"?"切换到浅色主题":"切换到深色主题");toggle.title=toggle.getAttribute('aria-label');} }
  function toggleTheme() { state.theme = state.theme === "dark" ? "light" : "dark"; localStorage.setItem("cadence-theme", state.theme); applyTheme(); }
  function applyListScrollMode(){document.body.dataset.listScrollMode=state.listScrollMode;const toggle=$('#listScrollToggle');if(toggle){toggle.setAttribute('aria-pressed',String(state.listScrollMode==='inner'));toggle.title=state.listScrollMode==='page'?'整页滚动':'列表滚动';toggle.setAttribute('aria-label','切换滚动模式，当前为'+(state.listScrollMode==='page'?'整页滚动':'列表滚动'));const label=toggle.querySelector('.list-scroll-label');if(label)label.textContent=state.listScrollMode==='page'?'整页滚动':'列表滚动';}}
  // 默认：桌面=每日双栏，手机=极简；用户可手动切换（store 为 magazine/minimal 时优先）
  function effectiveLayout() {
    if (state.layout === "magazine" || state.layout === "minimal") return state.layout;
    return window.matchMedia("(min-width:768px)").matches ? "magazine" : "minimal";
  }
  function updateStyleUI() {
    const lay = effectiveLayout();
    const popup = $("#stylePopup");
    if (popup) popup.querySelectorAll("[data-layout]").forEach((b) => b.classList.toggle("active", b.dataset.layout === lay));
    const name = lay === "magazine" ? "每日双栏" : "极简列表";
    const sb = $("#styleBtn"); if (sb) sb.title = "展示样式：" + name;
  }

  /* ---------- 日期格式化 ---------- */
  function fmtFull(k) {
    if (!k) return "";
    const [y, m, d] = k.split("-"); const dt = new Date(Number(y), Number(m) - 1, Number(d));
    const wk = ["日", "一", "二", "三", "四", "五", "六"][dt.getDay()];
    return `${y}年${m}月${d}日 周${wk}`;
  }
  function updateDateBar() { const el = $("#calDateLabel"); if (el) { const [year,month,day]=state.selDate.split('-');const date=new Date(Number(year),Number(month)-1,Number(day)),weekday=['日','一','二','三','四','五','六'][date.getDay()];el.innerHTML=UI.sanitizeHtml(`<strong>周${weekday}</strong>`);el.title=fmtFull(state.selDate)+'，点击展开/收起日历'; }const sticky=$("#dailyStickyDate");if(sticky)sticky.textContent=state.selDate; }
  function captureVisibleInlinePlanDrafts(box=$("#planList")){
    if(!box)return;
    for(const form of box.querySelectorAll('[data-inline-editor]')){const editing=state.inlinePlanDrafts.get(form.dataset.inlineEditor);if(!editing||editing.skipCaptureOnce){if(editing)editing.skipCaptureOnce=false;continue;}for(const field of form.querySelectorAll('[name]'))if(field.name&&field.name!=='status')setInlineDraftField(editing,field.name,field.type==='checkbox'?field.checked:field.name==='project_id'&&field.value===KEEP_PROJECT?editing.initialProjectId:field.value);}
  }
  function setInlineDraftField(editing,field,value){
    if(!editing||!field)return;
    const normalized=field==='urgent'?!!value:field==='project_id'?String(value||''):String(value==null?'':value);
    if(field==='content'){editing.draft.content=normalized;if(normalized===editing.baseText)editing.dirtyFields.delete(field);else editing.dirtyFields.add(field);return;}
    editing.draft[field]=normalized;
    const baseValue=field==='urgent'?!!editing.base.urgent:field==='project_id'?String(editing.base.project_id||''):String(editing.base[field]==null?'':editing.base[field]);
    if(normalized===baseValue)editing.dirtyFields.delete(field);else editing.dirtyFields.add(field);
  }
  async function selectDate(k) {
    if(!k)return;captureVisibleInlinePlanDrafts();state.inlinePlanEdit=null;UI.flushDrafts();await Daily.flush(); exitEditMode(); resetForm();
    state.selDate = k; UI.restoreDraft("plan/"+k,["fContent","fNote","fProj"]);state.formProjectId=$("#fProj")&&$("#fProj").value||"";updateDateBar();updatePlanStatusCaption($("#fProj")&&$("#fProj").value,k);
    if (cal) cal.setSelected(k);
    renderPlanList();
  }
  function toggleCal(open) {
    state.calOpen = !!open || state.calPinned;
    open=state.calOpen;
    const pop = $("#calPop"); if (pop) pop.hidden = !open;
    if(Daily&&Daily.setCalendarState)Daily.setCalendarState(open);
    const tg = $("#calToggle"); if (tg) { tg.textContent="展开日历";tg.setAttribute("aria-pressed",String(state.calPinned));tg.title=state.calPinned?"取消固定，恢复临时选日":"保持日历展开，选择日期后不收起"; }
    const label=$("#calDateLabel");if(label)label.setAttribute("aria-expanded",String(open));
    const close=$('#calClose');if(close){close.textContent='收起日历';close.setAttribute('aria-label',state.calPinned?'关闭日历并取消固定':'关闭日历');}
    const stickyLabel=$("#dailyStickyCalendarLabel");if(stickyLabel)stickyLabel.setAttribute("aria-expanded",String(open));
    const stickyPin=$("#dailyStickyPin");if(stickyPin){stickyPin.textContent='展开日历';stickyPin.setAttribute("aria-pressed",String(state.calPinned));stickyPin.title=state.calPinned?"取消固定，恢复临时选日":"保持日历展开，选择日期后不收起";}
    if (open && cal) cal.render();
  }

  /* ---------- 路由 ---------- */
  async function route() {
    if(projectStatusMenuCleanup)projectStatusMenuCleanup();
    captureVisibleInlinePlanDrafts();UI.flushDrafts();await Daily.flush();
    const h = (location.hash || "#/plan").replace("#/", "").split("?")[0];
    const validRoute=["plan", "gantt", "misc", "dashboard"].includes(h);
    if(state.route==="plan"&&h!=="plan")state.inlinePlanEdit=null;
    state.route = validRoute ? h : "plan";
    const routeParams=new URLSearchParams(location.hash.split('?')[1]||'');
    if(state.route==='gantt'&&routeParams.has('project'))state.ganttOptions.selectedProject=routeParams.get('project')||'';
    if(state.route==='gantt'&&routeParams.has('project'))state.ganttOptions.pendingProjectDetailFocus=routeParams.get('project')||'';
    if(state.route==='gantt'&&/^\d{4}-\d{2}-\d{2}$/.test(routeParams.get('date')||''))state.selDate=routeParams.get('date');
    if(!validRoute&&location.hash){history.replaceState(null,"",location.pathname+location.search+"#/plan");}
    document.querySelectorAll(".nav-pill").forEach((b) => b.classList.toggle("active", b.dataset.route === state.route));
    if(state.route==='gantt'||state.route==='dashboard')Daily.unmount();
    if (state.route === "plan") await renderPlan();
    else if (state.route === "gantt") await renderGanttView();
    else if (state.route === "misc") await renderMisc();
    else await renderDashboard();
    if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches)view.animate([{opacity:.86,transform:"translateY(4px)"},{opacity:1,transform:"translateY(0)"}],{duration:160,easing:"ease-out"});
  }

  /* ================= 计划视图 ================= */
  function resetForm() {
    const c = $("#fContent"), n = $("#fNote");
    if (c) c.value = ""; if (n) n.value = "";
    if($("#fStatus"))$("#fStatus").value="todo";if($("#fProj"))$("#fProj").value="";updatePlanStatusCaption('',state.selDate);
    state.formProjectId="";
  }
  function exitEditMode() {
    state.editingId = null;
    const b = $("#fAdd"); if (b) { b.classList.add("add-action"); b.innerHTML = UI.addIcon; b.setAttribute("aria-label", "添加计划"); b.title = "添加计划"; }
    const c = $("#fCancel"); if (c) c.hidden = true;
  }
  async function startEdit(id) {
    const p = await Store.get("daily_plans", id);
    if (!p) return;
    $("#fContent").value = p.content || "";
    if($("#fStatus"))$("#fStatus").value = p.status || "todo";
    $("#fNote").value = p.completion_note || "";
    $("#fProj").value = p.project_id || "";
    state.formProjectId=p.project_id||"";
    updatePlanStatusCaption(p.project_id||'',p.date);
    state.editingId = id;
    const fields=$(".plan-fields");if(fields)fields.open=true;
    const b = $("#fAdd"); if (b) { b.classList.remove("add-action"); b.textContent = "保存修改"; b.setAttribute("aria-label", "保存修改"); b.title = "保存修改"; }
    const c = $("#fCancel"); if (c) c.hidden = false;
    const focusField = $("#fNote") || $("#fContent"); if (focusField) { focusField.focus(); if (typeof focusField.setSelectionRange === 'function') { const end = focusField.value.length; focusField.setSelectionRange(end,end); } }
  }

  async function renderPlan() {
    state.editingId=null;state.inlinePlanEdit=null;state.editingTplId=null;state.editingTplGroup=null;state.editingTplDraft=null;state.calOpen=false;
    const renderId=++planRenderVersion,routeAtStart=state.route;let projects=[],projectEvents=[];state.projectEvents=projectEvents;
    const planHtml = `
      <div class="plan-wrap">
        <section class="plan-main">
          <div class="date-bar">
            <div class="date-step-group"><button class="icon-btn" id="calPrev" aria-label="前一天"><svg aria-hidden="true" viewBox="0 0 24 24" focusable="false"><path d="m15 18-6-6 6-6"/></svg></button>
            <button class="cal-date" id="calDateLabel" title="点击展开/收起日历"></button>
            <button class="icon-btn" id="calNext" aria-label="后一天"><svg aria-hidden="true" viewBox="0 0 24 24" focusable="false"><path d="m9 18 6-6-6-6"/></svg></button></div>
            <button class="icon-btn" id="calToday">今天</button>
            <button class="ghost-btn" id="copyYesterdayPlans" type="button">使用昨日计划</button>
            <button class="ghost-btn" id="tplQuickApply" type="button">使用模板</button>
            <button class="ghost-btn" id="calToggle" aria-pressed="false" aria-controls="calPop">固定展开</button>
          </div>
          <div class="cal-pop" id="calPop" hidden>
            <div class="cal-pop-head">
              <button class="icon-btn" id="calPrevY" aria-label="上一年" title="上一年">&lt;&lt;</button>
              <button class="icon-btn" id="calPrevM" aria-label="上个月" title="上个月">‹</button>
              <span class="cal-month" id="calMonth"></span>
              <button class="icon-btn" id="calNextM" aria-label="下个月" title="下个月">›</button>
              <button class="icon-btn" id="calNextY" aria-label="下一年" title="下一年">&gt;&gt;</button>
            </div>
            <div class="cal-pop-today"><button class="ghost-btn" id="calTodayM">今天</button><button class="ghost-btn" id="calClose" aria-label="关闭日历并取消固定" title="关闭日历并取消固定">收起日历</button></div>
            <div class="cal-grid" id="calGrid"></div>
          </div>

          <div class="sub" id="planDate"></div>
          <div class="add-row plan-create-row">
            <input class="input" id="fContent" placeholder="任务内容 / 今日执行记录" aria-label="任务"/>
            <input class="input" id="fNote" placeholder="完成说明（可选）"/>
            <select class="input" id="fProj" aria-label="所属项目"><option value="">（独立任务）</option></select>
            ${UI.addButton('id="fAdd"','添加计划')}
            <button class="btn" id="fCancel" hidden>取消</button>
          </div>
          <div class="row-actions"><span class="meta" id="planCount"></span></div>
          <div id="planList"></div>

          <section class="recur">
            <div class="sec-h"><h2>重复安排</h2>
              <button class="ghost-btn" id="genWeek">生成本周</button>
              <button class="ghost-btn" id="gen14">生成未来14天</button>
            </div>
            <div id="recurList"></div>
            ${UI.addButton('id="rAdd"','添加重复安排')}
          </section>

          <section class="card tpl">
            <div class="sec-h"><h2>计划模板</h2>
              <button class="ghost-btn" id="tplApplyAll">应用到当日</button>
              <button class="ghost-btn" id="tplSaveDay">保存当日为模板</button>
              ${UI.addButton('id="tplNewGroup"','新建模板组')}
            </div>
            
            <div id="tplList"></div>
          </section>
        </section>
      </div>`;
    view.innerHTML = UI.sanitizeHtml(planHtml);
    Daily.mount(view,()=>state.selDate);
    const loaded=await Promise.all([Store.list("projects"),Store.list("project_status_events")]);if(renderId!==planRenderVersion||state.route!==routeAtStart)return;projects=loaded[0];projectEvents=loaded[1];state.projectEvents=projectEvents;
    $("#fContent").setAttribute("aria-label","任务内容");
    $("#fContent").placeholder="任务内容 / 今日执行记录";
    $("#fContent").addEventListener("keydown",e=>{if(e.isComposing)return;if(e.key==="Enter")$("#fAdd").click();if(e.key==="Escape"){exitEditMode();resetForm();}});

    const plansAll = await Store.list("daily_plans");
    const dateSet = new Set(plansAll.map((p) => p.date));
    $("#fProj").innerHTML = UI.sanitizeHtml(projectOptionsHtml(projects,''));

    UI.bindDraft(()=>"plan/"+state.selDate,["fContent","fNote","fProj"]);
    state.formProjectId=$('#fProj').value||'';updatePlanStatusCaption($('#fProj').value,state.selDate);
    updateDateBar();
    cal = Cal.create({
      grid: $("#calGrid"), title: $("#calMonth"), prevBtn: $("#calPrevM"), nextBtn: $("#calNextM"), prevYearBtn: $("#calPrevY"), nextYearBtn: $("#calNextY"), backTodayBtn: $("#calTodayM"),
      hasDataForDate: (k) => dateSet.has(k),
      onDateSelected: async (k) => { try { await selectDate(k); toggleCal(state.calPinned); } catch(e) { UI.notify("保存失败",e.message); } },
      todayText: UI.todayKey(),
    });
    cal.setSelected(state.selDate);
    toggleCal(state.calPinned);

    $("#calPrev").addEventListener("click", () => selectDate(UI.addDays(state.selDate, -1)));
    $("#calNext").addEventListener("click", () => selectDate(UI.addDays(state.selDate, 1)));
    $("#calToday").addEventListener("click", () => selectDate(UI.todayKey()));
    $("#calDateLabel").addEventListener("click", () => toggleCal(!state.calOpen));
    $("#calToggle").addEventListener("click", () => { state.calPinned=!state.calPinned;localStorage.setItem("cadence-calendar-pinned",String(state.calPinned));toggleCal(state.calPinned); });
    $("#calClose").addEventListener("click", () => { state.calPinned=false;localStorage.setItem("cadence-calendar-pinned","false");toggleCal(false); });

    // 新计划只保存任务正文与可选项目；关联项目状态按生效日写入项目事件。
    $("#fAdd").addEventListener("click", async event => {
      if(state.editingId){UI.notify('Cadence','请使用计划条目的编辑操作');return;}
      const options=[['','独立任务'],...activeProjectChoices(projects).map(project=>[project.id,project.name])];
      const values=await UI.editForm('添加计划',[{name:'content',label:'任务内容',type:'textarea',rows:2,focus:true},{name:'completion_note',label:'完成说明（可选）',type:'textarea',rows:3},{name:'urgent',label:'紧急',type:'checkbox',value:false},{name:'project_id',label:'项目（可选）',type:'select',options},{name:'status',label:'项目状态',type:'select',value:'todo',options:[['todo','未开始'],['doing','进行中'],['done','已完成'],['paused','搁置']],showWhen:{field:'project_id',value:'__nonempty__'}}],{anchor:event,onFieldChange:(form,name)=>{if(name==='project_id'&&form.elements.project_id.value)form.elements.status.value=linkedProjectStatus(form.elements.project_id.value,state.selDate,state.projectEvents).status||'todo';}});if(!values)return;
      const content=values.content.trim(),project_id=values.project_id||'',projectStatus=project_id?values.status||'todo':'todo',status=project_id?projectPlanSnapshotStatus(projectStatus):'todo';
      if(!content&&!project_id){UI.notify('Cadence','请填写任务内容或选择项目');return;}
      try{if(project_id)await setProjectStatusIfChanged(project_id,state.selDate,projectStatus,'daily_plan_create','');await Store.prependDailyRecord('daily_plans',{date:state.selDate,category:'',content,status,urgent:!!values.urgent,completion_note:values.completion_note.trim(),day_completion:'open',project_id,sync_status:'local'});const all=await Store.list('daily_plans'),set=new Set(all.map(p=>p.date));if(cal)cal.setHasData(k=>set.has(k));renderPlanList();}catch(error){UI.notify('保存失败',error.message);}
    });
    $('#copyYesterdayPlans').addEventListener('click',async()=>{
      const targetDate=state.selDate,sourceDate=UI.addDays(targetDate,-1),source=Domain().sortPlansByOrder(await Store.list('daily_plans',{date:sourceDate}),sourceDate);
      if(state.selDate!==targetDate)return;
      if(!source.length){UI.notify('Cadence','昨日没有计划');return;}
      const [target,events]=await Promise.all([Store.list('daily_plans',{date:targetDate}),Store.list('project_status_events')]);if(state.selDate!==targetDate)return;
      const orderedTarget=Domain().sortPlansByOrder(target,targetDate);let nextOrder=Math.max(-1,...orderedTarget.map(plan=>Number.isFinite(plan.sort_order)?plan.sort_order:-1))+1;
      for(const plan of orderedTarget)if(!Number.isFinite(plan.sort_order))await Store.put('daily_plans',Object.assign({},plan,{sort_order:nextOrder++,updated_at:Date.now(),sync_status:'local'}));
      for(const plan of source){const project_id=plan.project_id||'',status=project_id?projectPlanSnapshotStatus(linkedProjectStatus(project_id,targetDate,events).status||'todo'):(plan.status||'todo');await Store.put('daily_plans',{date:targetDate,category:plan.category||'',content:plan.content||'',status,urgent:!!plan.urgent,completion_note:'',day_completion:'open',project_id,sort_order:nextOrder++,sync_status:'local'});}
      if(state.selDate===targetDate){renderPlanList();UI.notify('Cadence',`已从 ${sourceDate} 追加 ${source.length} 条计划`);}
    });
    $('#tplQuickApply').addEventListener('click',event=>openTemplatePicker(event,state.selDate));
    $("#fCancel").addEventListener("click", () => { exitEditMode(); resetForm(); renderPlanList(); });

    $("#rAdd").addEventListener("click",async event=>{
      const dayOptions=[['1','周一'],['2','周二'],['3','周三'],['4','周四'],['5','周五'],['6','周六'],['0','周日']],projectOptions=[['','独立任务'],...activeProjectChoices(projects).map(project=>[project.id,project.name])];
      const values=await UI.editForm('添加重复安排',[{name:'freq',label:'频率',type:'select',value:'daily',options:[['daily','每天'],['weekly','每周'],['monthly','每月']]},{name:'interval',label:'间隔',type:'number',value:'1',min:1,required:true},{name:'days',label:'重复星期',type:'multiselect',options:dayOptions,showWhen:{field:'freq',value:'weekly'}},{name:'dom',label:'每月日期',type:'number',min:1,max:31,showWhen:{field:'freq',value:'monthly'}},{name:'content',label:'任务内容',focus:true},{name:'urgent',label:'紧急',type:'checkbox',value:false},{name:'project_id',label:'项目（可选）',type:'select',options:projectOptions},{name:'anchor_date',label:'起始日期',type:'date',value:state.selDate,required:true}],{anchor:event});if(!values)return;
      const project_id=values.project_id||'',content=values.content.trim();if(!content&&!project_id){UI.notify('Cadence','请填写任务内容或选择项目');return;}try{await Store.put('recurring',{freq:values.freq,interval:Number(values.interval)||1,days:values.days||'',dom:values.dom?Number(values.dom):'',category:'',content,urgent:!!values.urgent,status:project_id?projectPlanSnapshotStatus(linkedProjectStatus(project_id,values.anchor_date,state.projectEvents).status||'todo'):'todo',project_id,anchor_date:values.anchor_date,enabled:true,sync_status:'local'});await renderRecur();}catch(error){UI.notify('保存失败',error.message);}
    });
    $("#genWeek").addEventListener("click", async () => { const r = await generateRecurring(UI.addDays(state.selDate, -((new Date(state.selDate+"T12:00:00").getDay()+6)%7)), UI.addDays(state.selDate, 6-((new Date(state.selDate+"T12:00:00").getDay()+6)%7))); await renderRecur(); renderPlanList(); UI.notify("Cadence", recurringResultText(r)); });
    $("#gen14").addEventListener("click", async () => { const r = await generateRecurring(state.selDate, UI.addDays(state.selDate, 13)); await renderRecur(); renderPlanList(); UI.notify("Cadence", recurringResultText(r)); });
    await renderRecur();

    // ---------- 模板分组 ----------
    $("#tplApplyAll").addEventListener("click", async () => {
      const [groups,tpls] = await Promise.all([Store.list("template_groups"),Store.list("templates")]);
      const ordered=orderedTemplateGroups(groups,tpls).flatMap(group=>Domain().sortTemplatesByOrder(tpls,group.id));
      if (!ordered.length) { UI.notify("Cadence", "还没有模板"); return; }
      const r = await applyTemplatesToDate(ordered, state.selDate);
      renderPlanList();
      UI.notify("Cadence", `已应用 ${r.added} 条`+(r.archivedSkip?`；跳过 ${r.archivedSkip} 条已归档项目`:"")+(r.missingProjectSkip?`；跳过 ${r.missingProjectSkip} 条原项目已删除的模板`:""));
    });
    $("#tplSaveDay").addEventListener("click", async event => {
      const values=await UI.editForm('保存当日为模板',[{name:'name',label:'组名',required:true,focus:true}],{anchor:event});if(!values)return;
      const [rawPlans,groups,templates]=await Promise.all([Store.list('daily_plans',{date:state.selDate}),Store.list('template_groups'),Store.list('templates')]);
      const plans=Domain().sortPlansByOrder(rawPlans,state.selDate);
      if(!plans.length){UI.notify('Cadence','所选日没有计划');return;}
      const order=groups.reduce((max,item)=>Math.max(max,Number(item.order)||0),0),group=await Store.put('template_groups',{name:values.name.trim(),order:order+1,sync_status:'local'});
      for(const [index,plan] of plans.entries())await Store.put('templates',{group_id:group.id,category:plan.category||'',content:plan.content||'',urgent:!!plan.urgent,project_id:plan.project_id||'',sort_order:index,order:templates.length+index+1,sync_status:'local'});
      state.tplExpanded.add(group.id);await renderTemplates();
    });
    $("#tplNewGroup").addEventListener("click", async event => {
      const values=await UI.editForm('新建模板组',[{name:'name',label:'组名',required:true,focus:true}],{anchor:event});if(!values)return;
      const groups=await Store.list('template_groups'),maxOrder=groups.reduce((m,g)=>Math.max(m,Number(g.order)||0),0),g=await Store.put('template_groups',{name:values.name.trim(),order:maxOrder+1,sync_status:'local'});state.tplExpanded.add(g.id);await renderTemplates();
    });
    await renderTemplates();

    renderPlanList();
  }

  /* ---------- 模板分组：渲染 / 交互 ---------- */
  async function renderTemplates() {
    const [groups,tpls,projects] = await Promise.all([Store.list("template_groups"),Store.list("templates"),Store.list("projects")]);
    groups.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || (a.updated_at || 0) - (b.updated_at || 0));
    const box = $("#tplList");
    if (!box) return;
    if (!groups.length) { box.innerHTML = UI.sanitizeHtml(`<div class="empty">还没有模板组。点右上角的「+」创建第一个分组。</div>`); return; }
    const active=document.activeElement,editingRoot=active&&active.closest&&active.closest('[data-tpl-editor]');
    const focusState=editingRoot?{id:editingRoot.dataset.tplEditor,name:active.name,start:active.selectionStart,end:active.selectionEnd,scrollTop:(document.scrollingElement||document.body).scrollTop}:null;
    box.innerHTML = UI.sanitizeHtml(`<div class="tpl-groups">` + groups.map((g) => groupBlock(g, Domain().sortTemplatesByOrder(tpls,g.id),projects)).join("") + `</div>`);
    bindGroupEvents(box,projects);
    box.querySelectorAll('.tpl-group').forEach(group=>bindLongPressSort(group.querySelector('.tpl-grid'),'.tpl-entry',ids=>Store.reorderTemplates(group.dataset.gid,ids),renderTemplates));
    if(focusState){const editor=box.querySelector(`[data-tpl-editor="${CSS.escape(focusState.id)}"]`),field=editor&&editor.querySelector(`[name="${CSS.escape(focusState.name)}"]`);if(field){field.focus({preventScroll:true});if(typeof focusState.start==='number'&&field.setSelectionRange)field.setSelectionRange(focusState.start,focusState.end);(document.scrollingElement||document.body).scrollTop=focusState.scrollTop;}}
  }

  function orderedTemplateGroups(groups,templates){return (groups||[]).slice().sort((a,b)=>(Number(a.order)||0)-(Number(b.order)||0)||(a.updated_at||0)-(b.updated_at||0)).filter(group=>(templates||[]).some(template=>template.group_id===group.id));}

  function groupBlock(g, items, projects) {
    const expanded = state.tplExpanded.has(g.id);
    const renaming = state.renamingGroupId === g.id;
    const rows = `<div class="tpl-grid-scroll"><div class="tpl-grid">
      <div class="tpl-grid-heading"><span></span><span>任务</span><span>项目</span><span>操作</span></div>
      ${items.length?items.map(t=>tplRow2(t,projects)).join(""):'<div class="empty small tpl-grid-empty">空组，点击组名右侧的「+」添加条目。</div>'}
    </div></div>`;
    const nameHtml = `<span class="tpl-g-name">${UI.esc(g.name)}</span>`;
    const actionsHtml = `<button class="ghost-btn" data-gapply="${UI.esc(g.id)}">应用到所选日</button>
         ${UI.editButton(`data-grename="${UI.esc(g.id)}"`,'重命名模板组')}`;
    const entryActions = `${UI.addButton(`data-tadd="${UI.esc(g.id)}"`,'添加模板条目')}
         ${UI.trashButton(`data-gdel="${UI.esc(g.id)}"`,'删除模板组')}`;
    return `<div class="tpl-group" data-gid="${UI.esc(g.id)}">
      <div class="tpl-g-head">
        <button class="tpl-caret ${expanded ? "open" : ""}" data-gtoggle="${UI.esc(g.id)}" title="折叠/展开">▸</button>
        ${nameHtml}
        <span class="meta">${items.length} 条</span>
        <span class="tpl-g-actions">${actionsHtml}</span>
        <span class="tpl-g-entry-actions">${entryActions}</span>
      </div>
      <div class="tpl-g-body" ${expanded ? "" : "hidden"}>
        ${rows}
      </div>
    </div>`;
  }

  function bindGroupEvents(box,projects) {
    box.querySelectorAll('[data-tdelete]').forEach(b=>b.addEventListener('click',async event=>{event.preventDefault();event.stopPropagation();if(!await UI.confirmDelete('删除模板条目','该模板条目将被删除。'))return;await Store.remove('templates',b.dataset.tdelete);await renderTemplates();}));
    box.querySelectorAll("[data-gtoggle]").forEach((b) => b.addEventListener("click", () => {
      const id = b.dataset.gtoggle;
      if (state.tplExpanded.has(id)) state.tplExpanded.delete(id); else state.tplExpanded.add(id);
      renderTemplates();
    }));
    box.querySelectorAll("[data-gdel]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.gdel;
      const items = await Store.list("templates", { group_id: id });
      if(!await UI.confirmDelete('删除模板组','将同时删除组内 '+items.length+' 条模板。'))return;
      for (const t of items) await Store.remove("templates", t.id); // 级联删除组内条目
      await Store.remove("template_groups", id);
      state.tplExpanded.delete(id);
      if (state.editingTplGroup === id) { state.editingTplId = null; state.editingTplGroup = null; state.editingTplDraft=null; }
      UI.notify("Cadence", "已删除模板组及其中 " + items.length + " 条");
      await renderTemplates();
    }));
    box.querySelectorAll("[data-gapply]").forEach((b) => b.addEventListener("click", () => applyGroup(b.dataset.gapply)));
    box.querySelectorAll("[data-grename]").forEach((b) => b.addEventListener("click", async event => {const g=await Store.get("template_groups",b.dataset.grename);if(!g)return;const values=await UI.editForm('重命名模板组',[{name:'name',label:'组名',value:g.name,required:true,focus:true}],{anchor:event});if(!values)return;await Store.put('template_groups',Object.assign({},g,{name:values.name.trim(),updated_at:Date.now(),sync_status:'local'}));await renderTemplates();}));

    box.querySelectorAll("[data-tapply]").forEach((b) => b.addEventListener("click", () => applyTemplate(b.dataset.tapply)));
    box.querySelectorAll('.tpl-entry[data-template-entry]').forEach(row=>{
      row.addEventListener('dblclick',event=>{if(event.target.closest('button,input,select,textarea,[contenteditable="true"]'))return;if(row.dataset.suppressDblClick==='true'){delete row.dataset.suppressDblClick;return;}startEditTpl(row.dataset.templateEntry,event);});
      row.addEventListener('keydown',event=>{if(event.target===row&&event.key==='Enter'){event.preventDefault();startEditTpl(row.dataset.templateEntry,event);}});
    });

    box.querySelectorAll("[data-tadd]").forEach(b=>b.addEventListener('click',async event=>{
      const gid=b.dataset.tadd,active=activeProjectChoices(projects),options=[['','独立任务'],...active.map(project=>[project.id,project.name])];
      const values=await UI.editForm('添加模板条目',[{name:'content',label:'任务内容',focus:true},{name:'urgent',label:'紧急',type:'checkbox',value:false},{name:'project_id',label:'项目（可选）',type:'select',options}],{anchor:event});if(!values)return;
      if(!values.content.trim()&&!values.project_id){UI.notify('Cadence','请填写任务内容或选择项目');return;}
      const all=await Store.list('templates'),maxOrder=all.reduce((m,t)=>Math.max(m,Number(t.order)||0),0),groupRows=Domain().sortTemplatesByOrder(all,gid),sort_order=Math.max(-1,...groupRows.map(item=>Number(item.sort_order)).filter(Number.isFinite))+1;await Store.put('templates',{group_id:gid,category:'',content:values.content.trim(),urgent:!!values.urgent,project_id:values.project_id||'',sort_order,order:maxOrder+1,sync_status:'local'});state.tplExpanded.add(gid);await renderTemplates();
    }));
  }

  function bindLongPressSort(container,selector,save,refresh){
    if(!container)return;
    const binding=container._cadenceSortBinding||(container._cadenceSortBinding={save,refresh});binding.save=save;binding.refresh=refresh;
    if(container.dataset.sortBound)return;container.dataset.sortBound='true';
    let press=null,timer=null,dragging=false,scrollFrame=0,lastPoint=null;const suppressedClicks=new WeakMap();
    const suppressRowDoubleClick=item=>{if(!item)return;item.dataset.suppressDblClick='true';setTimeout(()=>{if(item.dataset.suppressDblClick==='true')delete item.dataset.suppressDblClick;},500);};
    const moveToPoint=point=>{if(!dragging||!container.isConnected||!point)return;const target=document.elementFromPoint(point.x,point.y)?.closest(selector);if(!target||target===press.item||target.parentElement!==press.item.parentElement)return;const rect=target.getBoundingClientRect(),after=point.y>=rect.top+rect.height/2;if(after&&press.item===target.nextElementSibling||!after&&press.item===target.previousElementSibling)return;target.parentElement.insertBefore(press.item,after?target.nextSibling:target);};
    const scrollCandidates=()=>{const result=[];for(let node=container;node&&node!==document.body;node=node.parentElement){const style=getComputedStyle(node);if(/auto|scroll|overlay/.test(style.overflowY)&&node.scrollHeight>node.clientHeight+1)result.push(node);}const root=document.scrollingElement||document.documentElement;if(root&&root.scrollHeight>root.clientHeight+1&&!result.includes(root))result.push(root);return result;};
    const autoScroll=()=>{scrollFrame=0;if(!dragging||!press)return;if(!container.isConnected){finish(true);return;}if(!lastPoint)return;const edge=42,candidates=scrollCandidates();let moved=false;for(const node of candidates){const rect=node===document.scrollingElement||node===document.documentElement?{top:0,bottom:innerHeight}:node.getBoundingClientRect();let direction=lastPoint.y<rect.top+edge?-1:lastPoint.y>rect.bottom-edge?1:0;if(!direction)continue;const max=node.scrollHeight-node.clientHeight,canMove=direction<0?node.scrollTop>0:node.scrollTop<max-1;if(!canMove)continue;const distance=Math.max(2,Math.min(18,Math.round((edge-Math.min(Math.abs(lastPoint.y-rect.top),Math.abs(rect.bottom-lastPoint.y)))*.45)));node.scrollTop+=direction*distance;moved=true;break;}if(moved){moveToPoint(lastPoint);scrollFrame=requestAnimationFrame(autoScroll);}};
    const startAutoScroll=()=>{if(!scrollFrame&&dragging)scrollFrame=requestAnimationFrame(autoScroll);};
    const stopAutoScroll=()=>{if(scrollFrame)cancelAnimationFrame(scrollFrame);scrollFrame=0;};
    const startDrag=()=>{if(!press)return;clearTimeout(timer);timer=null;dragging=true;suppressRowDoubleClick(press.item);lastPoint={x:press.x,y:press.y};press.item.classList.add('is-dragging');try{container.setPointerCapture(press.pointerId);}catch{}startAutoScroll();};
    const finish=async(cancelled)=>{
      clearTimeout(timer);timer=null;stopAutoScroll();lastPoint=null;
      if(!press)return;
      const origin=press.item,pointerId=press.pointerId;press=null;
      if(dragging){dragging=false;origin.classList.remove('is-dragging');const prior=suppressedClicks.get(origin);if(prior)origin.removeEventListener('click',prior,true);const suppressClick=click=>{click.preventDefault();click.stopPropagation();click.stopImmediatePropagation();origin.removeEventListener('click',suppressClick,true);suppressedClicks.delete(origin);};suppressedClicks.set(origin,suppressClick);origin.addEventListener('click',suppressClick,true);setTimeout(()=>{if(suppressedClicks.get(origin)===suppressClick){origin.removeEventListener('click',suppressClick,true);suppressedClicks.delete(origin);}},350);try{if(container.hasPointerCapture(pointerId))container.releasePointerCapture(pointerId);}catch{}if(cancelled||!container.contains(origin)){await binding.refresh();return;}const ids=[...container.querySelectorAll(selector)].map(item=>item.dataset.planEntry||item.dataset.templateEntry||item.dataset.doneEntry);try{await binding.save(ids);await binding.refresh();}catch(error){if(String(error&&error.message).includes('完整匹配当前范围'))UI.notify('列表已变化','列表已刷新，请重新排序');else UI.notify('排序未保存',error.message);await binding.refresh();}}
    };
    container.addEventListener('pointerdown',event=>{
      if(event.button!==0)return;
      if(container.id==='doneList'&&$('#doneSearch')?.value.trim())return;
      const item=event.target.closest(selector);if(!item)return;
      const pendingClick=suppressedClicks.get(item);if(pendingClick){item.removeEventListener('click',pendingClick,true);suppressedClicks.delete(item);}
      const handle=event.target.closest('[data-sort-handle],[data-done-handle]');
      if(!handle&&event.target.closest('button,input,select,textarea,[contenteditable="true"]'))return;
      press={item,pointerId:event.pointerId,x:event.clientX,y:event.clientY};lastPoint={x:event.clientX,y:event.clientY};dragging=false;
      if(handle){event.preventDefault();startDrag();return;}
      timer=setTimeout(startDrag,400);
    });
    container.addEventListener('pointermove',event=>{
      if(!press||press.pointerId!==event.pointerId)return;
      if(!dragging&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>8){suppressRowDoubleClick(press.item);clearTimeout(timer);timer=null;press=null;return;}
      if(!dragging)return;
      event.preventDefault();lastPoint={x:event.clientX,y:event.clientY};moveToPoint(lastPoint);startAutoScroll();
    });
    container.addEventListener('pointerup',event=>{if(press&&press.pointerId===event.pointerId)finish(false);});
    container.addEventListener('pointercancel',event=>{if(press&&press.pointerId===event.pointerId)finish(true);});
    container.addEventListener('lostpointercapture',event=>{if(press&&press.pointerId===event.pointerId)finish(true);});
  }

  function tplRow2(t,projects) {
    const project=t.project_id?(projects||[]).find(p=>p.id===t.project_id):null;
    const content=taskText(t,project)|| (t.project_id?'未指定当日任务':'（独立任务缺少内容）');
    const projectLabel=t.project_id?(project?project.name:'原项目已删除'):'独立任务';
    const rowProjectLabel=projectLabel;
    return `<div class="tpl-entry${t.urgent?' plan-urgent':''}" data-template-entry="${UI.esc(t.id)}" tabindex="0" aria-haspopup="dialog">
      <div class="t-row"><button class="sort-handle" type="button" data-sort-handle aria-label="拖动排序"><span aria-hidden="true"><i></i><i></i><i></i></span></button><span class="p-content">${t.urgent?'<span class="urgent-label">紧急</span> ':''}${UI.esc(content)}</span><span class="meta template-project${project&&project.archived?' project-name-status status-todo status-archived':''}">${UI.esc(rowProjectLabel)}</span>
        <span class="template-actions"><button class="ghost-btn" data-tapply="${UI.esc(t.id)}" title="应用到所选日">应用</button>${UI.trashButton(`data-tdelete="${UI.esc(t.id)}"`,'删除模板条目')}</span>
      </div>
    </div>`;
  }

  async function prefillRecurringFromTemplate(id,anchor){
    const template=await Store.get('templates',id);if(!template)return;
    const projects=await Store.list('projects'),project=projects.find(item=>item.id===template.project_id);
    if(template.project_id&&(!project||project.archived)){UI.notify('Cadence',project?'项目已归档，需恢复或解除关联':'项目已删除，需修复或解除关联');return;}
    const content=taskText(template,project);if(!content&&!project){UI.notify('Cadence','独立任务必须填写任务内容');return;}
    const values=await UI.editForm('添加重复安排',[{name:'freq',label:'频率',type:'select',value:'daily',options:[['daily','每天'],['weekly','每周'],['monthly','每月']]},{name:'interval',label:'间隔',type:'number',value:'1',min:1,required:true},{name:'days',label:'重复星期',type:'multiselect',options:[['1','周一'],['2','周二'],['3','周三'],['4','周四'],['5','周五'],['6','周六'],['0','周日']],showWhen:{field:'freq',value:'weekly'}},{name:'dom',label:'每月日期',type:'number',min:1,max:31,showWhen:{field:'freq',value:'monthly'}},{name:'content',label:'任务内容',value:content,required:!template.project_id,focus:true},{name:'urgent',label:'紧急',type:'checkbox',value:!!template.urgent},{name:'project_id',label:'项目（可选）',type:'select',value:template.project_id||'',options:[['','独立任务'],...activeProjectChoices(projects).map(item=>[item.id,item.name])]},{name:'anchor_date',label:'起始日期',type:'date',value:state.selDate,required:true}],{anchor});if(!values)return;
    const project_id=values.project_id||'';if(!values.content.trim()&&!project_id){UI.notify('Cadence','请填写任务内容或选择项目');return;}await Store.put('recurring',{freq:values.freq,interval:Number(values.interval)||1,days:values.days||'',dom:values.dom?Number(values.dom):'',category:'',content:values.content.trim(),urgent:!!values.urgent,status:project_id?projectPlanSnapshotStatus(linkedProjectStatus(project_id,values.anchor_date,state.projectEvents).status||'todo'):'todo',project_id,anchor_date:values.anchor_date,enabled:true,sync_status:'local'});await renderRecur();
  }

  // 每条模板都创建独立计划；重复任务文本和项目关联允许并存。
  async function applyTemplatesToDate(items, date) {
    const [events,projects] = await Promise.all([Store.list("project_status_events"),Store.list("projects")]);
    let added = 0, archivedSkip=0, missingProjectSkip=0;
    const existing=Domain().sortPlansByOrder(await Store.list('daily_plans',{date}),date);
    if(existing.length)await Store.reorderPlans(date,existing.map(plan=>plan.id));
    let nextOrder=existing.length;
    for (const t of items) {
      const project=projects.find(x=>x.id===t.project_id),task=taskText(t,project);
      if(t.project_id&&!project){missingProjectSkip++;continue;}
      if(project&&project.archived){archivedSkip++;continue;}
      const project_id=t.project_id||"",status=project_id?projectPlanSnapshotStatus(Domain().projectStatus(project_id,date,events).status||"todo"):"todo";
      await Store.put("daily_plans", { date, category:"", content: task, status, urgent:!!t.urgent, completion_note: "", day_completion:"open", project_id, sort_order:nextOrder++, sync_status: "local" });
      added++;
    }
    return { added, archivedSkip, missingProjectSkip };
  }
  async function applyTemplate(id,date=state.selDate) {
    const t = await Store.get("templates", id);
    if (!t) return;
    const r = await applyTemplatesToDate([t], date);
    if(state.selDate===date)renderPlanList();
    UI.notify("Cadence", "已应用到所选日"+(r.archivedSkip?`；跳过 ${r.archivedSkip} 条已归档项目，请恢复或解除关联`:"")+(r.missingProjectSkip?`；跳过 ${r.missingProjectSkip} 条原项目已删除的模板，请修复或解除关联`:""));
  }
  async function applyGroup(gid,date=state.selDate) {
    const items = Domain().sortTemplatesByOrder(await Store.list("templates", { group_id: gid }),gid);
    if (!items.length) { UI.notify("Cadence", "该组没有条目"); return; }
    const r = await applyTemplatesToDate(items, date);
    if(state.selDate===date)renderPlanList();
    UI.notify("Cadence", `已应用 ${r.added} 条`+(r.archivedSkip?`；跳过 ${r.archivedSkip} 条已归档项目，请恢复或解除关联`:"")+(r.missingProjectSkip?`；跳过 ${r.missingProjectSkip} 条原项目已删除的模板，请修复或解除关联`:""));
  }

  async function openTemplatePicker(anchor,date){
    const [groups,templates,projects]=await Promise.all([Store.list('template_groups'),Store.list('templates'),Store.list('projects')]);
    const orderedGroups=orderedTemplateGroups(groups,templates);
    if(!orderedGroups.length){UI.notify('Cadence','还没有模板');return;}
    const dialog=document.createElement('dialog');dialog.className='edit-dialog template-picker-dialog';
    dialog.innerHTML=UI.sanitizeHtml('<h2>使用模板</h2><input class="input" type="search" data-picker-search placeholder="搜索任务、项目或紧急" aria-label="搜索模板"><div class="template-picker-list" data-picker-list></div><div class="template-picker-preview" data-picker-preview-panel hidden></div><div class="dialog-actions"><button class="ghost-btn" type="button" data-picker-close>关闭</button></div>');
    const previewPanel=dialog.querySelector('[data-picker-preview-panel]');let previewTimer=null;
    const closePreview=()=>{clearTimeout(previewTimer);previewPanel.hidden=true;previewPanel.dataset.group='';dialog.querySelectorAll('[data-picker-preview]').forEach(button=>button.setAttribute('aria-expanded','false'));};
    const showPreview=(groupId,button)=>{clearTimeout(previewTimer);const group=orderedGroups.find(item=>item.id===groupId);if(!group)return;const rows=Domain().sortTemplatesByOrder(templates,group.id).map(template=>({template,project:projects.find(project=>project.id===template.project_id)}));previewPanel.innerHTML=UI.sanitizeHtml('<button class="ghost-btn template-preview-close" type="button" data-picker-preview-close>关闭预览</button>'+rows.map(({template,project})=>'<button class="template-picker-entry" type="button" data-picker-template="'+UI.esc(template.id)+'"><span>'+(template.urgent?'<span class="urgent-label">紧急</span> ':'')+UI.esc(taskText(template,project)||'未命名任务')+'</span><small>'+UI.esc(project?project.name:'独立任务')+'</small></button>').join('')||'<div class="empty">该组没有模板</div>');dialog.querySelectorAll('[data-picker-preview]').forEach(item=>item.setAttribute('aria-expanded',String(item===button)));previewPanel.dataset.group=groupId;previewPanel.hidden=false;const rect=button.getBoundingClientRect(),width=Math.min(360,window.innerWidth-24),maxHeight=Math.max(120,window.innerHeight-24);previewPanel.style.width=width+'px';previewPanel.style.maxHeight=maxHeight+'px';const height=Math.min(previewPanel.scrollHeight,maxHeight),right=rect.right+8,left=right+width<=window.innerWidth-12?right:rect.left-width-8>=12?rect.left-width-8:12;previewPanel.style.left=left+'px';previewPanel.style.top=(rect.bottom+height<=window.innerHeight-12?rect.bottom+4:Math.max(12,rect.top-height-4))+'px';};
    const render=query=>{
      const needle=String(query||'').trim().toLowerCase(),sections=[];
      for(const group of orderedGroups){
        const rows=Domain().sortTemplatesByOrder(templates,group.id).map(template=>({template,project:projects.find(project=>project.id===template.project_id)})).filter(({template,project})=>!needle||[group.name,taskText(template,project),project&&project.name,template.urgent?'紧急':''].some(value=>String(value||'').toLowerCase().includes(needle)));
        if(!rows.length)continue;
        sections.push('<section class="template-picker-group"><header><button class="template-picker-group-name" type="button" data-picker-preview="'+UI.esc(group.id)+'" aria-expanded="false">'+UI.esc(group.name)+'</button><button class="ghost-btn" type="button" data-picker-group="'+UI.esc(group.id)+'">应用此组</button></header></section>');
      }
      dialog.querySelector('[data-picker-list]').innerHTML=UI.sanitizeHtml(sections.join('')||'<div class="empty">没有匹配的模板</div>');
    };
    document.body.append(dialog);render('');dialog.showModal();
    dialog.querySelector('[data-picker-search]').addEventListener('input',event=>render(event.target.value));
    dialog.addEventListener('click',async event=>{const preview=event.target.closest('[data-picker-preview]'),one=event.target.closest('[data-picker-template]'),group=event.target.closest('[data-picker-group]');if(event.target.closest('[data-picker-close]')){dialog.close();return;}if(event.target.closest('[data-picker-preview-close]')){closePreview();return;}if(preview){showPreview(preview.dataset.pickerPreview,preview);return;}if(!one&&!group)return;const action=one?()=>applyTemplate(one.dataset.pickerTemplate,date):()=>applyGroup(group.dataset.pickerGroup,date);dialog.close();await action();});
    dialog.querySelector('[data-picker-list]').addEventListener('pointerover',event=>{const header=event.target.closest('.template-picker-group>header'),button=header&&header.querySelector('[data-picker-preview]');if(button)showPreview(button.dataset.pickerPreview,button);});
    dialog.querySelector('[data-picker-list]').addEventListener('pointerout',event=>{if(!event.target.closest('.template-picker-group>header')||event.relatedTarget===previewPanel||previewPanel.contains(event.relatedTarget))return;previewTimer=setTimeout(closePreview,250);});
    previewPanel.addEventListener('pointerenter',()=>clearTimeout(previewTimer));previewPanel.addEventListener('pointerleave',()=>{previewTimer=setTimeout(closePreview,250);});
    dialog.querySelector('[data-picker-list]').addEventListener('scroll',closePreview);
    dialog.addEventListener('focusin',event=>{const button=event.target.closest('[data-picker-preview]');if(button)showPreview(button.dataset.pickerPreview,button);});
    dialog.addEventListener('focusout',event=>{if(event.target.closest('[data-picker-preview]')){requestAnimationFrame(()=>{if(!previewPanel.contains(document.activeElement)&&!dialog.querySelector('[data-picker-list]').contains(document.activeElement))closePreview();});}});
    dialog.querySelector('[data-picker-search]').addEventListener('input',()=>closePreview());
    dialog.addEventListener('close',()=>{closePreview();dialog.remove();},{once:true});
    if(anchor&&anchor.focus)dialog.querySelector('[data-picker-search]').focus({preventScroll:true});
  }
  async function startEditTpl(id,anchor) {
    const t = await Store.get("templates", id);
    if (!t) return;
    const projects=await Store.list('projects');
    const project=projects.find(p=>p.id===t.project_id),choices=activeProjectChoices(projects),projectOptions=[['','独立任务'],...(t.project_id&&(!project||project.archived)?[[KEEP_PROJECT,'保留当前关联']]:[]),...choices.map(item=>[item.id,item.name])],projectValue=project&&!project.archived?t.project_id:t.project_id?KEEP_PROJECT:'';
      const values=await UI.editForm('编辑模板条目',[{name:'content',label:'任务',type:'textarea',value:taskText(t,project),focus:true},{name:'urgent',label:'紧急',type:'checkbox',value:!!t.urgent},{name:'project_id',label:'项目',type:'select',value:projectValue,options:projectOptions},...(t.project_id&&(!project||project.archived)?[{name:'project_note',type:'note',value:project?'原关联项目：'+project.name+'。未更改选择时保留关联。':'原项目已删除。未更改选择时保留原关联。'}]:[])],{anchor,extraActions:[{action:'repeat',label:'重复安排'}]});if(!values)return;if(values.__action==='repeat'){await prefillRecurringFromTemplate(id,anchor);return;}
    const content=values.content.trim(),project_id=values.project_id===KEEP_PROJECT?t.project_id:values.project_id||'';
    if(!content&&!project_id){UI.notify('Cadence','独立任务必须填写任务内容');return;}
    const orig=await Store.get('templates',id);if(!orig){UI.notify('Cadence','模板已变化，未保存编辑');state.editingTplId=null;state.editingTplGroup=null;state.editingTplDraft=null;await renderTemplates();return;}
    await Store.put('templates',Object.assign({},orig,{category:'',content,urgent:!!values.urgent,project_id,updated_at:Date.now(),sync_status:'local'}));
    await renderTemplates();
  }

  // 本地迁移：把游离（无 group_id）的模板挂到「默认模板」组
  async function migrateOrphanTemplates() {
    const groups = await Store.list("template_groups");
    const tpls = await Store.list("templates");
    const orphans = tpls.filter((t) => !t.group_id);
    if (!orphans.length) return;
    let def = groups.find((g) => g.name === "默认模板");
    if (!def) {
      const maxOrder = groups.reduce((m, g) => Math.max(m, Number(g.order) || 0), 0);
      def = await Store.put("template_groups", { name: "默认模板", order: maxOrder + 1, sync_status: "local" });
    }
    for (const t of orphans) {
      await Store.put("templates", Object.assign({}, t, { group_id: def.id, updated_at: Date.now(), sync_status: "local" }));
    }
  }

  async function renderPlanList(){
    const version=++listVersion,box=$("#planList");if(!box)return;
    captureVisibleInlinePlanDrafts(box);
    const scroller=document.scrollingElement||document.body,scrollTop=scroller.scrollTop;
    const date=state.selDate;
    const [rawRows,projects,dates,events,allPlans,dones]=await Promise.all([Store.list('daily_plans',{date}),Store.list('projects'),Store.dateKeys('daily_plans'),Store.list('project_status_events'),Store.list('daily_plans'),Store.list('done_today')]);if(version!==listVersion||!box.isConnected)return;const rows=Domain().sortPlansByOrder(rawRows,date);state.projectEvents=events;
    const stagnation=Domain().createStagnationIndex({projects,plans:allPlans,doneToday:dones,events},date);
    for(const plan of rows){const editing=state.inlinePlanDrafts.get(plan.id);if(!editing)continue;if(!editing.dirtyFields.has('content')){editing.draft.category=plan.category||'';editing.draft.content=plan.content||'';editing.base.category=plan.category||'';editing.base.content=plan.content||'';editing.baseText=taskText(plan,projects.find(item=>item.id===plan.project_id));}if(!editing.dirtyFields.has('completion_note')){editing.draft.completion_note=plan.completion_note||'';editing.base.completion_note=plan.completion_note||'';}if(!editing.dirtyFields.has('urgent')){editing.draft.urgent=!!plan.urgent;editing.base.urgent=!!plan.urgent;}if(!editing.dirtyFields.has('project_id')){editing.draft.project_id=plan.project_id||'';editing.base.project_id=plan.project_id||'';editing.initialProjectId=plan.project_id||'';editing.statusProjectId=plan.project_id||'';editing.baseProjectStatus=plan.project_id?(linkedProjectStatus(plan.project_id,plan.date,events).status||'todo'):null;}if(!editing.statusTouched&&plan.project_id)editing.statusValue=linkedProjectStatus(plan.project_id,plan.date,events).status||'todo';}
    const focused=document.activeElement,focusedForm=focused&&focused.closest&&focused.closest('[data-inline-editor]'),focusedEdit=focusedForm&&state.inlinePlanDrafts.get(focusedForm.dataset.inlineEditor);
    if(focusedEdit&&focused.name){focusedEdit.focusField=focused.name;if(typeof focused.selectionStart==='number'){focusedEdit.selectionStart=focused.selectionStart;focusedEdit.selectionEnd=focused.selectionEnd;}}
    const planCount=$('#dailyPlanCount')||$('#planCount');if(planCount)planCount.textContent=rows.length+' 项';$('#planDate').textContent='';
    const grid=$('.daily-grid');if(grid)grid.classList.toggle('single',effectiveLayout()==='minimal');
    box.innerHTML=UI.sanitizeHtml(rows.length?rows.map(p=>planRow(p,projects,false,null,events,state.inlinePlanDrafts.has(p.id),stagnation,date).replace('<div class="p-row ','<div data-plan-entry="'+UI.esc(p.id)+'" class="p-row ')).join(''):'<div class="empty">这一天还没有计划</div>');
    box.dataset.listScrollMode=state.listScrollMode;box.dataset.listExpanded=box.dataset.listExpanded||'false';
    updatePlanListPreview(box);
    if(cal)cal.setHasData(k=>dates.has(k));bindRowActions(box);bindLongPressSort(box,'.p-row',ids=>Store.reorderPlans(date,ids),renderPlanList);
    await Daily.refresh();for(const list of document.querySelectorAll('#planList,#doneList,#learningList')){list.dataset.listScrollMode=state.listScrollMode;if(!list.dataset.listExpanded)list.dataset.listExpanded='false';}applyListScrollMode();if(Daily&&Daily.applyListModes)Daily.applyListModes();const doneList=$('#doneList');if(doneList)bindLongPressSort(doneList,'[data-done-entry]',ids=>Store.reorderDone(date,ids),()=>Daily.refresh());scroller.scrollTop=scrollTop;
  }
  function updatePlanListPreview(box=$('#planList')){if(!box)return;box.querySelectorAll('[data-plan-entry]').forEach((row,index)=>row.hidden=state.listScrollMode==='page'&&box.dataset.listExpanded!=='true'&&index>=6);let control=box.querySelector('[data-plan-expand-toggle]');if(state.listScrollMode!=='page'||box.querySelectorAll('[data-plan-entry]').length<=6){if(control)control.remove();return;}if(!control){control=document.createElement('button');control.type='button';control.className='list-expand-toggle';control.dataset.planExpandToggle='';box.append(control);}control.textContent=box.dataset.listExpanded==='true'?'收起':'展开全部';control.setAttribute('aria-expanded',box.dataset.listExpanded==='true');control.onclick=()=>{box.dataset.listExpanded=box.dataset.listExpanded==='true'?'false':'true';updatePlanListPreview(box);};}

  async function generateRecurring(from,to){if(typeof Store.generateRecurringDetailed==='function')return Store.generateRecurringDetailed(from,to);return{made:await Store.generateRecurring(from,to),skippedArchived:0,skippedUnavailable:0};}
  function recurringResultText(result){return '手动生成 '+(result.made||0)+' 条计划'+(result.skippedArchived?`；跳过 ${result.skippedArchived} 条归档项目规则`:"")+(result.skippedUnavailable?`；跳过 ${result.skippedUnavailable} 条项目已删除的规则`:"");}
  async function renderRecur(){const list=await Store.list('recurring'),box=$('#recurList');if(!box)return;
    const projects=await Store.list('projects');
    box.innerHTML=UI.sanitizeHtml(list.length?list.map(r=>{const p=projects.find(x=>x.id===r.project_id);return '<div class="daily-row recurring-entry'+(r.urgent?' plan-urgent':'')+'" data-recurring-entry="'+UI.esc(r.id)+'" tabindex="0" aria-haspopup="dialog"><div class="row-copy">'+(r.urgent?'<span class="urgent-label">紧急</span> ':'')+UI.esc(taskText(r,p)|| (r.project_id?'未指定当日任务':'（任务为空）'))+'<div class="meta"><span class="'+(p&&p.archived?'project-name-status status-todo status-archived':'')+'">'+UI.esc(r.project_id?(p?p.name:'原项目已删除'):'独立任务')+'</span> · '+({daily:'每天',weekly:'每周',monthly:'每月'}[r.freq]||r.freq)+' / 间隔 '+(r.interval||1)+(r.enabled===false?' · 已停用':' · 已启用')+'</div></div>'+UI.trashButton('data-recur-delete="'+UI.esc(r.id)+'"','删除重复安排')+'</div>';}).join(''):'<div class="empty">暂无周期规则</div>');
    box.ondblclick=async e=>{if(e.target.closest('button,input,select,textarea,[contenteditable="true"]'))return;const row=e.target.closest('[data-recurring-entry]');if(!row)return;if(row.dataset.suppressDblClick==='true'){delete row.dataset.suppressDblClick;return;}await editRecurring(row.dataset.recurringEntry,e);};
    box.onkeydown=e=>{const row=e.target.closest('[data-recurring-entry]');if(row&&e.target===row&&e.key==='Enter'){e.preventDefault();editRecurring(row.dataset.recurringEntry,e);}};
    box.onclick=async e=>{const del=e.target.closest('[data-recur-delete]');if(del){e.preventDefault();e.stopPropagation();if(await UI.confirmDelete('删除重复安排','已生成的计划会保留。')){await Store.remove('recurring',del.dataset.recurDelete);await renderRecur();}return;}const b=e.target.closest('[data-recur-toggle]');if(!b)return;const id=b.dataset.recurToggle,r=await Store.get('recurring',id);if(!r)return;
      if(b.dataset.recurToggle)await Store.put('recurring',Object.assign({},r,{enabled:r.enabled===false}));
      await renderRecur();};
    async function editRecurring(id,anchor){const r=await Store.get('recurring',id);if(!r)return;const ps=await Store.list('projects'),currentProject=ps.find(p=>p.id===r.project_id),active=activeProjectChoices(ps),projectOptions=[['','独立任务'],...(r.project_id&&(!currentProject||currentProject.archived)?[[KEEP_PROJECT,'保留当前关联']]:[]),...active.map(p=>[p.id,p.name])],projectNote=r.project_id&&(!currentProject||currentProject.archived)?{name:'project_note',type:'note',value:currentProject?'原关联项目：'+currentProject.name+'。未更改选择时保留关联。':'原项目已删除。未更改选择时保留原关联。'}:null;
        const values=await UI.editForm('编辑重复安排',[
        {name:'content',label:'任务',value:taskText(r,currentProject),required:!r.project_id},{name:'urgent',label:'紧急',type:'checkbox',value:!!r.urgent},{name:'enabled',label:'启用周期规则',type:'checkbox',value:r.enabled!==false},{name:'project_id',label:'项目',type:'select',value:currentProject&&!currentProject.archived?r.project_id:r.project_id?KEEP_PROJECT:'',options:projectOptions},...(projectNote?[projectNote]:[]),
        {name:'freq',label:'频率',type:'select',value:r.freq,options:[['daily','每天'],['weekly','每周'],['monthly','每月']]},
        {name:'interval',label:'间隔',type:'number',min:1,value:r.interval||1,unitFor:'freq',units:{daily:'天',weekly:'周',monthly:'月'}},{name:'days',label:'重复星期',type:'multiselect',value:r.days,options:[['1','周一'],['2','周二'],['3','周三'],['4','周四'],['5','周五'],['6','周六'],['0','周日']],showWhen:{field:'freq',value:'weekly'}},
        {name:'dom',label:'每月日期（超过月底取最后一天）',type:'number',min:1,max:31,value:r.dom,showWhen:{field:'freq',value:'monthly'}},
        {name:'anchor_date',label:'起始日期',type:'date',required:true,value:r.anchor_date||state.selDate}],{anchor,});if(!values)return;const project_id=values.project_id===KEEP_PROJECT?r.project_id:values.project_id||'',content=values.content.trim();if(!project_id&&!content){UI.notify('Cadence','独立任务必须填写任务');return;}const linked=!!project_id;await Store.put('recurring',Object.assign({},r,values,{category:'',content,project_id,status:linked?projectPlanSnapshotStatus(linkedProjectStatus(project_id,r.anchor_date||state.selDate,state.projectEvents).status||'todo'):(r.status||'todo'),interval:Number(values.interval)||1,dom:values.dom?Number(values.dom):''}));await renderRecur();}
  }

  const KEEP_PROJECT='__cadence_keep_current__';
  function activeProjectChoices(projects){return (projects||[]).filter(p=>!p.archived);}
  function projectOptionsHtml(projects,selectedId){
    const selected=selectedId||'',current=(projects||[]).find(p=>p.id===selected),active=activeProjectChoices(projects),keep=selected&&(!current||current.archived);
    return (keep?'<option value="'+KEEP_PROJECT+'" selected>保留当前关联</option>':'')+'<option value="">独立任务</option>'+active.map(p=>'<option value="'+UI.esc(p.id)+'"'+(p.id===selected?' selected':'')+'>'+UI.esc(p.name)+'</option>').join('');
  }
  function projectSelectionNote(projects,id){if(!id)return '';const project=(projects||[]).find(p=>p.id===id);if(project&&!project.archived)return '';return '<span class="meta project-selection-note">'+(project?'原关联项目：'+UI.esc(project.name)+'；未更改选择时保留关联':'原项目已删除；未更改选择时保留原关联')+'</span>';}
  async function startInlinePlanEdit(id,anchor){
    if(state.route!=='plan')return;
    try{
      const p=await Store.get('daily_plans',id);if(!p||state.route!=='plan')return;
      const projects=await Store.list('projects');let editing=state.inlinePlanDrafts.get(p.id);
      if(!editing){const project=projects.find(item=>item.id===p.project_id);editing={id:p.id,date:p.date,initialProjectId:p.project_id||'',draft:Object.assign({},p),base:Object.assign({},p),baseText:taskText(p,project),dirtyFields:new Set(),statusTouched:false,statusValue:null,statusProjectId:p.project_id||'',baseProjectStatus:p.project_id?(linkedProjectStatus(p.project_id,p.date,state.projectEvents).status||'todo'):null};state.inlinePlanDrafts.set(p.id,editing);}
      const initialProject=projects.find(item=>item.id===editing.draft.project_id),choices=activeProjectChoices(projects),projectOptions=[['','独立任务'],...(editing.draft.project_id&&(!initialProject||initialProject.archived)?[[KEEP_PROJECT,'保留当前关联']]:[]),...choices.map(item=>[item.id,item.name])];
      const projectValue=initialProject&&!initialProject.archived?editing.draft.project_id:editing.draft.project_id?KEEP_PROJECT:'';
      const statusValue=editing.statusTouched?editing.statusValue:(editing.draft.project_id?(linkedProjectStatus(editing.draft.project_id,p.date,state.projectEvents).status||'todo'):'todo');
      const canContinue=p.date<UI.todayKey()&&!Domain().planCompleted(p),values=await UI.editForm('编辑计划',[{name:'plan_meta',type:'note',value:p.date+' · '+(p.project_id?(initialProject?initialProject.name:'原项目已删除'):'独立任务')},{name:'content',label:'任务',type:'textarea',rows:2,value:taskText(editing.draft,initialProject)},{name:'completion_note',label:'完成说明（可选）',type:'textarea',rows:3,value:editing.draft.completion_note||'',focus:true},{name:'urgent',label:'紧急',type:'checkbox',value:!!editing.draft.urgent},{name:'project_id',label:'项目',type:'select',value:projectValue,options:projectOptions},...(editing.draft.project_id&&(!initialProject||initialProject.archived)?[{name:'project_note',type:'note',value:initialProject?'原关联项目：'+initialProject.name+'。未更改选择时保留关联。':'原项目已删除。未更改选择时保留原关联。'}]:[]),{name:'status',label:'项目状态（生效于 '+p.date+'）',type:'select',value:statusValue,options:[['todo','未开始'],['doing','进行中'],['done','已完成'],['paused','搁置']],showWhen:{field:'project_id',value:'__nonempty__'}}],{anchor,extraActions:canContinue?[{action:'continue',label:'延续到今天'}]:[],onFieldChange:(form,name)=>{if(name==='project_id'){const selected=form.elements.project_id.value===KEEP_PROJECT?editing.initialProjectId:form.elements.project_id.value||'';form.elements.status.value=selected?(linkedProjectStatus(selected,p.date,state.projectEvents).status||'todo'):'todo';}}});
      if(!values){await cancelInlinePlanEdit(id,false);return;}
      
      if(values.__action==='continue'){const selected=values.project_id===KEEP_PROJECT?editing.initialProjectId:values.project_id||'',changed=values.content!==taskText(editing.draft,initialProject)||values.completion_note!==(editing.draft.completion_note||'')||!!values.urgent!==!!editing.draft.urgent||selected!==(editing.draft.project_id||'')||values.status!==statusValue;if(changed&&!confirm('当前编辑尚未保存。继续到今天将使用已保存的计划；丢弃这些编辑吗？')){for(const [field,value] of [['content',values.content],['completion_note',values.completion_note],['urgent',!!values.urgent],['project_id',selected]])setInlineDraftField(editing,field,value);editing.statusTouched=!!selected&&values.status!==(editing.baseProjectStatus||'todo');editing.statusProjectId=selected;editing.statusValue=values.status||'todo';return startInlinePlanEdit(id,anchor);}await cancelInlinePlanEdit(id,false);await continuePlan(id);return;}
      const selected=values.project_id===KEEP_PROJECT?editing.initialProjectId:values.project_id||'';
      for(const [field,value] of [['content',values.content],['completion_note',values.completion_note],['urgent',!!values.urgent],['project_id',selected]])setInlineDraftField(editing,field,value);
      editing.statusTouched=!!selected&&values.status!==(editing.baseProjectStatus||'todo');editing.statusProjectId=selected;editing.statusValue=values.status||'todo';
      await saveInlinePlanEdit(editing);
    }catch(e){UI.notify('编辑失败',e.message);}
  }
  async function cancelInlinePlanEdit(id,restoreFocus=true){
    const editing=state.inlinePlanDrafts.get(id);if(!editing)return;
    const scroller=document.scrollingElement||document.body,scrollTop=scroller.scrollTop,editedId=editing.id;state.inlinePlanDrafts.delete(id);if(state.inlinePlanEdit===id)state.inlinePlanEdit=null;await renderPlanList();scroller.scrollTop=scrollTop;
    if(restoreFocus){const button=[...document.querySelectorAll('#planList [data-edit]')].find(el=>el.dataset.edit===editedId);if(button)button.focus({preventScroll:true});}
  }
  async function saveInlinePlanEdit(editing){
    if(!editing)return;
    const current=await Store.get('daily_plans',editing.id);
    if(!current){UI.notify('原计划已从本地记录中删除，草稿保留且未保存');return;}
    const conflicts=new Set();let currentProjectStatus=null;
    if(editing.dirtyFields.has('content')){const projects=await Store.list('projects'),currentProject=projects.find(item=>item.id===current.project_id),currentText=taskText(current,currentProject);if((current.content||'')!==(editing.base.content||'')||(current.category||'')!==(editing.base.category||'')){if(currentText!==editing.draft.content)conflicts.add('content');}}
    if(editing.dirtyFields.has('completion_note')&&(current.completion_note||'')!==(editing.base.completion_note||'')&&(current.completion_note||'')!==editing.draft.completion_note)conflicts.add('completion_note');
    if(editing.dirtyFields.has('urgent')&&!!current.urgent!==!!editing.base.urgent&&!!current.urgent!==!!editing.draft.urgent)conflicts.add('urgent');
    if(editing.dirtyFields.has('project_id')&&(current.project_id||'')!==(editing.base.project_id||'')&&(current.project_id||'')!==(editing.draft.project_id||''))conflicts.add('project_id');
    const project_id=editing.dirtyFields.has('project_id')?(editing.draft.project_id||''):(current.project_id||'');
    if(editing.statusTouched&&project_id){const latestEvents=await Store.list('project_status_events',{project_id});state.projectEvents=await Store.list('project_status_events');currentProjectStatus=linkedProjectStatus(project_id,current.date,latestEvents).status||'todo';if(editing.statusProjectId===project_id&&currentProjectStatus!==editing.baseProjectStatus&&currentProjectStatus!==editing.statusValue)conflicts.add('status');}
    if(conflicts.size){const remote=Object.assign({},current);if(conflicts.has('status'))remote.status=currentProjectStatus;const local=Object.assign({},remote);if(conflicts.has('content')){local.category='';local.content=editing.draft.content;}if(conflicts.has('completion_note'))local.completion_note=editing.draft.completion_note;if(conflicts.has('urgent'))local.urgent=editing.draft.urgent;if(conflicts.has('project_id'))local.project_id=editing.draft.project_id;if(conflicts.has('status'))local.status=editing.statusValue;const projects=await Store.list('projects'),projectLabel=id=>!id?'独立任务':(()=>{const project=projects.find(item=>item.id===id);return project?project.name:'原项目已删除';})();const choice=await conflictDialog({table:'daily_plans',local,remote,fields:[...conflicts],title:'处理字段冲突',projectLabels:{local:projectLabel(local.project_id),remote:projectLabel(remote.project_id)}});if(!choice){UI.notify('检测到同步冲突，草稿保留；尚未保存');return;}if(choice==='remote'){const remoteProject=projects.find(item=>item.id===current.project_id);if(conflicts.has('content')){editing.draft.category=current.category||'';editing.draft.content=current.content||'';editing.baseText=taskText(current,remoteProject);}if(conflicts.has('completion_note'))editing.draft.completion_note=current.completion_note||'';if(conflicts.has('urgent'))editing.draft.urgent=!!current.urgent;if(conflicts.has('project_id')){editing.draft.project_id=current.project_id||'';editing.initialProjectId=current.project_id||'';editing.statusTouched=false;editing.statusProjectId=current.project_id||'';editing.baseProjectStatus=current.project_id?(linkedProjectStatus(current.project_id,current.date,state.projectEvents).status||'todo'):null;}if(conflicts.has('status')){editing.statusTouched=false;editing.statusValue=currentProjectStatus;editing.baseProjectStatus=currentProjectStatus;}for(const field of conflicts)editing.dirtyFields.delete(field);editing.base=Object.assign({},editing.base,current);editing.skipCaptureOnce=true;await renderPlanList();UI.notify('已采用云端冲突字段；其他草稿保留，再次保存以提交');return;}}
    const contentDirty=editing.dirtyFields.has('content'),noteDirty=editing.dirtyFields.has('completion_note'),projectDirty=editing.dirtyFields.has('project_id'),projectStatus=project_id?(editing.statusTouched?(editing.statusValue||'todo'):projectDirty?(linkedProjectStatus(project_id,current.date,state.projectEvents).status||'todo'):current.status||'todo'):current.status||'todo',status=project_id?projectPlanSnapshotStatus(projectStatus):projectStatus;
    const projects=await Store.list('projects'),content=contentDirty?editing.draft.content:taskText(current,projects.find(item=>item.id===current.project_id));
    if(!String(content||'').trim()&&!project_id){UI.notify('Cadence','独立任务必须填写任务内容');return;}
    if(!editing.dirtyFields.size&&!editing.statusTouched){state.inlinePlanDrafts.delete(editing.id);if(state.inlinePlanEdit===editing.id)state.inlinePlanEdit=null;await renderPlanList();return;}
    if(editing.statusTouched&&project_id)await setProjectStatusIfChanged(project_id,current.date,projectStatus,'daily_plan_edit',current.id);
    const completionAfterChange=projectDirty?Domain().planCompletionAfterProjectChange(current,project_id):current.day_completion,next=Object.assign({},current,{updated_at:Date.now(),sync_status:'local'});
    if(contentDirty){next.category='';next.content=editing.draft.content;}
    if(noteDirty)next.completion_note=(editing.draft.completion_note||'').trim();
    if(editing.dirtyFields.has('urgent'))next.urgent=!!editing.draft.urgent;
    if(projectDirty){next.project_id=project_id;next.status=status;if(completionAfterChange!==undefined)next.day_completion=completionAfterChange;}
    else if(editing.statusTouched)next.status=status;
    const scroller=document.scrollingElement||document.body,scrollTop=scroller.scrollTop;state.inlinePlanDrafts.delete(editing.id);if(state.inlinePlanEdit===editing.id)state.inlinePlanEdit=null;await Store.put('daily_plans',next);await renderPlanList();scroller.scrollTop=scrollTop;
  }
  function planRow(p,projects,showDate,draft,events,hasDraft=false,stagnation,referenceDate){
    const project=(projects||[]).find(x=>x.id===p.project_id);const id=UI.esc(p.id);
    const task=taskText(p,project)|| (p.project_id?'未指定当日任务':'');
    const completed=Domain().planCompleted(p),displayedStatus=p.project_id?(linkedProjectStatus(p.project_id,p.date,events).status||'todo'):Domain().planDisplayStatus(p),completionLabel=completed?'当天任务已完成':'标记当天任务完成',stateLabel=p.project_id?'项目状态：'+UI.planStatus(displayedStatus).label:'';
    const completionNote=String(p.completion_note??'').trim()||'—';
    const stagnationMark=planStagnationAttrs(p,project,events,stagnation,referenceDate||p.date,completed);
    return '<div class="p-row '+(completed?'completed':'')+'" tabindex="0" aria-haspopup="dialog">'+
      '<div class="plan-row-grip"><button class="plan-check '+(completed?'is-done':'')+'" data-completion="'+id+'" title="'+completionLabel+'" aria-pressed="'+completed+'" aria-label="'+completionLabel+'">'+(completed?'✓':'')+'</button>'+
      '<button class="sort-handle" type="button" data-sort-handle aria-label="拖动排序"><span aria-hidden="true"><i></i><i></i><i></i></span></button>'+UI.trashButton('data-plan-delete="'+id+'"','删除计划')+'</div>'+ 
      '<div class="row-copy"><div class="plan-content'+(p.urgent?' plan-urgent-text':'')+(stagnationMark?' stagnant-text':'')+'" '+stagnationMark+' '+UI.bindingAttrs('daily_plans')+'>'+(p.urgent?'<span class="urgent-label">紧急</span> ':'')+UI.esc(task)+'</div><div class="meta">'+(showDate?UI.esc(p.date)+' · ':'')+(stateLabel?UI.esc(stateLabel)+' · ':'')+(p.project_id?'<button class="project-link'+(project&&project.archived?' project-name-status status-todo status-archived':'')+'" data-proj="'+UI.esc(p.project_id)+'" data-proj-date="'+UI.esc(p.date)+'">'+UI.esc(project?project.name:'原项目已删除')+'</button>':'独立任务')+'</div><div class="p-note"><span class="p-note-label">'+(completed?'完成':'进展')+'</span><span class="p-note-text">'+UI.esc(completionNote)+'</span></div></div></div>';
  }
  async function continuePlan(id){try{const today=UI.todayKey(),result=await Store.continuePlanToDate(id,today);if(result.created){await selectDate(today);UI.notify('Cadence','已延续到今天；原计划和历史记录已保留');return;}switch(result.reason){case'already-continued':await selectDate(today);UI.notify('Cadence','今天已有这条计划的延续实例');break;case'project-archived':UI.notify('Cadence','关联项目已归档，未延续；请先恢复项目或修改计划关联');break;case'project-unavailable':UI.notify('Cadence','关联项目不可用，未延续；请先恢复项目或修改计划关联');break;case'already-completed':UI.notify('Cadence','计划已标记当天完成，不能延续');break;case'not-earlier-date':UI.notify('Cadence','只能延续较早日期的未完成计划');break;case'source-missing':UI.notify('Cadence','原计划已不存在，无法延续');break;case'same-date':await selectDate(today);UI.notify('Cadence','计划已在今天，无需延续');break;default:UI.notify('Cadence','未能延续计划，请检查原计划和日期');}}catch(error){UI.notify('延续失败',error.message);}}
  function planStagnationAttrs(plan,project,events,index,referenceDate,completed){
    if(!index||completed||!plan)return '';
    if(plan.project_id){if(!project||project.archived||(index.completedProjects&&index.completedProjects.has(project.id)))return '';return Domain().stagnationAttrs(index.projects.get(project.id));}
    return Domain().stagnationAttrs(index.tasks.get(Domain().normalizeTaskKey(taskText(plan,null))));
  }
  function planRowWithDate(p){return planRow(p,[],true);}
  function timelineView(list) {
    return `<div class="tl">${list.map((p) => `<div class="tl-item">${planRow(p)}</div>`).join("")}</div>`;
  }
  function magazineHTML(list, rowFn) {
    const cols = [[], []]; list.forEach((p, i) => cols[i % 2].push(p));
    const col = (arr) => `<div class="mag-col">${arr.map((p) => `<div class="mag-card">${rowFn(p)}</div>`).join("")}</div>`;
    return `<div class="mag">${col(cols[0])}${col(cols[1])}</div>`;
  }
  function magazineView(list) { return magazineHTML(list, planRow); }
  function minimalView(list) {
    return `<div class="mini">${list.map((p) => `<div class="mini-row">${planRow(p)}</div>`).join("")}</div>`;
  }
  // 绑定行内操作：删除 / 修改 / 跳转项目
  function bindRowActions(box){
    box.querySelectorAll('[data-plan-entry]').forEach(row=>{row.ondblclick=event=>{if(event.target.closest('button,input,select,textarea,[contenteditable="true"]'))return;if(row.dataset.suppressDblClick==='true'){delete row.dataset.suppressDblClick;return;}startInlinePlanEdit(row.dataset.planEntry,event);};row.onkeydown=event=>{if(event.target!==row||event.key!=='Enter')return;event.preventDefault();startInlinePlanEdit(row.dataset.planEntry,event);};});
    box.querySelectorAll('[data-completion]').forEach(b=>b.onclick=async()=>{const p=await Store.get('daily_plans',b.dataset.completion);if(!p)return;await Store.put('daily_plans',{id:p.id,day_completion:Domain().planCompleted(p)?'open':'done'});await renderPlanList();});
    box.querySelectorAll('[data-move]').forEach(b=>b.onclick=()=>continuePlan(b.dataset.move));
    box.querySelectorAll('[data-proj]').forEach(b=>b.onclick=()=>{location.hash='#/gantt?project='+encodeURIComponent(b.dataset.proj)+'&date='+encodeURIComponent(b.dataset.projDate||state.selDate);});
  }

  async function renderMulti() {
    const mv = $("#multiView");
    if(!mv)return;
    if(!state.multiCriteria)state.multiCriteria={from:UI.addDays(state.selDate,-29),to:state.selDate,plan:false,proj:false,misc:true,done:true};
    const criteria=state.multiCriteria;
    mv.innerHTML = UI.sanitizeHtml(`<div class="add-row">
      <label>从 <input class="input" id="mFrom" type="date" value="${UI.esc(criteria.from)}"></label>
      <label>到 <input class="input" id="mTo" type="date" value="${UI.esc(criteria.to)}"></label>
      <label><input type="checkbox" id="mPlan"${criteria.plan?' checked':''}/> 计划</label>
      <label><input type="checkbox" id="mProj"${criteria.proj?' checked':''}/> 项目</label>
      <label><input type="checkbox" id="mMisc"${criteria.misc?' checked':''}/> 杂记</label><label><input type="checkbox" id="mDone"${criteria.done?' checked':''}/> 今日记录</label>
      <button class="btn" id="mApply">应用</button>
    </div><div id="mTable"></div>`);
    const readCriteria=()=>{state.multiCriteria={from:$("#mFrom").value,to:$("#mTo").value,plan:$("#mPlan").checked,proj:$("#mProj").checked,misc:$("#mMisc").checked,done:$("#mDone").checked};return state.multiCriteria;};
    const build = async () => {
      const selected=readCriteria(),from=selected.from,to=selected.to;
      const dims = { plan:selected.plan, proj:selected.proj, misc:selected.misc };
      let head = "<tr><th>日期</th>"; if (dims.plan) head += "<th>计划</th>"; if (dims.proj) head += "<th>项目</th>"; if (dims.misc) head += "<th>杂记</th>";
      if(selected.done)head += "<th>今日记录</th>";
      head += "</tr>";
      if(!from||!to||from>to){UI.notify("Cadence","请选择有效日期范围");return;}
      const projectList=await Store.list("projects");
      let rows = "";
      let d = to;
      while (d >= from) {
        let cells = `<td>${d}</td>`;
        if (dims.plan) { const ps = await Store.list("daily_plans", { date: d }); cells += `<td>${ps.map((p) => UI.esc(p.content) + " <i>(" + UI.planStatus(p.status).label + ")</i>").join("<br>") || "—"}</td>`; }
        if (dims.proj) { const act = projectList.filter((p) => (p.start_date || "") <= d && ((p.due_date || p.done_date || "9999") >= d)); cells += `<td>${act.map((p) => UI.esc(p.name) + " " + (p.progress || 0) + "%").join("<br>") || "—"}</td>`; }
        if (dims.misc) { const m = await Store.getMisc(d); cells += `<td>${m ? UI.esc(m.md || "") : "—"}</td>`; }
        if(selected.done){const records=await Store.list("done_today",{date:d});cells+=`<td>${records.map(r=>UI.esc(r.content)).join("<br>")||"—"}</td>`;}
        rows += `<tr>${cells}</tr>`; d = UI.addDays(d, -1);
      }
      $("#mTable").innerHTML = UI.sanitizeHtml(`<table class="tbl">${head}${rows}</table>`);
    };
    mv.querySelectorAll('#mFrom,#mTo,#mPlan,#mProj,#mMisc,#mDone').forEach(field=>field.addEventListener('change',readCriteria));
    $("#mApply").addEventListener("click", build);
    build();
  }

  /* ================= 项目甘特视图 ================= */
  function projectHistoryRows(project, plans, doneToday, today) {
    const projectPlans=plans.filter(plan=>plan.project_id===project.id&&plan.date<=today),byPlanId=new Map(projectPlans.filter(plan=>plan.id).map(plan=>[plan.id,plan]));
    const rows=Domain().sortProjectHistory(projectPlans).map(plan=>({id:plan.id||'',task:Domain().taskText(plan,project),date:plan.date||'',completions:Domain().hasWork(plan.completion_note)?[plan.completion_note]:[]})),byRowPlanId=new Map(rows.filter(row=>row.id).map(row=>[row.id,row]));
    const records=(doneToday||[]).filter(record=>{if(!record||record.date>today)return false;if(record.project_id)return record.project_id===project.id;const linked=byPlanId.get(record.plan_id);return !!linked&&linked.project_id===project.id;});
    for(const record of records){
      const plan=byPlanId.get(record.plan_id),row=plan&&plan.project_id===project.id&&plan.date===record.date?byRowPlanId.get(plan.id):null;
      if(row){if(Domain().hasWork(record.content)&&!row.completions.includes(record.content))row.completions.push(record.content);continue;}
      rows.push({id:'',task:plan&&plan.project_id===project.id?Domain().taskText(plan,project):(record.plan_title||'—'),date:record.date||'',completions:Domain().hasWork(record.content)?[record.content]:[]});
    }
    return rows.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  }

  function projectHistoryHtml(project, plans, doneToday, today, stagnation, referenceDate, events) {
    const rawRows=projectHistoryRows(project,plans,doneToday,today),rows=Domain().mergeProjectHistoryRows?Domain().mergeProjectHistoryRows(rawRows):rawRows;
    const mark=projectStagnationAttrs(project,stagnation,referenceDate,events);
    return rows.length?`<table class="project-history-table"><thead><tr><th>任务</th><th>当日完成情况</th><th>日期</th></tr></thead><tbody>${rows.map(row=>{const range=row.date_start&&row.date_end&&row.date_start!==row.date_end;return `<tr><td><span ${mark}>${UI.esc(row.task)}</span></td><td>${row.completions.length?row.completions.map(UI.esc).join('；'):'X'}</td><td>${range?`<span class="project-history-date-range"><span>${UI.esc(row.date_start)}</span><span>至 ${UI.esc(row.date_end)}</span></span>`:`<span class="project-history-date">${UI.esc(row.date||row.date_start||'')}</span>`}</td></tr>`;}).join('')}</tbody></table>`:'<div class="project-history-empty">暂无关联的每日任务</div>';
  }

  function projectNameStatusClass(project,status){return 'project-name-status status-'+(status||'todo')+(project&&project.archived?' status-archived':'');}

  function projectStagnationAttrs(project,index,referenceDate,events){
    if(!project||project.archived||(index&&((index.stagnationExemptProjects&&index.stagnationExemptProjects.has(project.id))||(index.completedProjects&&index.completedProjects.has(project.id)))))return '';
    return Domain().stagnationAttrs(index&&index.projects.get(project.id));
  }

  async function renderGanttView() {
    if(projectStatusMenuCleanup)projectStatusMenuCleanup();
    const preservedScroll=UI.captureScrollState();
    const renderId=++ganttRenderVersion;
    const params=new URLSearchParams(location.hash.split('?')[1]||''),focus=params.get('project');
    const [allProjects,tasks,plans,dones,events,templates,recurring]=await Promise.all([Store.list('projects'),Store.list('tasks'),Store.list('daily_plans'),Store.list('done_today'),Store.list('project_status_events'),Store.list('templates'),Store.list('recurring')]);
    if(renderId!==ganttRenderVersion||state.route!=='gantt')return;
    const referencedIds=new Set([...tasks,...plans,...dones,...events,...templates,...recurring].map(x=>x.project_id).filter(Boolean));
    const today=UI.todayKey(),opts=state.ganttOptions;if(state.selDate>today)state.selDate=today;const anchor=state.selDate||today;
    const stagnation=Domain().createStagnationIndex({projects:allProjects,plans,doneToday:dones,events},anchor);
    const showArchived=opts.showArchived==null?!!allProjects.find(p=>p.id===focus&&p.archived):!!opts.showArchived,projects=Domain().sortProjectsByRecentActivity(allProjects.filter(p=>showArchived||!p.archived||p.id===opts.selectedProject||p.id===focus),{plans,doneToday:dones,events,tasks,today:UI.todayKey()});
    const selectedProject=projects.find(p=>p.id===(opts.selectedProject||focus))||null;opts.selectedProject=selectedProject&&selectedProject.id||'';
    let from,to,days;
    if(opts.range==='global'){
      const candidates=[...plans.map(p=>p.date),...dones.map(r=>r.date),...events.map(e=>e.effective_date),...tasks.flatMap(t=>[t.start_date,t.due_date]),...allProjects.flatMap(p=>[p.start_date,p.due_date])].filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x||''));
      const visible=candidates.filter(date=>date<=today).sort();from=visible.length?visible[0]:anchor;to=visible.length?visible[visible.length-1]:anchor;
    }else{const n=opts.range==='week'?7:opts.range==='quarter'?90:30;from=UI.addDays(anchor,-(n-1));to=anchor;}
    if(to>today)to=today;if(from>to)from=to;
    days=[];for(let d=from;d<=to&&days.length<740;d=UI.addDays(d,1))days.push(d);
    const width=[12,20,32].includes(Number(opts.dayWidth))?Number(opts.dayWidth):20;
    const monthRuns=[];for(const d of days){const label=d.slice(0,7),last=monthRuns[monthRuns.length-1];if(last&&last.label===label)last.count++;else monthRuns.push({label,count:1});}
    const monthHeaders=monthRuns.map(m=>`<div class="gantt-month-header" style="grid-column:span ${m.count}">${m.label}</div>`).join('');
    const dayHeaders=days.map(d=>{const day=Number(d.slice(8)),show=width>12||day===1||day%2===0;return `<div class="gantt-grid-date" title="${d}">${show?String(day).padStart(2,'0'):''}</div>`;}).join('');
    const statusLabels={todo:'未开始',doing:'进行中',done:'完成',paused:'搁置'};
    view.innerHTML=UI.sanitizeHtml(`<div class="page project-page"><div class="page-head"><h1>项目</h1></div>
      <section class="project-search" aria-labelledby="projectSearchTitle"><div class="sec-h"><h2 id="projectSearchTitle">项目搜索</h2><span class="meta" id="projectSearchContext">状态日期：${UI.esc(anchor)}</span></div>
        <div class="project-search-fields">
          <label>项目名称<input class="input" id="projectSearchName" type="search" placeholder="输入项目名称"></label>
          <label>项目完成情况<input class="input" id="projectSearchCompletion" type="search" placeholder="完成说明或关联进展"></label>
          <label>项目状态<select class="input" id="projectSearchStatus"><option value="">全部状态</option><option value="todo">未开始</option><option value="doing">进行中</option><option value="done">已完成</option></select></label>
          <label>项目任务<input class="input" id="projectSearchTask" type="search" placeholder="任务名称或正文"></label>
        </div>
        <div class="project-search-results" id="projectSearchResults" role="region" aria-live="polite" aria-label="项目搜索结果"></div>
      </section>
      <section class="card project-create"><div class="sec-h"><h2>项目</h2>${UI.addButton('id="pAdd"','添加项目')}</div></section>
      <section class="card project-timeline"><div class="sec-h"><h2>时间轴</h2><span class="meta">绿色：有执行记录；红色：过去/今天有任务但无记录；蓝色：未来有任务；灰色：无计划</span></div>
      <div class="gantt-controls"><button class="ghost-btn" id="gPrev">上一段</button><button class="ghost-btn" id="gNext">下一段</button><button class="ghost-btn" id="gToday">今天</button><label>范围<select class="input" id="gRange"><option value="week">周</option><option value="month">月</option><option value="quarter">季度</option><option value="global">全局</option></select></label><label>日宽<select class="input" id="gWidth"><option value="12">12px</option><option value="20">20px</option><option value="32">32px</option></select></label><label>状态生效日<input class="input" id="gStatusDate" type="date" value="${UI.esc(anchor)}"/></label><label><input type="checkbox" id="gArchived"${showArchived?' checked':''}/> 含归档</label><span class="meta">${UI.esc(from)} 至 ${UI.esc(to)}</span></div>
      <div class="gantt-scroll" id="ganttScroll"><div class="gantt-day-grid" style="--gantt-label-width:240px;--gantt-day-width:${width}px;--gantt-days:${days.length}"><div class="gantt-grid-label gantt-sticky-label gantt-month-label">月份 / 年</div>${monthHeaders}<div class="gantt-grid-label gantt-sticky-label gantt-date-label">日期</div>${dayHeaders}${projects.map(p=>{const pp=plans.filter(x=>x.project_id===p.id),pd=dones.filter(r=>r.project_id===p.id||r.plan_id&&pp.some(x=>x.id===r.plan_id)),projectMark=projectStagnationAttrs(p,stagnation,anchor,events),projectStatus=Domain().projectStatus(p.id,anchor,events).status||'todo';return `<div class="gantt-grid-label gantt-sticky-label"><button class="project-link gantt-project-open ${projectNameStatusClass(p,projectStatus)}" data-focus-project="${UI.esc(p.id)}" ${projectMark}>${UI.esc(p.name)}</button></div>${days.map(d=>{const activity=Domain().dayActivity(p.id,d,pp,pd,today),count=pp.filter(x=>x.date===d).length,extra=activity.hasDoneRecord&&!activity.hasPlan?' · 另有DONE记录':'';return `<div class="gantt-day-cell tone-${activity.tone}" title="${d} · 计划${count}项 · 已完成计划${activity.executedPlanCount||0}项 · DONE记录${activity.doneRecordCount}条${extra}" aria-label="${d} · ${UI.esc(p.name)} · 计划${count}项 · 已完成计划${activity.executedPlanCount||0}项 · DONE记录${activity.doneRecordCount}条${extra}" data-gantt-project="${UI.esc(p.id)}" data-gantt-date="${d}"></div>`;}).join('')}`;}).join('')}</div></div></section>
      <section class="project-details"><div class="sec-h"><h2>项目详情</h2><span class="meta">${selectedProject?'已选 1':'请选择项目'} / ${projects.length}</span></div><div id="projList"></div></section></div>`);
    $('#gRange').value=opts.range||'month';$('#gWidth').value=String(width);
    const rerender=()=>renderGanttView().catch(e=>UI.notify('项目视图载入失败',e.message));
    const searchState=state.projectQuery||{name:'',completion:'',status:'',task:''};state.projectQuery=searchState;
    const searchFields={name:$('#projectSearchName'),completion:$('#projectSearchCompletion'),status:$('#projectSearchStatus'),task:$('#projectSearchTask')};
    Object.keys(searchFields).forEach(key=>searchFields[key].value=searchState[key]||'');
    const renderProjectResults=()=>{
      const query=Object.fromEntries(Object.keys(searchFields).map(key=>[key,searchFields[key].value.trim().toLocaleLowerCase()]));
      Object.keys(query).forEach(key=>searchState[key]=searchFields[key].value);
      const active=Object.values(query).some(Boolean),results=$('#projectSearchResults');
      if(!active){results.innerHTML='';return;}
      const matches=[];
      for(const project of projects){
        if(query.name&&!String(project.name||'').toLocaleLowerCase().includes(query.name))continue;
        const status=Domain().projectStatus(project.id,anchor,events).status||'todo';if(query.status&&status!==query.status)continue;
        const history=projectHistoryRows(project,plans,dones,'9999-12-31');
        if(query.task||query.completion){
          for(const row of history){
            const taskMatch=!query.task||row.task.toLocaleLowerCase().includes(query.task),completionMatches=row.completions.filter(text=>!query.completion||text.toLocaleLowerCase().includes(query.completion));
            if(taskMatch&&(!query.completion||completionMatches.length))matches.push({project,status,date:row.date,task:row.task,completion:(query.completion?completionMatches:row.completions).join('；')});
          }
          if(!query.task&&query.completion&&String(project.notes||'').toLocaleLowerCase().includes(query.completion))matches.push({project,status,date:'',task:'项目备注',completion:project.notes});
        }else{
          const row=history[0];matches.push({project,status,date:row&&row.date||'',task:row&&row.task||'',completion:row&&row.completions.join('；')||''});
        }
      }
      if(!query.name&&!query.status){
        for(const plan of plans.filter(item=>!item.project_id)){
          const task=Domain().taskText(plan,null);if(query.task&&!task.toLocaleLowerCase().includes(query.task))continue;
          const records=dones.filter(record=>record.plan_id===plan.id&&record.date===plan.date&&!record.project_id&&record.content),completions=[plan.completion_note,...records.map(record=>record.content)].filter(Boolean),completionMatches=completions.filter(text=>!query.completion||text.toLocaleLowerCase().includes(query.completion));
          if(query.completion&&!completionMatches.length)continue;
          matches.push({project:null,status:'',date:plan.date||'',task,completion:(query.completion?completionMatches:completions).join('；')});
        }
      }
      results.innerHTML=UI.sanitizeHtml(matches.length?'<div class="project-search-row project-search-heading"><span>日期</span><span>项目</span><span>任务</span><span>完成情况</span></div>'+matches.map(item=>{const projectMark=projectStagnationAttrs(item.project,stagnation,anchor,events);return `<div class="project-search-row"><span>${UI.esc(item.date||'—')}</span><span>${item.project?`<button type="button" class="project-link project-search-open ${projectNameStatusClass(item.project,item.status)}" data-focus-project="${UI.esc(item.project.id)}" ${projectMark}>${UI.esc(item.project.name)}</button><span class="meta"> · ${UI.esc(statusLabels[item.status]||item.status)}</span>`:'独立任务'}</span><span class="project-search-snippet">${UI.esc(item.task||'—')}</span><span class="project-search-snippet">${UI.esc(item.completion||'—')}</span></div>`;}).join(''):`<div class="meta project-search-empty">没有匹配的项目或独立任务。</div>`);
      results.querySelectorAll('[data-focus-project]').forEach(button=>button.onclick=()=>{opts.selectedProject=button.dataset.focusProject;rerender();});
    };
    Object.values(searchFields).forEach(field=>field.addEventListener(field.tagName==='SELECT'?'change':'input',renderProjectResults));renderProjectResults();
    $('#gRange').onchange=e=>{opts.range=e.target.value;rerender();};$('#gWidth').onchange=e=>{opts.dayWidth=Number(e.target.value);rerender();};$('#gArchived').onchange=e=>{opts.showArchived=e.target.checked;rerender();};
    $('#gStatusDate').onchange=e=>{if(e.target.value){state.selDate=e.target.value;rerender();}};
    $('#gToday').onclick=()=>{state.selDate=today;rerender();};$('#gPrev').onclick=()=>{state.selDate=UI.addDays(anchor,-(opts.range==='week'?7:opts.range==='quarter'?90:30));rerender();};$('#gNext').onclick=()=>{state.selDate=UI.addDays(anchor,opts.range==='week'?7:opts.range==='quarter'?90:30);rerender();};
    $('#pAdd').onclick=async event=>{const values=await UI.editForm('添加项目',[{name:'name',label:'项目名称',required:true,focus:true},{name:'start_date',label:'开始日期（可空）',type:'date'},{name:'due_date',label:'截止日期（可空）',type:'date'}],{anchor:event});if(!values)return;try{await Store.put('projects',{name:values.name.trim(),added_date:UI.todayKey(),start_date:values.start_date||'',due_date:values.due_date||'',progress:0,notes:'',archived:false,sync_status:'local'});rerender();}catch(error){UI.notify('项目保存失败',error.message);}};
    const list=$('#projList');list.innerHTML=UI.sanitizeHtml((selectedProject?[selectedProject]:[]).map(p=>{const fallback=p.done_date&&p.done_date<=anchor?{status:'done'}:null,statusState=Domain().projectStatus(p.id,anchor,events,fallback),status=statusState.status||'todo',displayDoneDate=status==='done'?(statusState.event&&statusState.event.effective_date||(p.done_date&&p.done_date<=anchor?p.done_date:'')):'',hasRefs=referencedIds.has(p.id),projectMark=projectStagnationAttrs(p,stagnation,anchor,events);return `<details class="project-detail" id="project-detail-${UI.esc(p.id)}" open><summary><span class="project-status-control"><button type="button" class="project-status status-${status}" data-project-status="${UI.esc(p.id)}" data-status="${status}" aria-label="更改项目状态" aria-haspopup="menu" aria-expanded="false">${statusLabels[status]||status}</button></span><strong class="${projectNameStatusClass(p,status)}" ${projectMark}>${UI.esc(p.name)}</strong><span class="meta">${p.added_date?'添加 '+UI.esc(p.added_date)+' · ':''}${UI.esc(p.start_date||'未设开始')} → ${UI.esc(p.due_date||'未设截止')}${displayDoneDate?' · 完成 '+UI.esc(displayDoneDate):''}</span><span class="project-summary-actions">${p.archived?`<button type="button" class="ghost-btn" data-restoreproj="${UI.esc(p.id)}">恢复使用</button>`:`${UI.editButton(`data-editproj="${UI.esc(p.id)}"`,'编辑项目')}<button type="button" class="ghost-btn del" data-archiveproj="${UI.esc(p.id)}">归档</button>`}${!hasRefs?`${UI.trashButton(`data-delproj="${UI.esc(p.id)}"`,'删除项目')}`:''}</span></summary><div class="project-detail-body"><section class="project-history"><h3>每日任务历史</h3>${projectHistoryHtml(p,plans,dones,today,stagnation,anchor,events)}</section></div></details>`;}).join('')||'<div class="empty">选择时间轴左侧的项目名称查看项目详情</div>');
    UI.restoreScrollState(preservedScroll);
    if(state.ganttOptions.pendingProjectDetailFocus&&state.ganttOptions.pendingProjectDetailFocus===selectedProject?.id){scrollProjectDetailIntoView(state.ganttOptions.pendingProjectDetailFocus);state.ganttOptions.pendingProjectDetailFocus='';}
    view.querySelectorAll('[data-focus-project]').forEach(b=>b.onclick=()=>{const timeline=$('#ganttScroll'),pageScroll=document.scrollingElement||document.documentElement,scroll={top:timeline.scrollTop,left:timeline.scrollLeft,page:pageScroll.scrollTop};opts.selectedProject=b.dataset.focusProject;rerender().then(()=>{const nextTimeline=$('#ganttScroll'),nextPageScroll=document.scrollingElement||document.documentElement;nextTimeline.scrollTop=scroll.top;nextTimeline.scrollLeft=scroll.left;const detail=scrollProjectDetailIntoView(b.dataset.focusProject);if(detail)detail.querySelector('summary').focus({preventScroll:true});});});
    list.querySelectorAll('[data-project-status]').forEach(button=>button.onclick=event=>{event.preventDefault();event.stopPropagation();if(button.getAttribute('aria-expanded')==='true'){if(projectStatusMenuCleanup)projectStatusMenuCleanup();return;}if(projectStatusMenuCleanup)projectStatusMenuCleanup();const wrapper=button.parentElement,id=button.dataset.projectStatus,current=button.dataset.status,menu=document.createElement('div');menu.className='project-status-menu';menu.setAttribute('role','menu');menu.setAttribute('aria-label','项目状态');menu.innerHTML=['todo','doing','done','paused'].map(key=>`<button type="button" role="menuitemradio" aria-checked="${key===current}" data-status-choice="${key}"><span>${statusLabels[key]}</span>${key===current?'<span aria-hidden="true">✓</span>':''}</button>`).join('');wrapper.append(menu);button.setAttribute('aria-expanded','true');const choices=[...menu.querySelectorAll('[data-status-choice]')],index=choices.findIndex(item=>item.dataset.statusChoice===current);let closed=false;const close=focus=>{if(closed)return;closed=true;document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',onKey,true);document.removeEventListener('focusin',onFocus,true);menu.remove();button.setAttribute('aria-expanded','false');if(projectStatusMenuCleanup===cleanup)projectStatusMenuCleanup=null;if(focus&&button.isConnected)button.focus({preventScroll:true});};const outside=e=>{if(!wrapper.contains(e.target))close(false);};const onFocus=e=>{if(!wrapper.contains(e.target))close(false);};const onKey=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);return;}let next=-1;if(e.key==='ArrowDown')next=(choices.indexOf(document.activeElement)+1+choices.length)%choices.length;else if(e.key==='ArrowUp')next=(choices.indexOf(document.activeElement)-1+choices.length)%choices.length;else if(e.key==='Home')next=0;else if(e.key==='End')next=choices.length-1;if(next>=0){e.preventDefault();e.stopPropagation();choices[next].focus();}};const cleanup=()=>close(false);projectStatusMenuCleanup=cleanup;document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',onKey,true);document.addEventListener('focusin',onFocus,true);choices[index>=0?index:0].focus({preventScroll:true});choices.forEach(choice=>choice.onclick=async e=>{e.preventDefault();e.stopPropagation();const nextStatus=choice.dataset.statusChoice;close(true);if(nextStatus===current)return;try{await setProjectStatusIfChanged(id,anchor,nextStatus,'project_detail','');await renderGanttView();const next=$(`[data-project-status="${CSS.escape(id)}"]`);if(next)next.focus({preventScroll:true});}catch(error){state.projectEvents=await Store.list('project_status_events',{project_id:id});UI.notify('项目状态未更新',error.message);await renderGanttView();const next=$(`[data-project-status="${CSS.escape(id)}"]`);if(next)next.focus({preventScroll:true});}});});
    list.querySelectorAll('[data-archiveproj],[data-restoreproj],[data-delproj],[data-editproj]').forEach(button=>button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();}));
    list.querySelectorAll('[data-archiveproj],[data-restoreproj],[data-delproj]').forEach(b=>b.onclick=async event=>{event.preventDefault();event.stopPropagation();const id=b.dataset.archiveproj||b.dataset.restoreproj||b.dataset.delproj,p=await Store.get('projects',id);if(!p)return;if(b.dataset.restoreproj){await Store.put('projects',Object.assign({},p,{archived:false,updated_at:Date.now(),sync_status:'local'}));return rerender();}if(b.dataset.archiveproj){await Store.put('projects',Object.assign({},p,{archived:true,updated_at:Date.now(),sync_status:'local'}));return rerender();}const refs=await Promise.all(['daily_plans','templates','recurring','project_status_events','tasks'].map(t=>Store.list(t,{project_id:id})));if(refs.some(x=>x.length)){UI.notify('Cadence','该项目仍有关联历史，不能物理删除；请归档以保留历史');return;}if(!await UI.confirmDelete('删除项目','该项目没有关联历史，可永久删除。'))return;await Store.remove('projects',id);rerender();});
    list.querySelectorAll('[data-editproj]').forEach(b=>b.onclick=async event=>{event.preventDefault();event.stopPropagation();const p=await Store.get('projects',b.dataset.editproj),values=await UI.editForm('编辑项目',[{name:'name',label:'项目名称',value:p.name,required:true},{name:'start_date',label:'开始日期',type:'date',value:p.start_date},{name:'due_date',label:'截止日期',type:'date',value:p.due_date},{name:'done_date_info',type:'note',value:'完成日期（由项目状态生效日记录）：'+(p.done_date||'未记录')},{name:'notes',label:'备注',type:'textarea',value:p.notes||''}],{anchor:event});if(!values)return;await Store.put('projects',Object.assign({},p,values));rerender();});
  }

  async function refreshGanttView(){
    const old=$('#ganttScroll'),scroll=old?{top:old.scrollTop,left:old.scrollLeft,page:(document.scrollingElement||document.documentElement).scrollTop}:null;
    const dialog=$('dialog[open]');if(dialog){dialog.addEventListener('close',()=>setTimeout(()=>refreshGanttView(),0),{once:true});return;}
    await renderGanttView();if(!scroll||state.route!=='gantt')return;const next=$('#ganttScroll');if(next){next.scrollTop=scroll.top;next.scrollLeft=scroll.left;}(document.scrollingElement||document.documentElement).scrollTop=scroll.page;
  }

  function scrollProjectDetailIntoView(id){const detail=$('#project-detail-'+CSS.escape(id));if(!detail)return null;const header=$('.app-header'),offset=(header&&header.getBoundingClientRect().height||0)+12;detail.style.scrollMarginTop=offset+'px';detail.scrollIntoView({behavior:'smooth',block:'start'});return detail;}

  /* ================= 每日杂记视图 ================= */
  async function renderMisc(){await renderPlan();const grid=$('.daily-grid'),tools=$('.daily-tools');if(grid)grid.hidden=true;if(tools)tools.hidden=true;view.querySelectorAll('.life-panel,.expense-panel').forEach(section=>section.hidden=true);mountMultiSummary(view);$('#dailyNote').focus();}

  function mountMultiSummary(parent){
    if(!parent||parent.querySelector('#summaryFooter'))return;
    const footer=document.createElement('section');footer.id='summaryFooter';footer.className='card';footer.innerHTML=UI.sanitizeHtml('<div class="sec-h"><h2>多日汇总</h2><button class="ghost-btn" id="multiBtn" type="button" aria-expanded="false">展开</button></div><div id="multiView" hidden></div>');
    parent.append(footer);
    $('#multiBtn',footer).addEventListener('click',()=>{const mv=$('#multiView',footer);mv.hidden=!mv.hidden;$('#multiBtn',footer).textContent=mv.hidden?'展开':'收起';$('#multiBtn',footer).setAttribute('aria-expanded',String(!mv.hidden));if(!mv.hidden)renderMulti();});
  }

  function mdPreview(src) {
    const esc = UI.esc(src);
    return esc
      .replace(/^## (.*)$/gm, "<h3>$1</h3>")
      .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
      .replace(/^- (.*)$/gm, "<li>$1</li>")
      .replace(/\n/g, "<br>");
  }

  /* ================= 仪表盘视图 ================= */
  async function renderDashboard() {
    view.innerHTML=UI.sanitizeHtml('<div class="page"><div id="dashboardView"></div><section class="card"><div class="sec-h"><h2>数据备份与导入</h2></div><div class="row-actions"><button class="btn" id="exJson">JSON 全量</button><button class="btn" id="exCsv">CSV 计划</button><button class="btn" id="exMd">Markdown 计划</button><label class="ghost-btn">导入 JSON<input type="file" id="importJson" accept="application/json,.json" hidden></label></div></section></div>');
    const root=$('#dashboardView');
    if(window.CadenceDashboard&&typeof window.CadenceDashboard.render==='function')await window.CadenceDashboard.render({store:Store,ui:UI,root,today:UI.todayKey(),selectedDate:state.selDate});
    else root.innerHTML=UI.sanitizeHtml('<div class="empty">统计模块尚未加载</div>');
    mountMultiSummary(view.querySelector('.page'));
    const plans=await Store.list('daily_plans');
    $('#exJson').onclick=async()=>download('cadence-export.json',JSON.stringify(await Store.exportAll(),null,2),'application/json');
    $('#exCsv').onclick=()=>download('cadence-plans.csv',toCSV(plans),'text/csv');
    $('#exMd').onclick=()=>download('cadence-plans.md',plansToMD(plans),'text/markdown');
    const input=$('#importJson');input.disabled=!Store.isLocal;
    input.onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;try{const prepared=Store.prepareImport(JSON.parse(await file.text()));const counts=Object.entries(prepared.tables).map(([t,rows])=>t+': '+rows.length).join('，');if(!confirm('导入 '+prepared.total+' 条记录？'+counts+'。同 ID 仅导入较新版本，不删除已有数据。将先下载导入前备份。'))return;download('cadence-before-import.json',JSON.stringify(await Store.exportAll(),null,2),'application/json');const result=await Store.importData(prepared),legacyInfo=(result.inferredEvents?`，恢复项目状态史 ${result.inferredEvents} 条`:"")+(result.legacyWarnings?`，有 ${result.legacyWarnings} 条旧状态提示需复核`:"");UI.notify('Cadence','新增 '+result.added+'，更新 '+result.updated+'，跳过 '+result.skipped+legacyInfo);await renderDashboard();}catch(error){UI.notify('导入失败',error.message);}};
  }

  /* ---------- 导出辅助 ---------- */
  function download(name, text, mime) {
    const blob = new Blob([text], { type: mime }); const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
  }
  function toCSV(rows) {
    const head = ["date", "category", "content", "status", "urgent", "completion_note", "project_id"];
    return [head.join(",")].concat(rows.map((r) => head.map((h) => `"${String(r[h] || "").replace(/"/g, '""')}"`).join(","))).join("\n");
  }
  function plansToMD(rows) {
    const byDate = {}; rows.forEach((r) => { (byDate[r.date] = byDate[r.date] || []).push(r); });
    return Object.keys(byDate).sort().reverse().map((d) => `## ${d}\n` + byDate[d].map((r) => `- [${r.urgent?'紧急 · ':''}${UI.esc(r.category || "")}] ${UI.esc(r.content)} (${UI.planStatus(r.status).label})${r.completion_note ? " — " + UI.esc(r.completion_note) : ""}`).join("\n")).join("\n\n");
  }

  /* ---------- 初始化 ---------- */
  async function init() {
    applyTheme();
    applyListScrollMode();
    $("#themeBtn").addEventListener("click", toggleTheme);
    $('#listScrollToggle').addEventListener('click',()=>{state.listScrollMode=state.listScrollMode==='page'?'inner':'page';localStorage.setItem('cadence-list-scroll-mode',state.listScrollMode);applyListScrollMode();if(state.route==='plan')renderPlanList();});
    document.addEventListener('pointerdown',event=>{if(!state.calOpen||state.calPinned||state.route!=='plan')return;const target=event.target;if(target&&target.closest&&target.closest('#calPop,#calDateLabel,#dailyStickyCalendarLabel,#calToggle,#dailyStickyPin'))return;toggleCal(false);});
    document.addEventListener('keydown',event=>{if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight'||!event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||event.isComposing||event.keyCode===229||state.route!=='plan'||document.querySelector('dialog[open]'))return;const target=event.target;if(target&&target.closest&&target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]'))return;event.preventDefault();selectDate(UI.addDays(state.selDate,event.key==='ArrowLeft'?-1:1));});
    $("#nav").addEventListener("click", (e) => { const b = e.target.closest(".nav-pill"); if (b) location.hash = "#/" + b.dataset.route; });
    const mask = $("#styleMask"), popup = $("#stylePopup");
    $("#styleBtn").addEventListener("click", () => { updateStyleUI(); popup.hidden = mask.hidden = false; });
    mask.addEventListener("click", () => { popup.hidden = mask.hidden = true; });
    popup.querySelectorAll("[data-layout]").forEach((b) => b.addEventListener("click", () => {
      state.layout = b.dataset.layout;
      localStorage.setItem("cadence-layout", state.layout);
      updateStyleUI();
      popup.hidden = mask.hidden = true;
      if (state.route === "plan") renderPlanList();
    }));
    window.addEventListener("hashchange",()=>route().catch(e=>UI.notify("页面载入失败",e.message)));
    // Local development loads fresh assets; a single-file WorkBuddy page has no sw.js.
    updateStyleUI();
    // Show the cached daily shell before local migrations or cloud sync finish.
    await route();
    migrateOrphanTemplates().then(()=>{if(state.route==='plan'||state.route==='misc')renderTemplates();}).catch((e)=>console.warn("[migrate] 游离模板迁移失败",e));
    if(window.CadenceSync&&window.CadenceSync.sync)window.CadenceSync.sync().catch((e)=>console.warn("[sync] 初始同步失败",e));
    // 之后周期保活
    if (window.CadenceSync && window.CadenceSync.sync) {
      setInterval(() => { if (window.CadenceSync && window.CadenceSync.sync) window.CadenceSync.sync().catch(() => {}); }, 30000);
    }
  }
  let syncStateVersion=0;
  async function syncState(){const version=++syncStateVersion,box=$('#syncState');if(!box)return;const queue=await Store.drainQueue();const conflicts=Store.isLocal?[]:await Store.listConflicts(queue);if(version!==syncStateVersion)return;box.textContent=Store.isLocal?'本地开发 · 数据仅保存在此浏览器 · 与线上隔离':!navigator.onLine?'离线 · '+(queue.length?'待同步 '+queue.length+' 项':'已保存的数据可在本机查看'):!Store.platformDB()?'云端接口不可用 · 已保存的修改留在本机':queue.length?'待同步 '+queue.length+' 项':'云端已同步';if(conflicts.length){const button=document.createElement('button');button.id='syncConflictsBtn';button.className='ghost-btn';button.textContent='处理冲突（'+conflicts.length+'）';button.onclick=()=>reviewConflicts().catch(e=>UI.notify('冲突处理失败',e.message));box.append(' ',button);}}
  async function reviewConflicts(){const conflicts=await Store.listConflicts();for(const conflict of conflicts){const choice=await conflictDialog(conflict);if(!choice)break;await Store.resolveConflict(conflict.table,conflict.local.id,choice,conflict.local.updated_at);UI.notify('Cadence',choice==='local'?'已保留本机版本，等待同步':'已采用云端版本');}await syncState();await route();}
  function conflictDialog({table,local,remote,fields,title,projectLabels}){return new Promise(resolve=>{const labels={date:'日期',content:table==='expenses'?'支出内容':'任务内容',category:'方向',status:'状态',urgent:'紧急',completion_note:'完成说明',project_id:'项目关联',name:'名称',title:'名称',notes:'说明',start_date:'开始日期',due_date:'截止日期',done_date:'完成日期',added_date:'添加日期',completed_date:'完成日期',amount_minor:'金额',currency:'币种',refund_of:'退款关联',source_refs:'来源引用',url:'链接',progress:'进度',freq:'频率',interval:'间隔',days:'每周日期',dom:'每月日期',anchor_date:'起始日期',enabled:'启用',plan_title:'原计划名称',md:'杂记正文',annotations:'批注',attachments:'附件'},keys=fields||Object.keys(labels);const describe=(rec,side)=>keys.filter(field=>labels[field]&&rec[field]!==undefined).map(field=>labels[field]+'：'+(field==='annotations'?(rec.annotations||[]).map(item=>(item.detached?'[待重新定位] ':'')+item.quote+'：'+item.text).join('\n')||'无批注':field==='attachments'?(rec[field]||[]).map(item=>item.name).join('、')||'无附件':field==='project_id'&&projectLabels?projectLabels[side]:field==='status'?UI.planStatus(rec[field]).label:field==='freq'?({daily:'每天',weekly:'每周',monthly:'每月'}[rec[field]]||rec[field]):['enabled','urgent'].includes(field)?(rec[field]?'是':'否'):field==='amount_minor'&&table==='expenses'&&rec[field]!=null?(()=>{const currency=rec.currency||'CNY';try{const digits=new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits;return new Intl.NumberFormat('zh-CN',{style:'currency',currency}).format(rec[field]/Math.pow(10,digits));}catch{return String(rec[field])}})():field==='refund_of'&&rec[field]?'关联原支出':field==='source_refs'&&rec[field]?'已关联来源':String(rec[field]))).join('\n');const fieldScoped=Array.isArray(fields),dialog=document.createElement('dialog');dialog.className='edit-dialog conflict-dialog';dialog.innerHTML=UI.sanitizeHtml('<h2>'+(title||'处理同步冲突')+'</h2>'+(fieldScoped?'':'<p class="meta">'+(['expenses','learning_items'].includes(table)?'本机和云端都有修改。选择“保留本机”仅重放本机排队修改的字段，其他字段采用云端值。':'本机和云端都有修改。请选择要保留的版本。')+'</p>')+'<div class="conflict-columns"><section><h3>本机版本</h3><pre>'+UI.esc(describe(local,'local'))+'</pre></section><section><h3>云端版本</h3><pre>'+UI.esc(describe(remote,'remote'))+'</pre></section></div><div class="dialog-actions"><button class="ghost-btn" data-choice="">稍后处理</button><button class="ghost-btn" data-choice="remote">采用云端</button><button class="btn" data-choice="local">保留本机</button></div>');let result=null;dialog.onclick=e=>{const button=e.target.closest('[data-choice]');if(button){result=button.dataset.choice||null;dialog.close();}};dialog.onclose=()=>{dialog.remove();resolve(result);};document.body.append(dialog);dialog.showModal();});}
  function refreshCurrentView(){
    if(state.route==='plan'||state.route==='misc'){
      renderPlanList().catch(e=>UI.notify('刷新失败',e.message));
      renderRecur().catch(e=>UI.notify('重复安排刷新失败',e.message));
      renderTemplates().catch(e=>UI.notify('模板刷新失败',e.message));
    }else if(state.route==='gantt')refreshGanttView().catch(e=>UI.notify('项目视图刷新失败',e.message));
    else if(window.CadenceDashboard&&window.CadenceDashboard.refresh)window.CadenceDashboard.refresh().catch(e=>UI.notify('统计刷新失败',e.message));
  }
  window.addEventListener('cadence-store-change',()=>{syncState().catch(()=>{});refreshCurrentView();});
  window.addEventListener('offline',()=>syncState().catch(()=>{}));
  window.addEventListener('online',()=>{syncState().catch(()=>{});if(!Store.isLocal&&window.CadenceSync)window.CadenceSync.sync().catch(e=>UI.notify('重连同步失败',e.message));});
  window.addEventListener('cadence-sync',()=>{syncState().catch(()=>{});refreshCurrentView();});
  window.addEventListener('unhandledrejection',e=>{UI.notify('操作失败',e.reason&&e.reason.message||'请重试');});
  document.addEventListener('DOMContentLoaded',()=>init().then(syncState).catch(e=>UI.notify('启动失败',e.message)));
})();
