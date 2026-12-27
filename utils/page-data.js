// 兼容 Spring Page、旧版数组和 list。仅在同一登录和同一轮刷新内继续翻页。
async function readPages(fetchPage, active = () => true) {
  const rows = [];
  const seen = new Set();
  for (let page = 0; ; page++) {
    if (!active()) throw { type: 'SESSION_CHANGED' };
    const result = await fetchPage({ page, size: 100 });
    if (!active()) throw { type: 'SESSION_CHANGED' };
    const body = result?.data;
    const entries = body?.content || body?.list || body;
    if (result?.code !== 0 || !Array.isArray(entries)) throw new Error(result?.message || '加载失败');
    for (const row of entries) {
      if (row && (!row.id || !seen.has(row.id))) {
        rows.push(row);
        if (row.id) seen.add(row.id);
      }
    }
    if (body.last === true || !entries.length || Array.isArray(body)) break;
    if (body.totalPages != null ? page + 1 >= body.totalPages :
      body.totalElements != null ? (page + 1) * (body.size || 100) >= body.totalElements : body.last !== false) break;
    if (body.number != null && body.number !== page) throw new Error('分页数据已变化，请刷新');
  }
  return rows;
}

async function joinedActivities(registrations, known, api, active) {
  const items = [];
  let cursor = 0;
  async function worker() {
    while (active() && cursor < registrations.length) {
      const index = cursor++;
      const reg = registrations[index];
      let activity = known.get(reg.activityId) || reg.activitySummary;
      let failed = false;
      if (!activity && !reg.activityDeleted && !Object.prototype.hasOwnProperty.call(reg, 'activitySummary')) {
        try {
          const detail = await api.getDetail(reg.activityId);
          if (detail.code === 0) activity = detail.data;
        } catch (_) { /* 旧服务可能无法提供已失效活动的详情 */ }
        failed = !activity;
      }
      items[index] = { reg, activity, failed };
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return items;
}

module.exports = { readPages, joinedActivities };
