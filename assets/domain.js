/* Cadence domain rules for dated work and project status. */
(function (global) {
  'use strict';

  const STATUS = new Set(['todo', 'doing', 'done', 'paused']);
  const NO_WORK = new Set(['', 'x', '×', '-', '没做', '未做', '未开始', '未完成']);
  const clean = value => String(value == null ? '' : value).trim();
  const LEGACY_IMPORT_ID = /^\d{2}-[A-Z]{1,3}\d+-L\d+-P\d+-(?:\d{4}-\d{2}-\d{2}|undated)$/i;
  const LEGACY_PROJECT_ORDER = /^(\d{2})-A(\d+)-L\d+-P\d+-(?:\d{4}-\d{2}-\d{2}|undated)$/i;

  function localDate(value) {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return '';
      value = new Date(value);
      if (!Number.isFinite(value.getTime())) return '';
      return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
    }
    const match = String(value == null ? '' : value).match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : '';
  }

  function timestampDate(record) {
    const created = Number(record && record.created_at) || 0;
    const updated = Number(record && record.updated_at) || 0;
    const seeded = /^(?:migration|legacy-import):/.test(String(record && record.source || ''));
    const importedId = LEGACY_IMPORT_ID.test(String(record && record.id || ''));
    if (created > 0 && updated === created && (seeded || importedId)) return '';
    const stamp = updated > created ? updated : (created || updated);
    return stamp > 0 ? localDate(stamp) : '';
  }

  function projectActivityDates(projects, context) {
    context = context || {};
    const today = localDate(context.today) || localDate(Date.now());
    const activity = new Map();
    const projectIds = new Set((projects || []).map(project => project && project.id).filter(Boolean));
    const planProjectById = new Map();
    const add = (projectId, value) => {
      if (!projectId || !projectIds.has(projectId)) return;
      const date = localDate(value);
      if (!date || date > today) return;
      const current = activity.get(projectId) || '';
      if (date > current) activity.set(projectId, date);
    };
    const addUpdate = (record, projectId) => add(projectId, timestampDate(record));

    for (const project of projects || []) {
      if (!project || !project.id) continue;
      addUpdate(project, project.id);
      add(project.id, project.done_date);
    }
    for (const plan of context.plans || []) {
      if (!plan) continue;
      if (plan.id && plan.project_id) planProjectById.set(plan.id, plan.project_id);
      add(plan.project_id, plan.date);
      addUpdate(plan, plan.project_id);
    }
    for (const record of context.doneToday || []) {
      if (!record) continue;
      const projectId = record.project_id || planProjectById.get(record.plan_id);
      add(projectId, record.date);
      addUpdate(record, projectId);
    }
    for (const event of context.events || []) {
      if (!event) continue;
      add(event.project_id, event.effective_date);
      addUpdate(event, event.project_id);
    }
    for (const task of context.tasks || []) {
      if (!task) continue;
      add(task.project_id, task.done_date);
      addUpdate(task, task.project_id);
    }
    return activity;
  }

  function projectProgressDates(projects, context) {
    context = context || {};
    const today = localDate(context.today) || localDate(Date.now());
    const projectIds = new Set((projects || []).map(project => project && project.id).filter(Boolean));
    const plansById = new Map(), plansByProject = new Map(), doneByPlan = new Map(), progress = new Map();
    const add = (projectId, value) => {
      if (!projectId || !projectIds.has(projectId)) return;
      const date = localDate(value);
      if (!date || date > today) return;
      if (date > (progress.get(projectId) || '')) progress.set(projectId, date);
    };
    for (const plan of context.plans || []) {
      if (!plan || !plan.id) continue;
      plansById.set(plan.id, plan);
      if (plan.project_id && projectIds.has(plan.project_id)) {
        if (!plansByProject.has(plan.project_id)) plansByProject.set(plan.project_id, []);
        plansByProject.get(plan.project_id).push(plan);
      }
    }
    for (const record of context.doneToday || []) {
      const recordDate = localDate(record && record.date);
      if (!record || !hasWork(record.content) || !recordDate || recordDate > today) continue;
      if (record.plan_id) {
        if (!doneByPlan.has(record.plan_id)) doneByPlan.set(record.plan_id, []);
        doneByPlan.get(record.plan_id).push(record);
      }
      if (record.project_id && (!record.plan_id || !plansById.has(record.plan_id))) add(record.project_id, recordDate);
    }
    for (const [projectId, plans] of plansByProject) {
      for (const plan of plans) {
        const date = localDate(plan.date);
        if (!date || date > today) continue;
        const records = doneByPlan.get(plan.id) || [];
        if (!planExecuted(plan, records)) continue;
        add(projectId, date);
        for (const record of records) add(projectId, record.date);
      }
    }
    return progress;
  }

  function projectSourceOrder(project) {
    const match = LEGACY_PROJECT_ORDER.exec(String(project && project.id || ''));
    return match ? { sheet: Number(match[1]), row: Number(match[2]) } : null;
  }

  function sortProjectHistory(plans) {
    return (plans || []).slice().sort((a, b) => String(b && b.date || '').localeCompare(String(a && a.date || '')));
  }

  function sortRecordsByOrder(records) {
    return (records || []).map((record, index) => ({ record, index }))
      .sort((a, b) => {
        const ao = Number.isFinite(a.record && a.record.sort_order) ? a.record.sort_order : null;
        const bo = Number.isFinite(b.record && b.record.sort_order) ? b.record.sort_order : null;
        if (ao !== null && bo !== null && ao !== bo) return ao - bo;
        if (ao !== null && bo === null) return -1;
        if (ao === null && bo !== null) return 1;
        const createdA = Number.isFinite(a.record && a.record.created_at) ? a.record.created_at : null;
        const createdB = Number.isFinite(b.record && b.record.created_at) ? b.record.created_at : null;
        if (createdA !== null && createdB !== null && createdA !== createdB) return createdA - createdB;
        if (createdA !== null && createdB === null) return -1;
        if (createdA === null && createdB !== null) return 1;
        return a.index - b.index;
      }).map(item => item.record);
  }

  function sortPlansByOrder(plans, date) {
    const scoped = date == null ? plans || [] : (plans || []).filter(plan => plan && plan.date === date);
    return sortRecordsByOrder(scoped);
  }

  function sortTemplatesByOrder(templates, groupId) {
    const scoped = groupId == null ? templates || [] : (templates || []).filter(template => template && template.group_id === groupId);
    return sortRecordsByOrder(scoped);
  }

  function sortDoneByDateOrder(records) {
    const dates = [...new Set((records || []).map(row => row && row.date || ''))].sort((a, b) => b.localeCompare(a));
    return dates.flatMap(date => sortRecordsByOrder((records || []).filter(row => (row && row.date || '') === date)));
  }

  function mergeProjectHistoryRows(rows) {
    const ordered = (rows || []).map((row, index) => ({ row: Object.assign({}, row), index }))
      .sort((a, b) => String(b.row.date || '').localeCompare(String(a.row.date || '')) || a.index - b.index);
    const dateCounts = new Map();
    for (const item of ordered) {
      const date = localDate(item.row.date);
      if (date) dateCounts.set(date, (dateCounts.get(date) || 0) + 1);
    }
    const taskKey = row => String(!row || row.task == null ? '' : row.task).trim();
    const completionKey = row => {
      const completions = (Array.isArray(row && row.completions) ? row.completions : []).filter(hasWork);
      return completions.length ? completions.join('；') : 'X';
    };
    const nextDate = date => {
      const [year, month, day] = date.split('-').map(Number);
      const value = new Date(Date.UTC(year, month - 1, day + 1));
      return [value.getUTCFullYear(), String(value.getUTCMonth() + 1).padStart(2, '0'), String(value.getUTCDate()).padStart(2, '0')].join('-');
    };
    const result = [];
    for (let index = 0; index < ordered.length;) {
      const first = ordered[index].row, firstDate = localDate(first.date);
      if (!firstDate || dateCounts.get(firstDate) !== 1) {
        if (firstDate) first.date_start = first.date_end = firstDate;
        result.push(first);
        index++;
        continue;
      }
      let end = index + 1, olderDate = firstDate;
      while (end < ordered.length) {
        const candidate = ordered[end].row, candidateDate = localDate(candidate.date);
        if (!candidateDate || dateCounts.get(candidateDate) !== 1 || nextDate(candidateDate) !== olderDate ||
          taskKey(candidate) !== taskKey(first) || completionKey(candidate) !== completionKey(first)) break;
        olderDate = candidateDate;
        end++;
      }
      const merged = Object.assign({}, first, { date_start: olderDate, date_end: firstDate });
      result.push(merged);
      index = end;
    }
    return result;
  }

  function sortProjectsByRecentActivity(projects, context) {
    const result = (projects || []).slice();
    context = context || {};
    const today = localDate(context.today) || localDate(Date.now());
    const progressDates = projectProgressDates(result, context);
    const sourceIndexes = new Map(result.map((project, index) => [project, index]));
    const stateOf = project => {
      const state = projectStatus(project && project.id, today, context.events);
      if (state.event) return state;
      const doneDate = localDate(project && project.done_date);
      return doneDate && doneDate <= today ? { status: 'done', event: null } : state;
    };
    const validDate = value => {
      const date = localDate(value);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
      const [year, month, day] = date.split('-').map(Number), parsed = new Date(Date.UTC(year, month - 1, day));
      return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day ? date : '';
    };
    const dueDate = project => validDate(project && project.due_date);
    const addedDate = project => validDate(project && project.added_date);
    const completionDate = project => {
      const state = stateOf(project);
      return state.status === 'done' ? validDate(state.event && state.event.effective_date || project && project.done_date) : '';
    };
    const compareDateAscending = (a, b) => {
      if (a === b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b);
    };
    const stableSourceOrder = (a, b) => {
      const sourceA = projectSourceOrder(a), sourceB = projectSourceOrder(b);
      if (sourceA && sourceB) return sourceA.sheet - sourceB.sheet || sourceA.row - sourceB.row || sourceIndexes.get(a) - sourceIndexes.get(b);
      return sourceIndexes.get(a) - sourceIndexes.get(b);
    };
    const rank = { doing: 0, todo: 1, paused: 2, done: 3 };
    result.sort((a, b) => {
      const archivedA = !!(a && a.archived), archivedB = !!(b && b.archived);
      if (archivedA !== archivedB) return archivedA ? 1 : -1;
      const stateA = stateOf(a), stateB = stateOf(b), statusA = stateA.status || 'todo', statusB = stateB.status || 'todo';
      const statusOrder = (rank[statusA] == null ? rank.todo : rank[statusA]) - (rank[statusB] == null ? rank.todo : rank[statusB]);
      if (statusOrder) return statusOrder;
      if (statusA === 'doing') {
        const progressA = progressDates.get(a && a.id) || '', progressB = progressDates.get(b && b.id) || '';
        if (!!progressA !== !!progressB) return progressA ? -1 : 1;
        if (progressA !== progressB) return progressB.localeCompare(progressA);
        if (!progressA) {
          const addedOrder = compareDateAscending(addedDate(a), addedDate(b));
          return addedOrder || compareDateAscending(dueDate(a), dueDate(b)) || stableSourceOrder(a, b);
        }
      }
      if (statusA === 'done') {
        const doneA = completionDate(a), doneB = completionDate(b);
        if (doneA !== doneB) return doneB.localeCompare(doneA);
        return stableSourceOrder(a, b);
      }
      const deadlineOrder = compareDateAscending(dueDate(a), dueDate(b));
      if (deadlineOrder) return deadlineOrder;
      const addedOrder = compareDateAscending(addedDate(a), addedDate(b));
      if (addedOrder) return addedOrder;
      return stableSourceOrder(a, b);
    });
    return result;
  }

  function taskText(record, project) {
    record = record || {};
    const content = clean(record.content);
    const category = clean(record.category);
    const projectName = clean(project && project.name);
    if (projectName && category === projectName) return content;
    if (category && content) return category + '：' + content;
    return category || content;
  }

  function hasWork(note) {
    const value = String(note == null ? '' : note).replace(/\s+/g, '').toLowerCase();
    return !NO_WORK.has(value);
  }

  function planCompleted(plan) {
    if (!plan) return false;
    if (plan.day_completion === 'done') return true;
    if (plan.day_completion === 'open') return false;
    return !plan.project_id && plan.status === 'done';
  }

  function planCompletionAfterProjectChange(current, nextProjectId) {
    if (!current) return undefined;
    if ((current.project_id || '') === (nextProjectId || '')) return current.day_completion;
    if (current.day_completion === 'done' || current.day_completion === 'open') return current.day_completion;
    return planCompleted(current) ? 'done' : 'open';
  }

  function planDisplayStatus(plan, linkedStatus) {
    if (!plan) return linkedStatus || 'todo';
    if (plan.project_id) return linkedStatus || 'todo';
    if (plan.day_completion === 'done') return 'done';
    if (plan.day_completion === 'open' && plan.status === 'done') return 'todo';
    return plan.status || 'todo';
  }

  function planExecuted(plan, doneToday) {
    if (!plan) return false;
    if (planCompleted(plan) || hasWork(plan.completion_note)) return true;
    return !!plan.id && (doneToday || []).some(record => record && record.plan_id === plan.id && hasWork(record.content));
  }

  function stagnationDays(startDate, lastActivityDate, referenceDate) {
    const start = localDate(startDate), last = localDate(lastActivityDate), reference = localDate(referenceDate);
    if (!start || !reference || start > reference || (last && last > reference)) return null;
    const baseline = last && last > start ? last : start;
    const [sy, sm, sd] = baseline.split('-').map(Number), [ry, rm, rd] = reference.split('-').map(Number);
    return Math.max(0, Math.round((Date.UTC(ry, rm - 1, rd) - Date.UTC(sy, sm - 1, sd)) / 86400000));
  }

  function stagnationAttrs(days) {
    if (!Number.isFinite(days) || days <= 0) return '';
    const ratio = Math.min(30, days) / 30;
    const overdue = days > 30 ? ' data-stagnation-overdue="true"' : '';
    return `style="--stagnation-mix:${ratio * 100}%" data-stagnation-days="${Math.min(30, days)}" data-stagnation-elapsed-days="${days}"${overdue}`;
  }

  function createdDate(record) {
    const created = Number(record && record.created_at) || 0;
    const updated = Number(record && record.updated_at) || 0;
    const seeded = /^(?:migration|legacy-import):/.test(String(record && record.source || ''));
    const importedId = LEGACY_IMPORT_ID.test(String(record && record.id || ''));
    if (!created || (updated === created && (seeded || importedId))) return '';
    return localDate(created);
  }

  function normalizeTaskKey(value) {
    return String(value == null ? '' : value).normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  }

  function createStagnationIndex(context, referenceDate) {
    context = context || {};
    const reference = localDate(referenceDate), projects = context.projects || [], plans = context.plans || [], done = context.doneToday || [];
    const projectById = new Map(projects.filter(item => item && item.id).map(item => [item.id, item]));
    const projectState = new Map(), taskState = new Map(), planProject = new Map(), plansById = new Map(), completedProjects = new Set(), stagnationExemptProjects = new Set();
    const state = map => key => { if (!map.has(key)) map.set(key, { start: '', last: '' }); return map.get(key); };
    const addStart = (entry, date) => { date = localDate(date); if (date && (!entry.start || date < entry.start)) entry.start = date; };
    const addLast = (entry, date) => { date = localDate(date); if (date && date <= reference && (!entry.last || date > entry.last)) entry.last = date; };
    const getProject = state(projectState), getTask = state(taskState);
    for (const project of projects) {
      if (!project || !project.id) continue;
      const entry = getProject(project.id);
      const legacy = projectSourceOrder(project);
      addStart(entry, legacy ? project.start_date : createdDate(project));
      addLast(entry, project.done_date);
      const doneDate = localDate(project.done_date);
      const currentStatus = projectStatus(project.id, reference, context.events);
      const isDone = currentStatus.status === 'done' || (!currentStatus.event && doneDate && doneDate <= reference);
      if (isDone) completedProjects.add(project.id);
      if (project.archived || currentStatus.status === 'paused' || isDone) stagnationExemptProjects.add(project.id);
    }
    for (const plan of plans) {
      if (!plan) continue;
      const id = plan.id || '';
      if (id) plansById.set(id, plan);
      const projectId = plan.project_id || '';
      if (id && projectId) planProject.set(id, projectId);
      const project = projectById.get(projectId);
      const key = projectId ? projectId : normalizeTaskKey(taskText(plan, null));
      if (!key) continue;
      const entry = projectId ? getProject(key) : getTask(key);
      addStart(entry, plan.date);
    }
    for (const record of done) {
      if (!record || !hasWork(record.content)) continue;
      const plan = plansById.get(record.plan_id), projectId = record.project_id || planProject.get(record.plan_id) || '';
      const key = projectId || (plan ? normalizeTaskKey(taskText(plan, null)) : '');
      if (!key) continue;
      addStart(projectId ? getProject(key) : getTask(key), record.date);
    }
    const doneByPlan = new Map();
    for (const record of done) {
      if (!record || !record.plan_id || !hasWork(record.content) || localDate(record.date) > reference) continue;
      if (!doneByPlan.has(record.plan_id)) doneByPlan.set(record.plan_id, []);
      doneByPlan.get(record.plan_id).push(record);
    }
    for (const plan of plans) {
      if (!plan || !plan.date || plan.date > reference) continue;
      const records = doneByPlan.get(plan.id) || [];
      if (!planExecuted(plan, records)) continue;
      const projectId = plan.project_id || '', key = projectId || normalizeTaskKey(taskText(plan, null));
      if (!key) continue;
      const entry = projectId ? getProject(key) : getTask(key);
      if (planCompleted(plan) || hasWork(plan.completion_note)) addLast(entry, plan.date);
      for (const record of records) addLast(entry, record.date);
    }
    for (const record of done) {
      if (!record || !record.project_id || !hasWork(record.content) || localDate(record.date) > reference) continue;
      addLast(getProject(record.project_id), record.date);
    }
    const ages = map => new Map([...map].map(([key, entry]) => [key, stagnationDays(entry.start, entry.last, reference)]));
    return { projects: ages(projectState), tasks: ages(taskState), completedProjects, stagnationExemptProjects };
  }

  function projectStatus(projectId, date, events, projectFallback) {
    if (!projectId) return { status: null, source: 'unlinked', event: null };
    const eligible = (events || []).filter(event => event && event.project_id === projectId &&
      typeof event.effective_date === 'string' && event.effective_date <= date && STATUS.has(event.status));
    eligible.sort((a, b) => b.effective_date.localeCompare(a.effective_date) ||
      (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0) || String(a.id || '').localeCompare(String(b.id || '')));
    if (eligible.length) return { status: eligible[0].status, source: 'event', event: eligible[0] };
    if (projectFallback && STATUS.has(projectFallback.status)) {
      return { status: projectFallback.status, source: 'fallback', event: null };
    }
    return { status: 'todo', source: 'default', event: null };
  }

  function projectPlanSnapshotStatus(status) {
    return ['todo', 'doing', 'done'].includes(status) ? status : 'todo';
  }

  function dayActivity(projectId, date, plans, doneToday, today) {
    if (!projectId) return { tone: 'gray', hasPlan: false, hasWork: false, hasDoneRecord: false, doneRecordCount: 0 };
    const dayPlans = (plans || []).filter(plan => plan && plan.date === date && plan.project_id === projectId);
    const planIds = new Set(dayPlans.map(plan => plan.id).filter(Boolean));
    const records = (doneToday || []).filter(record => record && record.date === date && hasWork(record.content) &&
      (record.project_id === projectId || (record.plan_id && planIds.has(record.plan_id))));
    const planRecords = records.filter(record => record.plan_id && planIds.has(record.plan_id));
    const executedPlanCount = dayPlans.filter(plan => planExecuted(plan, planRecords)).length;
    const planWork = executedPlanCount > 0;
    const hasDoneRecord = records.length > 0;
    let tone = 'gray';
    if (dayPlans.length) {
      if (planWork || hasDoneRecord) tone = 'green';
      else tone = date > today ? 'blue' : 'red';
    }
    return { tone, hasPlan: dayPlans.length > 0, hasWork: planWork, executedPlanCount, hasDoneRecord, doneRecordCount: records.length };
  }

  global.CadenceDomain = { taskText, hasWork, planCompleted, planCompletionAfterProjectChange, planDisplayStatus, planExecuted, stagnationDays, stagnationAttrs, normalizeTaskKey, createStagnationIndex, projectStatus, projectPlanSnapshotStatus, dayActivity, projectActivityDates, projectProgressDates, sortProjectsByRecentActivity, sortProjectHistory, sortPlansByOrder, sortTemplatesByOrder, sortDoneByDateOrder, mergeProjectHistoryRows };
})(typeof window !== 'undefined' ? window : globalThis);
