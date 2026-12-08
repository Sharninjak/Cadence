/*
 * Cadence · calendar.js
 * 日历组件：移植自 mizuki src/scripts/calendar/core.js（原生 JS，改用 Cadence CSS 变量）。
 * 单日点选 + 有数据标记 + 回到今天。onDateSelected(dateKey) 回调驱动计划展示（E3）。
 */
(function (global) {
  "use strict";
  const MONTHS = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
  const pad = (n) => String(n).padStart(2, "0");
  const key = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;

  function create(opts) {
    const { grid, title, prevBtn, nextBtn, prevYearBtn, nextYearBtn, backTodayBtn, onDateSelected, todayText } = opts;
    let hasDataForDate=opts.hasDataForDate;
    const today = todayText || (() => { const d = new Date(); return key(d.getFullYear(), d.getMonth(), d.getDate()); })();
    const [ty, tm] = today.split("-").map(Number);
    let curY = ty, curM = tm - 1, selected = null;

    function render() {
      title.textContent = `${curY}年 ${MONTHS[curM]}`;
      const first = (new Date(curY, curM, 1).getDay() + 6) % 7;
      const days = new Date(curY, curM + 1, 0).getDate();
      let html = "";
      for (let i = 0; i < first; i++) html += `<div class="cal-cell cal-empty"></div>`;
      for (let d = 1; d <= days; d++) {
        const k = key(curY, curM, d);
        const has = hasDataForDate && hasDataForDate(k);
        const isT = k === today, isS = k === selected;
        let cls = "cal-cell";
        if (isS) cls += " cal-sel"; else if (isT) cls += " cal-today"; else if (has) cls += " cal-has";
        html += `<button type="button" class="${cls}" data-date="${k}" aria-label="${k}" aria-pressed="${isS}">${d}${has ? '<span class="cal-dot"></span>' : ""}</button>`;
      }
      const focused=grid.contains(document.activeElement)?document.activeElement.dataset.date:null;
      grid.innerHTML = global.CadenceUI.sanitizeHtml(html);
      if(focused){const cell=[...grid.querySelectorAll("[data-date]")].find(e=>e.dataset.date===focused);if(cell)cell.focus();}
    }

    grid.addEventListener("click", (e) => {
      const cell = e.target.closest(".cal-cell[data-date]");
      if (!cell) return;
      selected = cell.getAttribute("data-date");
      render();
      onDateSelected && onDateSelected(selected);
    });
    prevBtn.addEventListener("click", () => { curM--; if (curM < 0) { curM = 11; curY--; } render(); });
    nextBtn.addEventListener("click", () => { curM++; if (curM > 11) { curM = 0; curY++; } render(); });
    prevYearBtn && prevYearBtn.addEventListener("click", () => { curY--; render(); });
    nextYearBtn && nextYearBtn.addEventListener("click", () => { curY++; render(); });
    backTodayBtn.addEventListener("click", () => { curY = ty; curM = tm - 1; selected = today; render(); onDateSelected && onDateSelected(selected); });

    render();
    return { render, setHasData:fn=>{hasDataForDate=fn;render();}, getSelected: () => selected, setSelected: (k) => { selected = k; const [y,m]=k.split("-").map(Number);curY=y;curM=m-1;render(); } };
  }

  global.CadenceCalendar = { create, MONTHS };
})(window);
