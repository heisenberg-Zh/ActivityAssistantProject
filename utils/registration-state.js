// 新服务直接在活动上返回本人摘要。旧服务只为缺少摘要的场次按需翻页。
const hasRegistrationSummary = activity =>
  Object.prototype.hasOwnProperty.call(activity, 'myRegistration');

async function legacyRegistrations(api, activities) {
  const missing = new Set(activities.filter(a => !hasRegistrationSummary(a)).map(a => String(a.id)));
  const found = new Map();
  for (let page = 0; missing.size; page++) {
    const result = await api.getMyRegistrations({ page, size: 100 });
    if (!result || result.code !== 0 || !result.data) throw new Error('暂时无法核对报名状态');
    const rows = result.data.content || result.data;
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) {
      const id = String(row.activityId);
      if (missing.delete(id)) found.set(id, row);
    }
    if (result.data.last || !(page + 1 < Number(result.data.totalPages))) break;
  }
  return found;
}

module.exports = { hasRegistrationSummary, legacyRegistrations };
