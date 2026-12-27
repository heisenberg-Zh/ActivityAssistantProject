const { stamp } = require('../../utils/attendance.js');

async function periodRows(fetchPage, summary, dateKey) {
  const start = stamp(summary.periodStart);
  const end = stamp(summary.periodEnd);
  const rows = [];
  for (let page = 0; ; page++) {
    const { code, data, message } = await fetchPage({ page, size:100 });
    if (code !== 0 || !data) throw new Error(message || '明细加载失败');
    const content = data.content || data;
    if (!Array.isArray(content)) throw new Error('明细格式错误');
    content.forEach(row => {
      const ms = stamp(row[dateKey]);
      if ((!Number.isFinite(start) || ms >= start) && (!Number.isFinite(end) || ms < end)) {
        rows.push(row);
      }
    });
    if (!content.length || !(data.hasNext ?? (page + 1 < data.totalPages))) return rows;
  }
}
module.exports = { periodRows };
