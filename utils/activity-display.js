// 首页、详情和报名页共用同一份活动展示规则。不修改服务端返回的原始分组。
const { calculateActivityStatus } = require('./formatter.js');
const { stamp } = require('./attendance.js');

function time(value) {
  if (!value) return NaN;
  return new Date(String(value).trim().replace(' ', 'T')).getTime();
}

function activityClock(activity) {
  const now = Date.now();
  const server = stamp(activity.serverTime);
  const siteNow = Number.isFinite(server) && activity.receivedAt ? server + (now - activity.receivedAt) : now;
  const siteStart = stamp(activity.checkinStart || activity.startTime);
  const siteEnd = stamp(activity.checkinEnd || activity.endTime);
  const deadline = activity.registerDeadline ? stamp(activity.registerDeadline) : siteStart;
  return { siteNow, siteStart, siteEnd, deadline };
}

function activityTiming(activity) {
  const { siteNow, siteStart, siteEnd, deadline } = activityClock(activity);
  // 点击时也会重新检查时间，页面里的状态此时已是中文。
  const fixed = ['已取消', '草稿', '待发布', '已结束'];
  let status = fixed.includes(activity.status) ? activity.status : calculateActivityStatus(activity);
  const hidden = [true, 'true', 1].includes(activity.isHidden);
  const closed = ['已取消', '草稿', '待发布'].includes(status) || hidden;
  const ended = !closed && (siteNow >= siteEnd || ['finished', 'ended', '已结束'].includes(activity.status));
  if (!closed && !ended && Number.isFinite(siteStart) && Number.isFinite(siteEnd)) {
    status = siteNow >= siteStart ? '进行中' : siteNow >= deadline ? '即将开始' : '报名中';
  }
  const full = Number(activity.total) > 0 && Number(activity.joined || 0) >= Number(activity.total);
  const prior = activity.myRegistration?.status;
  const withinDeadline = !closed && !ended && siteNow < deadline;
  const action = prior === 'rejected' ? '重新申请' : prior === 'cancelled' ? '重新报名' : '立即报名';
  return {
    status: ended ? '已结束' : (full && status === '报名中' ? '已满员' : status),
    withinDeadline,
    canCheckin: !closed && !ended && !activity.isDeleted &&
      activity.needCheckin !== false && siteNow >= siteStart - 1800000 && siteNow < siteEnd,
    canRegister: withinDeadline && !full && Number(activity.total) > 0 && prior !== 'removed',
    registerButtonText: closed ? '不可报名' : ended ? '已结束' : !withinDeadline ? '报名已截止'
      : prior === 'removed' ? '报名已移除' : full ? '活动已满员' : Number(activity.total) > 0 ? action : '名额待确认',
    progress: Number(activity.total) > 0
      ? Math.max(0, Math.min(100, Math.round(Number(activity.joined || 0) * 100 / activity.total))) : 0
  };
}

function activityTimeLabel(activity, { showOtherYears = false } = {}) {
  const start = new Date(time(activity.startTime));
  const end = new Date(time(activity.endTime));
  if (Number.isNaN(start.getTime())) return activity.timeRange || activity.date || '时间待定';
  const day = date => {
    const year = date.getFullYear();
    const includeYear = showOtherYears && (year !== new Date().getFullYear() ||
      start.getFullYear() !== end.getFullYear() && !Number.isNaN(end.getTime()));
    return (includeYear ? year + '年' : '') + (date.getMonth() + 1) + '月' + date.getDate() + '日';
  };
  const clock = date => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const label = `${day(start)} 周${'日一二三四五六'[start.getDay()]} · ${clock(start)}`;
  if (Number.isNaN(end.getTime())) return label;
  const sameDay = start.toDateString() === end.toDateString();
  return `${label}–${sameDay ? '' : day(end) + ' '}${clock(end)}`;
}

const clean = value => value == null ? '' : String(value).trim();

function feeLabel(source, fallback) {
  if (fallback && !clean(source.feeType) && !clean(source.fee)) source = fallback;
  const amount = Number(source.fee);
  if (source.feeType === '免费') return '免费';
  if (!Number.isFinite(amount) || amount <= 0) return source.feeType === 'AA' ? 'AA 制' : '免费';
  return (source.feeType === 'AA' ? 'AA 约 ' : '') + '¥' + amount.toFixed(2);
}

function groupOptions(detail) {
  if (!detail.hasGroups || !Array.isArray(detail.groups)) return [];
  return detail.groups.map(group => {
    const remaining = Math.max(0, Number(group.total || 0) - Number(group.joined || 0));
    return {
      id: clean(group.id), name: group.name, joined: group.joined || 0,
      total: group.total || 0, remaining, fee: feeLabel(group, detail),
      full: !clean(group.id) || !(remaining > 0)
    };
  });
}

function extraNotes(fields) {
  if (!Array.isArray(fields)) return [];
  return fields.filter(item => item && clean(item.label) && clean(item.value))
    .map((item, index) => ({ key: clean(item.id) || String(index), label: clean(item.label), value: clean(item.value) }));
}

function signupNotes(detail, group) {
  const source = group || detail;
  const extras = extraNotes(source.descriptionFields);
  const description = clean(source.description) || clean(detail.description);
  const price = feeLabel(source, detail);
  return {
    price,
    settlement: !group || price === '免费' ? '' : price.startsWith('AA') ? '费用按 AA 制线下结算' : '活动费用由组织者线下收取',
    feeInfo: price === '免费' ? '免费参加' : price + ' / 人 · 线下结算',
    needReview: !!detail.needReview,
    requirements: clean(source.requirements) || clean(detail.requirements),
    description,
    // 旧活动有时把同一段注意事项同时回填为活动描述。
    introduction: clean(detail.desc) === description ? '' : clean(detail.desc),
    extras: extras.length ? extras : extraNotes(detail.descriptionFields)
  };
}

module.exports = { activityClock, activityTiming, activityTimeLabel, groupOptions, signupNotes };
