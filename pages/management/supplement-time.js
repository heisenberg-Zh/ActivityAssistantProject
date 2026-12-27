const { stamp, local, ring } = require('../../utils/attendance.js');

// 所有输入和回显统一使用活动所在的北京时间。最终时间以锁定活动后的服务端校验为准。
function supplementWindow(activity, deviceNow = Date.now()) {
  const server = stamp(activity.serverTime);
  const now = Number.isFinite(server) && activity.receivedAt ? server + deviceNow - activity.receivedAt : deviceNow;
  const start = stamp(activity.checkinStart || activity.startTime);
  const end = stamp(activity.checkinEnd || activity.endTime);
  const open = start - 1800000;
  const first = local(open);
  const last = local(end);
  const current = local(now);
  const multiDay = first.slice(0,10) !== last.slice(0,10);
  const format = value => value.slice(multiDay ? 5 : 11,16).replace('T',' ');
  let reason = '';
  if (activity.needCheckin === false) reason = '本场无需签到，仅补报名。';
  else if (!activity.needCheckin || activity.isDeleted || activity.isHidden || !first || !last ||
           ['pending','draft','cancelled','草稿','待发布','已取消'].includes(activity.status)) {
    reason = '本场无法确认到场。';
  } else if (now >= end || ['finished','ended','已结束'].includes(activity.status)) {
    reason = '签到已结束，当前仅能补报名。';
  } else if (now < open) reason = format(first) + ' 开放签到，当前仅能补报名。';
  return {
    available:!reason, reason, open, start, end, now,
    hint:reason || '签到窗口为 ' + format(first) + ' 至 ' + format(last) + ' 前。到场时间不能晚于当前时间。',
    firstDay:first.slice(0,10), today:current.slice(0,10), clock:current.slice(11,16),
    current, multiDay
  };
}

function validateArrival(window, value) {
  if (!window.available) return window.reason;
  const ms = stamp(value);
  if (!Number.isFinite(ms) || ms < window.open || ms >= window.end || ms > window.now) {
    return '请核对实际到场时间，应在签到窗口内且不晚于当前时间。';
  }
  return '';
}

function attendanceSummary(total, count, confirmed = false) {
  // 结果页单独标出本次确认的这一人。
  const { rate, fill } = ring({ approvedCount:total, checkedCount:count, manualCount:confirmed ? 1 : 0 });
  return { total, count, absent:total-count, rate, fill };
}

module.exports = { supplementWindow, validateArrival, attendanceSummary };
