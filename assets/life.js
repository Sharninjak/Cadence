/* Shared business rules for expenses and learning items. */
(function (global) {
  'use strict';

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  function validDate(value) {
    if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  }
  function learningVisibleOnDate(item, date) {
    if (!item || item.deleted === true || !validDate(date)) return false;
    const added = item.added_date || '';
    const completed = item.completed_date || '';
    if (!validDate(added) || date < added) return false;
    return !completed || (validDate(completed) && date <= completed);
  }
  function visibleLearningItems(items, fromDate, throughDate) {
    if (!validDate(fromDate) || !validDate(throughDate) || fromDate > throughDate) return [];
    return (items || []).filter(item => {
      if (!item || item.deleted === true || !validDate(item.added_date)) return false;
      const completed = item.completed_date || '';
      if (completed && !validDate(completed)) return false;
      const lastVisible = completed || '9999-12-31';
      return item.added_date <= throughDate && lastVisible >= fromDate;
    });
  }
  function currencyDigits(currency) {
    if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) throw new Error('货币代码应为三位字母');
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency: currency.toUpperCase() }).resolvedOptions().maximumFractionDigits;
    } catch (_) { throw new Error('不支持的货币代码'); }
  }
  function parseAmountMinor(input, currency) {
    const text = String(input == null ? '' : input).trim();
    if (!text) return null;
    const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(text);
    if (!match) throw new Error('金额格式无效');
    if (match[1] === '-') throw new Error('金额不能为负数；退款请关联原笔');
    const digits = currencyDigits(currency);
    const whole = match[2] || '0';
    let fraction = match[3] !== undefined ? match[3] : (match[4] || '');
    if (fraction.length > digits && /[^0]/.test(fraction.slice(digits))) throw new Error('小数位数超过该货币精度');
    fraction = fraction.slice(0, digits).padEnd(digits, '0');
    const scale = 10n ** BigInt(digits);
    let minor = BigInt(whole) * scale + BigInt(fraction || '0');
    if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error('金额超出安全范围');
    return Number(minor);
  }
  function sumAmountMinor(items, currency) {
    const totals = new Map();
    for (const item of items || []) {
      if (!item || item.amount_minor == null || item.amount_minor === '') continue;
      if (!Number.isSafeInteger(item.amount_minor) || item.amount_minor < 0) throw new Error('金额必须为非负安全整数');
      const code = String(item.currency || '').toUpperCase();
      if (currency && code !== String(currency).toUpperCase()) continue;
      if (!code) throw new Error('金额记录缺少货币代码');
      const amount = BigInt(item.amount_minor) * (item.refund_of ? -1n : 1n);
      const total = (totals.get(code) || 0n) + amount;
      if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error('合计超出安全范围');
      totals.set(code, total);
    }
    if (currency) return Number(totals.get(String(currency).toUpperCase()) || 0n);
    return Object.fromEntries([...totals].map(([code, value]) => [code, Number(value)]));
  }

  global.CadenceLife = { learningVisibleOnDate, visibleLearningItems, parseAmountMinor, sumAmountMinor };
})(window);
