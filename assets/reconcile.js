/*
 * Cadence · reconcile.js
 * LWW 合并纯函数：不同 id 并集，同 id 取 updated_at 最大者。
 * UMD：浏览器挂 window.CadenceReconcile；Node 下 module.exports（便于单测）。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CadenceReconcile = factory();
})(typeof self !== "undefined" ? self : this, function () {
  function reconcile(local, remote) {
    const map = new Map();
    const push = (arr) => {
      for (const r of arr || []) {
        if (!r || !r.id) continue;
        const ex = map.get(r.id);
        if (!ex || (r.updated_at || 0) > (ex.updated_at || 0)) map.set(r.id, r);
      }
    };
    push(local);
    push(remote);
    return Array.from(map.values());
  }
  return { reconcile };
});
