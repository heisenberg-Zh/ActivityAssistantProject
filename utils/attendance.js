// 活动时间由后端以北京时间的本地日期时间返回，不受手机所在时区影响。
function stamp(value) {
  if (!value) return NaN;
  const iso = String(value).replace(' ', 'T');
  return Date.parse(/[zZ]$|[+-]\d\d:\d\d$/.test(iso) ? iso : iso + '+08:00');
}
function local(ms) {
  return Number.isFinite(ms) ? new Date(ms + 28800000).toISOString().slice(0, 19) : '';
}
function time(value) {
  return local(stamp(value)).slice(11);
}
function ring(data, personal = false) {
  const total = Number(personal ? data.eligibleActivities : data.approvedCount) || 0;
  const count = Number(personal ? data.totalCheckins : data.checkedCount) || 0;
  const manual = Number(data.manualCount) || 0;
  const late = Math.max(0, (data.lateCount || 0) - (data.manualLateCount || 0));
  const pending = Number(data.pendingCount) || 0;
  const parts = personal ? [['已到场', count, '#195ed2'], ['未到场', total-count, '#dce5ef']] : [
    ['准时签到', count-manual-late, '#195ed2'], ['迟到签到', late, '#749cec'],
    ['人工确认', manual, '#20a58b'], ['待核实', pending, '#f1b54e'], ['未签到', total-count-pending, '#dce5ef']
  ];
  let offset = 0;
  const stops = [];
  const rows = parts.map(([label, number, color]) => {
    const start = offset;
    offset += total ? number * 100 / total : 0;
    if (number > 0) stops.push(color+' '+start+'% '+offset+'%');
    return { label, number, color };
  });
  return { rows, total, count, rate: total ? Math.round(count*1000/total)/10+'%' : '—',
    fill: total ? 'conic-gradient('+stops.join(',')+')' : '#dce5ef' };
}

module.exports = { stamp, local, time, ring };
