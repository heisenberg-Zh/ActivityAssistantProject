const { checkinAPI, statisticsAPI } = require('../../../utils/api.js');
const { fixImageUrl, getAvatarColor, getNameInitial } = require('../../../utils/formatter.js');
const { formatDistance } = require('../../../utils/location.js');
const { time, local, stamp, ring } = require('../../../utils/attendance.js');

function unwrap(response) {
  if (response?.code !== 0 || !response.data) throw new Error(response?.message || '签到信息加载失败');
  return response.data;
}
function participant(item) {
  const v = item.verification || {};
  const valid = item.isValid === true && !!item.checkinTime;
  const pending = !valid && v.status === 'pending';
  const name = item.registrationName || item.userNickname || '未填写姓名';
  return {
    name, id: item.registrationId, avatar: fixImageUrl(item.userAvatar || ''),
    initial: getNameInitial(name), avatarColor: getAvatarColor(name),
    fields: (item.visibleFields || []).filter(f => f?.label && f.value),
    pending, valid, v, requestTime: time(v.requestedAt),
    label: pending ? (v.issue === 'out_of_range' ? '超出范围' : '无法定位') :
      valid ? (v.status === 'approved' ? '人工确认 · ' : '') + (item.isLate ? '迟到' : '准时') : '未签到',
    detail: pending ? time(v.requestedAt) + ' 提交申请' :
      valid ? time(item.checkinTime) + ' 到场' + (item.distance != null ? ' · 距签到点约' + formatDistance(item.distance) : '') :
      v.status === 'denied' ? '未通过 · ' + v.reason : item.isValid === false ? '历史定位超出范围，未计入到场' : '暂无有效签到'
  };
}
function history(v) {
  const label = { approved: '人工确认', denied: '未通过', closed: '已关闭', cancelled: '报名已取消' }[v.status];
  return { id: v.id, label, name: v.name, accepted: v.status === 'approved',
    date: local(stamp(v.reviewedAt)).slice(5).replace('T', ' '),
    detail: v.status === 'approved' ? time(v.arrivalTime) + ' 到场' :
      v.status === 'closed' ? '定位签到成功，原申请自动关闭' : v.reason || '申请已关闭' };
}
Page({
  data: {
    filter: 'pending', rangeLabel: '本月', participants: [], page: 0, hasMore: false, loading: true, personal: false,
    tabs: [{ key:'pending', label:'待核实' }, { key:'history', label:'处理记录' },
      { key:'roster', label:'名单' }, { key:'stats', label:'到场统计' }],
    seconds: Array.from({length:60}, (_,i) => String(i).padStart(2,'0'))
  },
  onLoad(options) {
    const id = String(options.id || '').trim();
    if (!wx.getStorageSync('token') || !id) {
      this.setData({ loading:false, error: id ? '请登录后查看签到管理' : '活动信息无效' });
      if (id) wx.navigateTo({url:'/pages/auth/login'});
    }
    this.setData({ id });
  },
  onShow() {
    const account = getApp().globalData.currentUserId;
    if (this.account !== account || !wx.getStorageSync('token')) {
      this.account = account;
      this.setData({ activity:null, participants:[], review:null, chart:null });
    }
    if (this.data.id && wx.getStorageSync('token')) this.loadOverview();
    else this.setData({ loading:false, error:'请登录后查看签到管理' });
  },
  onUnload() { this.generation = -1; },
  onPullDownRefresh() { this.loadOverview(); },
  onReachBottom() {
    if (this.data.hasMore && !this.data.loading && !this.data.review) this.loadOverview(false);
  },
  async loadOverview(reset = true) {
    const generation = this.generation = (this.generation || 0) + 1;
    const { id, filter, personal } = this.data;
    const page = reset ? 0 : this.data.page + 1;
    const params = { status: ['stats','history'].includes(filter) ? 'pending' : filter,
      page: filter === 'history' ? 0 : page, size: ['stats','history'].includes(filter) ? 1 : 20 };
    this.setData({ loading:true, error:'', ...(reset ? { participants:[], hasMore:false } : {}) });
    try {
      const [overview, extra] = await Promise.all([checkinAPI.getManagementOverview(id, params),
        filter === 'history' ? checkinAPI.history(id, { page, size:20 }) :
        filter === 'stats' && personal ? statisticsAPI.getMyStatistics('month') : null]);
      if (generation !== this.generation) return;
      const a = unwrap(overview);
      const other = extra ? unwrap(extra) : null;
      const result = filter === 'history' ? other : a.participants || {};
      const rows = filter === 'stats' ? [] : (result.content || []).map(filter === 'history' ? history : participant);
      const {participants, ...activity} = a;
      this.setData({
        activity, participants: reset ? rows : this.data.participants.concat(rows),
        chart: ring(personal && other && filter === 'stats' ? other : a, filter === 'stats' && personal),
        page, hasMore: filter !== 'stats' && (result.hasNext ?? (page + 1 < result.totalPages)),
        filters: [{key:'all',label:'全部', count:a.approvedCount},{key:'unchecked',label:'未签到', count:a.uncheckedCount},
          {key:'late',label:'迟到', count:a.lateCount},{key:'out_of_range',label:'位置异常',count:a.outOfRangeCount}]
      });
    } catch (err) {
      if (generation === this.generation) this.setData({ error:err.message || '加载失败', participants:[], activity:null, review:null });
    } finally {
      if (generation === this.generation) this.setData({ loading:false });
      wx.stopPullDownRefresh();
    }
  },
  switchFilter(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ filter:key === 'roster' ? 'all' : key, roster:['roster','all','late','unchecked','out_of_range'].includes(key),
      participants:[], hasMore:false, personal:false, chart:null });
    this.loadOverview();
  },
  switchStats(e) {
    this.setData({ personal: e.currentTarget.dataset.key === 'personal', chart:null });
    this.loadOverview();
  },
  onAvatarError(e) { this.setData({ [`participants[${e.currentTarget.dataset.index}].avatar`]:'' }); },
  openReview(e) {
    const { index, action } = e.currentTarget.dataset;
    const p = this.data.participants[index];
    if (!p?.pending || this.data.busy) return;
    const requested = local(stamp(p.v.requestedAt));
    this.setData({ review:p, approve:action === 'approve', reason:'', day:requested.slice(0,10),
      clock:requested.slice(11,16), second:requested.slice(17), firstDay:local(stamp(this.data.activity.startTime)-1800000).slice(0,10),
      lastDay:local(stamp(this.data.activity.endTime)-1000).slice(0,10) });
  },
  edit(e) {
    const key = e.currentTarget.dataset.key;
    this.setData({ [key]: key === 'second' ? this.data.seconds[e.detail.value] : e.detail.value });
  },
  closeReview() { if (!this.data.busy) this.setData({ review:null }); },
  async decide() {
    const { id, review, busy, day, clock, second, approve, reason, activity } = this.data;
    if (!review || busy) return;
    const arrivalTime = day+'T'+clock+':'+second;
    const ms = stamp(arrivalTime);
    if (approve && (!Number.isFinite(ms) || ms < stamp(activity.startTime)-1800000 || ms >= stamp(activity.endTime))) {
      return wx.showToast({ title:'请选择签到窗口内的时间', icon:'none' });
    }
    if (!approve && !reason.trim()) return wx.showToast({title:'请填写未通过的原因', icon:'none'});
    this.setData({ busy:true });
    try {
      unwrap(await checkinAPI.decide(id, review.v.id, approve ? { approve, arrivalTime } : { approve, reason:reason.trim() }));
      this.setData({ review:null });
      wx.showToast({ title:'已处理' });
    } catch (err) {
      wx.showToast({ title:err.message || '操作失败，请刷新确认', icon:'none' });
      if (!/时间|时刻|原因/.test(err.message || '')) this.setData({ review:null });
    } finally {
      this.setData({ busy:false });
      if (!this.data.review) await this.loadOverview();
    }
  }
});
