// 活动详情的展示状态。活动时间、签到窗口与报名资格使用公共规则。
const { activityTiming, activityClock } = require('./activity-display.js');
const { local, time } = require('./attendance.js');

function deadlineLabel(clock, status) {
  if (status === '已结束' || status === '已取消') return '';
  const { siteNow, siteStart, deadline } = clock;
  if (siteNow >= deadline) return '报名已截止';
  if (!Number.isFinite(deadline)) return '活动开始前截止报名';
  const day = local(deadline).slice(0, 10);
  const start = local(siteStart).slice(0, 10);
  const label = day === start ? '当天' :
    (day.slice(0,4) === start.slice(0,4) ? '' : day.slice(0,4) + '年') +
    Number(day.slice(5,7)) + '月' + Number(day.slice(8)) + '日';
  return label + ' ' + local(deadline).slice(11,16) + ' 截止报名';
}

function nextBoundary(detail) {
  const { siteNow, siteStart, siteEnd, deadline } = activityClock(detail);
  const points = [deadline, siteStart, siteEnd];
  if (detail.needCheckin !== false) points.push(siteStart - 30 * 60000);
  const next = points.reduce((closest, at) => at > siteNow ? Math.min(closest, at) : closest, Infinity);
  return Number.isFinite(next) ? Math.min(next - siteNow + 100, 2147483647) : 0;
}

function hasLocation(detail) {
  const valid = (value, max) => value != null && String(value).trim() !== '' &&
    Number.isFinite(Number(value)) && Math.abs(Number(value)) <= max;
  return valid(detail.latitude, 90) && valid(detail.longitude, 180) &&
    (Number(detail.latitude) !== 0 || Number(detail.longitude) !== 0);
}

function personalStatus(detail, registration, timing, groups) {
  const approved = registration?.status === 'approved';
  const needCheckin = approved && detail.needCheckin !== false;
  const verification = needCheckin ? registration.verificationStatus : '';
  const checked = !!(needCheckin && (registration.checkinTime ||
    ['checked', 'late'].includes(registration.checkinStatus) || verification === 'approved'));
  const group = groups.find(item => item.mine);
  const suffix = group ? ' · ' + group.name : '';
  let label = '', action = '', tone = 'good';
  if (timing.status !== '已取消') {
    if (checked) {
      const clock = time(registration.checkinTime).slice(0, 5);
      label = (verification === 'approved' ? '已签到（人工确认）' : '已签到') + (clock ? ' · ' + clock : '');
      if (timing.canCheckin) action = '已签到';
    } else if (verification === 'pending') {
      label = '等待管理员核实';
      action = '查看核实进度';
      tone = 'warm';
    } else if (verification === 'denied' || verification === 'closed') {
      label = verification === 'denied' ? '核实未通过' : '核实已结束';
      action = '查看核实结果';
      tone = 'warm';
    } else if (approved) {
      label = (timing.canCheckin ? '签到已开放' : '已报名') + suffix;
      if (timing.canCheckin) action = '去签到';
    } else if (registration?.status === 'pending' && timing.status !== '已结束') {
      label = '已提交，等待审核' + suffix;
      tone = 'warm';
    } else if (detail.myRegistration?.status === 'rejected') {
      label = '报名未通过' + (timing.canRegister ? '，可重新申请' : '');
      tone = 'warm';
    }
  }
  return {
    personalLabel: label, personalTone: tone, checkinAction: action,
    verificationStatus: verification || '', isCheckedIn: checked
  };
}

function detailState(detail, registration, groups) {
  const timing = activityTiming(detail);
  const ended = timing.status === '已结束' || timing.status === '已取消';
  return {
    ...personalStatus(detail, registration, timing, groups),
    finalStatus: ended, deadlineText: deadlineLabel(activityClock(detail), timing.status),
    canRegister: timing.canRegister, registerButtonText: timing.registerButtonText,
    canCheckin: timing.canCheckin, canCancelRegistration: !!registration && timing.withinDeadline,
    canEditOwnRegistration: !!registration?.id && !ended,
    canSupplementByCode: !registration && timing.status === '进行中' && !detail.isHidden,
    progress: timing.progress, status: timing.status
  };
}

module.exports = { detailState, nextBoundary, hasLocation };
