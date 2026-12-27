const { activityTiming, activityTimeLabel } = require('./activity-display.js');
const { stamp, local } = require('./attendance.js');
const { getActivityImage } = require('./default-images.js');

function card(activity, reg = activity.myRegistration) {
  const timing = activityTiming({ ...activity, myRegistration: reg });
  const state = reg?.status;
  const checked = state === 'approved' && activity.needCheckin !== false &&
    (!!reg.checkinTime || ['checked', 'late'].includes(reg.checkinStatus));
  const verifying = state === 'approved' && !checked && reg.verificationStatus === 'pending';
  const labels = { approved: checked ? '已签到' : verifying ? '待核实' : '已报名',
    pending: '待审核', cancelled: '已取消报名', rejected: '未通过', removed: '已移除' };
  const data = {
    id: activity.id, displayId: activity.displayId || activity.id, title: activity.title || '活动',
    image: getActivityImage(activity.image, activity.type), type: activity.type || '其他',
    startTime: activity.startTime, endTime: activity.endTime, registerDeadline: activity.registerDeadline,
    serverTime: activity.serverTime, receivedAt: activity.receivedAt, needCheckin: activity.needCheckin,
    isHidden: activity.isHidden, isDeleted: activity.isDeleted, isPublic:activity.isPublic,
    checkinStart: activity.checkinStart, checkinEnd: activity.checkinEnd,
    status: timing.status, timeRange: activityTimeLabel(activity), place: activity.place || '',
    joined: activity.joined || 0, total: activity.total || 0,
    registrationStatusText: labels[state] || '', registrationStatus: state || '',
    tone: state === 'pending' || verifying ? 'warm' : state === 'approved' ? 'good' : '',
    buttonText: '', buttonAction: '', hint: '', canCancel: false
  };
  if (activity.isHidden || activity.isDeleted || timing.status === '已取消') return data;
  if (state === 'pending' || state === 'approved') {
    data.canCancel = timing.withinDeadline && !checked && !verifying;
    if (state === 'pending') {
      data.buttonText = '报名信息';
      data.buttonAction = 'viewRegistration';
      data.hint = '待审核期间不占名额。';
    } else if (verifying) {
      data.hint = '已提交到场核实，等待管理人员处理。';
    } else if (!checked && timing.canCheckin) {
      const open = local(stamp(activity.checkinStart || activity.startTime) - 1800000);
      const end = local(stamp(activity.checkinEnd || activity.endTime));
      data.hint = open.slice(11,16) + ' 已开放签到，' + end.slice(open.slice(0,10) === end.slice(0,10) ? 11 : 5,16).replace('T',' ') + ' 结束。';
      data.buttonText = '去签到';
      data.buttonAction = 'checkin';
    }
  } else if (timing.canRegister) {
    data.buttonText = timing.registerButtonText;
    data.buttonAction = 'register';
  }
  return data;
}

function compareSchedule(a,b) {
  const past = row => ['已结束', '已取消', '草稿', '未知'].includes(row.status);
  if (past(a) !== past(b)) return past(a) ? 1 : -1;
  return ((stamp(a.startTime) || 0) - (stamp(b.startTime) || 0)) * (past(a) ? -1 : 1);
}
module.exports = { card, compareSchedule };
