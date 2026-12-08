/* Read-only statistics view. No historical record content is rendered. */
(function (global) {
  'use strict';

  const domain = () => global.CadenceDomain;
  let renderSequence = 0, currentRefresh = () => Promise.resolve();
  const text = value => String(value == null ? '' : value).trim();
  const dateOK = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
  const localToday = () => {
    const now = new Date();
    return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  };
  const day = (date, offset) => {
    const [y, m, d] = date.split('-').map(Number);
    const value = new Date(y, m - 1, d, 12);
    value.setDate(value.getDate() + offset);
    return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
  };
  const between = (date, from, to) => dateOK(date) && date >= from && date <= to;
  const nonEmpty = value => text(value).length > 0;
  const firstHistoryDate = (data, today) => {
    const dates = [
      ...(data.plans || []).map(item => item && item.date),
      ...(data.done || []).map(item => item && item.date),
      ...(data.misc || []).map(item => item && item.date),
      ...(data.events || []).map(item => item && item.effective_date),
    ].filter(date => dateOK(date) && date <= today);
    return dates.length ? dates.reduce((first, date) => date < first ? date : first, today) : today;
  };

  function compute(input) {
    const plans = input.plans || [], events = input.events || [], projects = input.projects || [],
      done = input.done || [], misc = input.misc || [], today = input.today || localToday();
    const requestedStart = input.start, requestedEnd = input.end;
    const start = dateOK(requestedStart) && requestedStart > today ? today : requestedStart;
    const end = dateOK(requestedEnd) && requestedEnd > today ? today : requestedEnd;
    const validRange = dateOK(start) && dateOK(end) && start <= end;
    const inRangePlans = validRange ? plans.filter(p => p && between(p.date, start, end)) : [];
    const rangedDoneRecords = validRange ? done.filter(r => r && between(r.date, start, end)) : [];
    const inRangeDone = rangedDoneRecords.filter(r => domain().hasWork(r.content));
    const inRangeMisc = validRange ? misc.filter(r => r && between(r.date, start, end) && nonEmpty(r.md)) : [];
    const planHasExecution = plan => domain().planExecuted(plan, inRangeDone);
    const planById = new Map(plans.filter(p => p && p.id).map(p => [p.id, p]));
    const inRangePlanById = new Map(inRangePlans.filter(p => p.id).map(p => [p.id, p]));
    const planIdentity = plan => plan.id || plan;
    const plannedByDate = new Map(), executedByDate = new Map(), standaloneDoneByDate = new Map(), activePlanIds = new Set();
    const addPlan = (map, date, identity) => {
      if (!map.has(date)) map.set(date, new Set());
      map.get(date).add(identity);
    };
    for (const plan of inRangePlans) {
      addPlan(plannedByDate, plan.date, planIdentity(plan));
      if (planHasExecution(plan)) {
        const identity = planIdentity(plan);
        activePlanIds.add(identity);
        addPlan(executedByDate, plan.date, identity);
      }
    }
    for (const record of inRangeDone) {
      const plan = record.plan_id && inRangePlanById.get(record.plan_id);
      if (plan) {
        const identity = planIdentity(plan);
        activePlanIds.add(identity);
        addPlan(executedByDate, plan.date, identity);
      } else {
        standaloneDoneByDate.set(record.date, (standaloneDoneByDate.get(record.date) || 0) + 1);
      }
    }

    const projectIds = new Set();
    for (const plan of inRangePlans) if (plan.project_id) projectIds.add(plan.project_id);
    for (const record of inRangeDone) if (record.project_id) projectIds.add(record.project_id);
    const independentDoneCount = inRangeDone.filter(record => !record.project_id && !record.plan_id).length;
    const existingProjects = new Map(projects.filter(p => p && p.id).map(p => [p.id, p]));
    const statusCounts = { todo: 0, doing: 0, done: 0, paused: 0, deleted: 0 };
    const endEvents = events;
    for (const id of projectIds) {
      if (!existingProjects.has(id)) { statusCounts.deleted++; continue; }
      const status = domain().projectStatus(id, end, endEvents, existingProjects.get(id)).status;
      if (statusCounts[status] != null) statusCounts[status]++;
    }

    const projectDays = new Map();
    const addProjectDay = (id, date) => {
      if (!id || !dateOK(date)) return;
      if (!projectDays.has(id)) projectDays.set(id, new Set());
      projectDays.get(id).add(date);
    };
    for (const plan of inRangePlans) if (plan.project_id && domain().planExecuted(plan, inRangeDone)) addProjectDay(plan.project_id, plan.date);
    for (const record of inRangeDone) {
      const plan = record.plan_id && planById.get(record.plan_id);
      const projectId = record.project_id || (plan && plan.project_id);
      if (projectId) addProjectDay(projectId, record.date);
    }
    const projectActivity = [...projectDays].map(([id, dates]) => ({
      id, name: existingProjects.has(id) ? (text(existingProjects.get(id).name) || '未命名项目') : '原项目已删除', archived: !!(existingProjects.get(id)&&existingProjects.get(id).archived),
      days: dates.size
    })).sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));

    const dates = [];
    const totalDays = validRange ? Math.max(0, Math.round((new Date(end + 'T12:00:00') - new Date(start + 'T12:00:00')) / 86400000) + 1) : 0;
    for (let i = 0; i < totalDays; i++) dates.push(day(start, i));
    const dailyActivity = dates.map(date => {
      const a = Math.max(0, (plannedByDate.get(date) || new Set()).size - (executedByDate.get(date) || new Set()).size);
      const b = (executedByDate.get(date) || new Set()).size + (standaloneDoneByDate.get(date) || 0);
      return { date, a, b, total: a + b };
    });
    const weekly = [];
    for (let i = 0; i < dailyActivity.length;) {
      const weekday = new Date(dailyActivity[i].date + 'T12:00:00').getDay();
      const throughSunday = 7 - ((weekday + 6) % 7);
      const slice = dailyActivity.slice(i, i + throughSunday);
      const a = slice.reduce((sum, item) => sum + item.a, 0), b = slice.reduce((sum, item) => sum + item.b, 0);
      weekly.push({ date: slice[0].date, endDate: slice[slice.length - 1].date, a, b, total: a + b });
      i += slice.length;
    }
    return {
      start, end, planCount: inRangePlans.length, taskCount: activePlanIds.size, projectCount: projectIds.size,
      doneRecordCount: rangedDoneRecords.length, independentDoneCount, miscDays: new Set(inRangeMisc.map(item => item.date)).size,
      statusCounts, projectActivity, dailyActivity, weeklyActivity: weekly,
    };
  }

  function render(context) {
    const renderId = ++renderSequence;
    const store = context.store, ui = context.ui, root = context.root;
    let today = context.today || ui.todayKey();
    const state = { preset: '30', start: day(today, -29), end: today, trend: 'daily', learningFilter: 'all', learningQuery: '' };
    const esc = ui.esc;
    const style = `<style>
      #view .dash{max-width:100%;min-width:0;color:var(--text-1);font-size:20px;line-height:1.55}
      #view .dash h1{font-size:19px;font-weight:600;margin:0} #view .dash h2{font-size:19px;font-weight:600;margin:0 0 12px}
      #view .dash small,#view .dash .dash-help{font-size:16px;color:var(--text-3)}
      #view .dash-head{display:flex;justify-content:space-between;gap:18px;align-items:baseline;margin:8px 0 24px}
      #view .dash-range{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 28px}
      #view .dash-range button{font:inherit;font-size:16px;padding:5px 10px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--text-2);cursor:pointer}
      #view .dash-range button[aria-pressed=true]{color:var(--accent);border-color:var(--accent)}
      #view .dash-range input{font:inherit;font-size:16px;min-width:0;width:150px;padding:6px;border:0;border-bottom:1px solid var(--line);background:transparent;color:var(--text-1)}
      #view .dash-metrics{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:16px 22px;margin-bottom:32px}
      #view .dash-metric{min-width:0;border-left:2px solid var(--line);padding-left:14px}
      #view .dash-metric b{display:block;font-size:28px;font-weight:600;color:var(--accent);line-height:1.25}
      #view .dash-metric span{display:block;font-size:16px;color:var(--text-2);overflow-wrap:anywhere}
      #view .dash-section{margin:28px 0;min-width:0} #view .dash-grid{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(230px,.8fr);gap:32px}
      #view .dash-chart{width:100%;overflow:hidden} #view .dash-chart svg{display:block;width:100%;height:210px;overflow:visible}
      #view .dash-axis{font-size:12px;fill:var(--text-3)} #view .dash-bar-red{fill:#c45a56} #view .dash-bar-blue{fill:#5d83bd}
      #view .dash-legend{display:flex;gap:20px;flex-wrap:wrap;margin:0 0 8px;font-size:16px;color:var(--text-2)}
      #view .dash-legend-item{display:inline-flex;gap:7px;align-items:center} #view .dash-swatch{width:12px;height:12px;display:inline-block}
      #view .dash-swatch-red{background:#c45a56} #view .dash-swatch-blue{background:#5d83bd}
      #view .dash-status{display:flex;gap:18px;flex-wrap:wrap;font-size:16px;color:var(--text-2)} #view .dash-status b{color:var(--text-1);font-weight:600}
      #view .dash-projects{display:grid;gap:12px;max-width:760px} #view .dash-project{display:grid;grid-template-columns:minmax(0,2fr) minmax(80px,3fr) auto;gap:12px;align-items:center;min-width:0;font-size:16px}
      #view .dash-project-name{overflow-wrap:anywhere} #view .dash-track{height:8px;background:#edf0f4;overflow:hidden} #view .dash-fill{height:100%;background:#6f91c2}
      @media(max-width:760px){#view .dash-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}#view .dash-grid{grid-template-columns:1fr}#view .dash-head{align-items:flex-start;flex-direction:column}#view .dash-project{grid-template-columns:minmax(0,1fr) minmax(40px,1fr) auto}}
    </style>`;

    function chart(values) {
      if (!values.length || values.every(item => item.total === 0)) return '<p class="dash-help">所选范围无任务或有效记录</p>';
      const max = Math.max(1, ...values.map(item => item.total)), width = 640, height = 205,
        left = 52, right = 12, top = 30, bottom = 154, plotWidth = width - left - right, plotHeight = bottom - top;
      const slot = plotWidth / values.length, barWidth = Math.max(1, Math.min(28, slot * 0.7));
      const svgBars = values.map((item, i) => {
        if (!item.total) return '';
        const aHeight = item.a / max * plotHeight, bHeight = item.b / max * plotHeight;
        const x = left + i * slot + (slot - barWidth) / 2, totalHeight = aHeight + bHeight;
        const period = state.trend === 'weekly' ? `${item.date} 至 ${item.endDate}` : item.date;
        const unit = state.trend === 'weekly' ? '项/周' : '项/日', aPct = Math.round(item.a / item.total * 100), bPct = 100 - aPct;
        const tip = `${period}\n未记录任务 a：${item.a}（${aPct}%）\n有效记录 b：${item.b}（${bPct}%）\n总数：${item.total} ${unit}`;
        const red = item.a ? `<rect class="dash-bar-red" x="${x}" y="${bottom - aHeight}" width="${barWidth}" height="${aHeight}"><title>${esc(tip)}</title></rect>` : '';
        const blue = item.b ? `<rect class="dash-bar-blue" x="${x}" y="${bottom - totalHeight}" width="${barWidth}" height="${bHeight}"><title>${esc(tip)}</title></rect>` : '';
        return red + blue;
      }).join('');
      const ticks = [...new Set([0, Math.floor((values.length - 1) / 2), values.length - 1])];
      const xTicks = ticks.map(index => {
        const item = values[index], x = left + index * slot + slot / 2;
        const label = state.trend === 'weekly' ? `${item.date.slice(5)}–${item.endDate.slice(5)}` : item.date.slice(5);
        const anchor = index === 0 ? 'start' : index === values.length - 1 ? 'end' : 'middle';
        return `<text class="dash-axis" x="${x}" y="178" text-anchor="${anchor}">${esc(label)}</text>`;
      }).join('');
      return `<div class="dash-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${state.trend === 'daily' ? '按天' : '按周'}未记录任务与有效记录堆叠图"><text class="dash-axis" x="${left}" y="16">任务与记录数（项/${state.trend === 'weekly' ? '周' : '日'}）</text><line x1="${left}" y1="${top}" x2="${left}" y2="${bottom}" stroke="#d7dce4"/><line x1="${left}" y1="${bottom}" x2="${width - right}" y2="${bottom}" stroke="#d7dce4"/><text class="dash-axis" x="${left - 7}" y="${top + 4}" text-anchor="end">${max}</text><text class="dash-axis" x="${left - 7}" y="${bottom + 4}" text-anchor="end">0</text>${svgBars}${xTicks}</svg></div>`;
    }
    function paint(data) {
      const metrics = [
        [data.planCount, '计划数'], [data.taskCount, '有执行记录的任务'], [data.projectCount, '涉及项目'],
        [data.doneRecordCount, 'DONE 全部记录'], [data.independentDoneCount, '独立随记（无任务/项目关联）'], [data.miscDays, '有杂记的记录天数']
      ];
      const learningCounts={all:(contextData.learning||[]).length,open:(contextData.learning||[]).filter(item=>!item.completed_date).length,done:(contextData.learning||[]).filter(item=>!!item.completed_date).length};
      const maxDays = Math.max(1, ...data.projectActivity.map(item => item.days));
      const projects = data.projectActivity.length ? data.projectActivity.map(item => `<div class="dash-project"><span class="dash-project-name${item.archived?' project-name-status status-todo status-archived':''}">${esc(item.name)}</span><span class="dash-track"><span class="dash-fill" style="display:block;width:${Math.round(item.days / maxDays * 100)}%"></span></span><span>${item.days} 天</span></div>`).join('') : '<p class="dash-help">所选范围没有项目执行记录</p>';
      root.innerHTML = `${style}<div class="dash">
        <header class="dash-head"><h1>统计</h1><small>${esc(data.start)} 至 ${esc(data.end)}</small></header>
        <div class="dash-range" aria-label="统计日期范围">
          <button type="button" data-days="7" aria-pressed="${state.preset === '7'}">7 天</button><button type="button" data-days="30" aria-pressed="${state.preset === '30'}">30 天</button><button type="button" data-days="90" aria-pressed="${state.preset === '90'}">90 天</button><button type="button" data-global="true" aria-pressed="${state.preset === 'global'}">全局</button><button type="button" data-custom="true" aria-pressed="${state.preset === 'custom'}">自定义</button>
          <input type="date" data-start aria-label="开始日期" value="${esc(state.start)}"><span>至</span><input type="date" data-end aria-label="结束日期" value="${esc(state.end)}">
        </div>
        <section class="dash-metrics" aria-label="范围统计">${metrics.map(([value, label]) => `<div class="dash-metric"><b>${value}</b><span>${esc(label)}</span></div>`).join('')}</section>
        <section class="dash-section"><h2>活动趋势</h2><div class="dash-legend"><span class="dash-legend-item"><span class="dash-swatch dash-swatch-red"></span>未记录任务（a）</span><span class="dash-legend-item"><span class="dash-swatch dash-swatch-blue"></span>有效记录（b）</span></div><div class="dash-range"><button type="button" data-trend="daily" aria-pressed="${state.trend === 'daily'}">按天</button><button type="button" data-trend="weekly" aria-pressed="${state.trend === 'weekly'}">按周</button></div>${chart(state.trend === 'daily' ? data.dailyActivity : data.weeklyActivity)}</section>
        <section class="dash-section"><h2>项目状态（截至 ${esc(data.end)}）</h2><div class="dash-status"><span>未开始 <b>${data.statusCounts.todo}</b></span><span>进行中 <b>${data.statusCounts.doing}</b></span><span>搁置 <b>${data.statusCounts.paused}</b></span><span>已完成 <b>${data.statusCounts.done}</b></span><span>原项目已删除 <b>${data.statusCounts.deleted}</b></span></div></section>
        <section class="dash-section"><h2>项目投入（记录天数）</h2><div class="dash-projects">${projects}</div></section>
        <section class="dash-section learning-stat-section"><div class="learning-stat-head"><h2>待办</h2>${ui.addButton('id="learningStatAdd"','添加待办')}</div><div class="learning-stat-controls"><div class="learning-filters" role="group" aria-label="待办状态筛选"><button type="button" data-learning-filter="all" aria-pressed="${state.learningFilter==='all'}">全部 (${learningCounts.all})</button><button type="button" data-learning-filter="open" aria-pressed="${state.learningFilter==='open'}">未完成 (${learningCounts.open})</button><button type="button" data-learning-filter="done" aria-pressed="${state.learningFilter==='done'}">已完成 (${learningCounts.done})</button></div><input class="input" id="learningStatSearch" type="search" aria-label="搜索待办" placeholder="搜索名称和说明" value="${esc(state.learningQuery)}"></div><div id="learningStatList" class="learning-list learning-stat-list"></div></section>
      </div>`;
      renderLearningList();
      root.querySelectorAll('[data-days]').forEach(button => button.addEventListener('click', () => {
        state.preset = button.dataset.days; state.end = today; state.start = day(today, 1 - Number(button.dataset.days)); refresh();
      }));
      root.querySelector('[data-global]').addEventListener('click', () => { state.preset = 'global'; state.start = firstHistoryDate(contextData, today); state.end = today; refresh(); });
      root.querySelector('[data-custom]').addEventListener('click', () => { state.preset = 'custom'; refresh(); });
      root.querySelector('[data-start]').addEventListener('change', event => { state.start = event.target.value; state.preset = 'custom'; refresh(); });
      root.querySelector('[data-end]').addEventListener('change', event => { state.end = event.target.value; state.preset = 'custom'; refresh(); });
      root.querySelectorAll('[data-trend]').forEach(button => button.addEventListener('click', () => { state.trend = button.dataset.trend; paint(data); }));
      root.querySelectorAll('[data-learning-filter]').forEach(button=>button.addEventListener('click',()=>{state.learningFilter=button.dataset.learningFilter;root.querySelectorAll('[data-learning-filter]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));renderLearningList();}));
      root.querySelector('#learningStatSearch').addEventListener('input',event=>{state.learningQuery=event.target.value;renderLearningList();});
      root.querySelector('#learningStatAdd').addEventListener('click',async event=>{const values=await global.CadenceUI.editForm('添加待办',[{name:'title',label:'名称',required:true,focus:true},{name:'notes',label:'说明（可选）',type:'textarea'}],{anchor:event});if(!values)return;try{await store.put('learning_items',{title:values.title.trim(),added_date:today,completed_date:null,notes:values.notes.trim(),url:''});await refreshData();}catch(error){ui.notify('添加失败',error.message);}});
      root.querySelector('#learningStatList').addEventListener('change',async event=>{const checkbox=event.target.closest('[data-learning-check]');if(!checkbox)return;checkbox.disabled=true;try{await store.setLearningCompleted(checkbox.dataset.learningCheck,checkbox.checked?today:null);await refreshData();}catch(error){ui.notify('状态更新失败',error.message);await refreshData();}});
      root.querySelector('#learningStatList').addEventListener('click',async event=>{const remove=event.target.closest('[data-learning-delete]');if(remove&&global.CadenceLifeUI){event.preventDefault();event.stopPropagation();if(await global.CadenceUI.confirmDelete('删除待办','该待办记录将被删除。'))await global.CadenceLifeUI.deleteWithUndo('learning_items',remove.dataset.learningDelete,'待办记录',refreshData);return;}const detail=event.target.closest('[data-learning-detail]');if(detail&&global.CadenceLifeUI)await global.CadenceLifeUI.editLearningItem(detail.dataset.learningDetail,refreshData,event);});
    }
    function renderLearningList(){const box=root.querySelector('#learningStatList');if(!box||!contextData)return;let items=(contextData.learning||[]).slice().sort((a,b)=>String(b.completed_date||b.added_date||'').localeCompare(String(a.completed_date||a.added_date||''))||text(a.title).localeCompare(text(b.title)));const query=state.learningQuery.trim().toLocaleLowerCase();items=items.filter(item=>(state.learningFilter==='all'||(state.learningFilter==='done')===!!item.completed_date)&&(!query||[item.title,item.notes,item.url].some(value=>text(value).toLocaleLowerCase().includes(query))));box.innerHTML=global.CadenceLifeUI?global.CadenceLifeUI.renderLearningRows(items,today,true):'<div class="empty">待办模块尚未加载</div>';}
    let contextData;
    function refresh() {
      if(!contextData)return;
      if (dateOK(state.start) && state.start > today) state.start = today;
      if (dateOK(state.end) && state.end > today) state.end = today;
      paint(compute(Object.assign(contextData, { start: state.start, end: state.end })));
    }
    const refreshData = () => Promise.all(['daily_plans', 'projects', 'done_today', 'misc', 'project_status_events', 'learning_items'].map(table => store.list(table)))
      .then(([plans, projects, done, misc, events, learning]) => { if(renderId!==renderSequence||!root.isConnected)return;today=ui.todayKey();contextData = { plans, projects, done, misc, events, learning, today, start: state.start, end: state.end }; refresh(); })
      .catch(() => { if(renderId===renderSequence&&root.isConnected)root.innerHTML = `${style}<div class="dash"><h1>统计</h1><p class="dash-help">统计数据暂时无法读取。</p></div>`; });
    currentRefresh=()=>renderId===renderSequence?refreshData():Promise.resolve();
    return refreshData();
  }

  global.CadenceDashboard = { compute, render, refresh: () => currentRefresh() };
})(typeof window !== 'undefined' ? window : globalThis);
