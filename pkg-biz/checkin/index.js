const { activityAPI, checkinAPI } = require('../../utils/api.js');
const { validateCheckinLocation, formatDistance } = require('../../utils/location.js');
const { stamp, local, time } = require('../../utils/attendance.js');

function validPoint({ latitude, longitude }) {
  return latitude != null && longitude != null && latitude !== '' && longitude !== '' &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && (+latitude !== 0 || +longitude !== 0);
}
function unwrap(response) {
  if (response?.code !== 0 || !response.data) throw new Error(response?.message || '签到信息获取失败');
  return response.data;
}

Page({
  data: { busy: false, loading: true, locating: false, note: '', activity: null },

  onLoad(options) {
    const id = String(options.id || '').trim();
    if (!id || !wx.getStorageSync('token')) {
      this.setData({ loading: false, error: id ? '请登录后再签到' : '活动信息无效' });
      if (id) wx.navigateTo({ url: '/pages/auth/login' });
    }
    this.setData({ activityId: id });
  },

  onShow() {
    const account = getApp().globalData.currentUserId;
    if (account !== this.account || !wx.getStorageSync('token')) {
      this.account = account;
      this.point = null;
      this.setData({ activity:null, sheet:false, note:'', waiting:false, checked:false, open:false });
    }
    if (!this.data.activityId) return;
    if (!wx.getStorageSync('token')) return this.setData({ loading:false, error:'请登录后再签到' });
    this.visible = true;
    if (!this.data.locating && !this.data.busy) this.load();
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.data.activity || this.data.error || this.data.busy || this.loading) return;
      this.update();
      if (this.data.waiting && Date.now() - this.lastSync >= 15000) this.load(false);
    }, 1000);
  },
  onHide() { this.visible = false; clearInterval(this.timer); },
  onUnload() { this.onHide(); this.disposed = true; },
  onPullDownRefresh() { this.load().finally(() => wx.stopPullDownRefresh()); },

  async load(locate = true) {
    if (!this.data.activityId) return;
    if (!wx.getStorageSync('token')) return wx.navigateTo({ url:'/pages/auth/login' });
    if (this.loading) return;
    this.loading = true;
    try {
      const id = this.data.activityId;
      const [detail, status] = await Promise.all([activityAPI.getDetail(id), checkinAPI.getMyActivityStatus(id)]);
      if (this.disposed) return;
      const a = unwrap(detail);
      const me = unwrap(status);
      this.start = stamp(a.checkinStart || a.startTime);
      this.end = stamp(a.checkinEnd || a.endTime);
      this.lastSync = Date.now();
      this.offset = (stamp(me.serverTime) - this.lastSync) || 0;
      const configured = validPoint(a) && Number(a.checkinRadius) > 0;
      const v = me.verification || {};
      const checked = me.checked === true && me.isValid !== false;
      const waiting = !checked && v.status === 'pending';
      const allowed = me.hasApprovedRegistration && a.needCheckin !== false && !a.isHidden && !a.isDeleted &&
        !['cancelled','draft','pending','已取消','草稿','待发布'].includes(a.status);
      this.closed = ['finished','已结束'].includes(a.status) || (me.canCheckin === false &&
        this.lastSync + this.offset >= this.start - 1800000);
      this.setData({
        loading: false, error: '', activity: a, checked, waiting, allowed: !!allowed,
        configured, latitude: configured ? +a.latitude : null, longitude: configured ? +a.longitude : null,
        circles: configured ? [{ latitude: +a.latitude, longitude: +a.longitude, radius: +a.checkinRadius,
          color: '#195ed2bb', fillColor: '#195ed21c', strokeWidth: 2 }] : [],
        date: local(this.start).slice(0, 10), startText: time(local(this.start)).slice(0,5),
        endText: local(this.end).slice(0,10) === local(this.start).slice(0,10) ? local(this.end).slice(11,16) : local(this.end).slice(5,16).replace('T',' '),
        opens: local(this.start - 1800000).slice(11), punctual: local(this.start + 600000).slice(11),
        result: (v.status === 'approved' ? '人工确认' : '签到成功') + (me.isLate ? ' · 迟到' : ' · 准时'),
        arrived: time(me.checkinTime), requested: time(v.requestedAt),
        reason: v.status === 'denied' && !checked ? v.reason : '',
        denied: !me.hasApprovedRegistration ? '暂无已通过报名' : a.needCheckin === false ? '无需签到' : '本场签到不可用',
        ...(checked || !allowed || locate ? { inside: false, distance: '', issue: 'unavailable' } : {})
      });
      this.update();
      if (locate && this.data.open && !checked && this.visible) await this.refreshLocation();
    } catch (error) {
      this.setData({ error: error.message || '加载失败，请重试', loading: false, open: false, sheet:false });
    } finally {
      this.loading = false;
    }
  },

  update() {
    const now = Date.now() + this.offset;
    const { allowed, checked, denied } = this.data;
    const open = !!allowed && !this.closed && !checked && now >= this.start - 1800000 && now < this.end;
    const blocked = !allowed ? denied : now < this.start - 1800000 ? '签到尚未开始' : '本场签到已结束';
    this.setData({ open, blocked, clock: local(now).slice(11),
      punctualNow: Math.floor(now / 1000) * 1000 <= this.start + 600000,
      ...(!open ? { sheet: false } : {}) });
    if (!open) this.point = null;
  },

  async refreshLocation() {
    if (!this.data.open || this.data.locating || !this.data.configured) return;
    this.point = null;
    this.setData({ locating: true, inside: false, distance: '', issue: 'unavailable' });
    try {
      const a = this.data.activity;
      const result = await validateCheckinLocation(+a.latitude, +a.longitude, +a.checkinRadius);
      if (!this.data.open || !result.currentLocation || !validPoint(result.currentLocation)) return;
      this.point = { ...result.currentLocation, at: Date.now() };
      this.setData({ inside: !!result.valid, distance: formatDistance(result.distance), issue: 'out_of_range' });
    } finally { this.setData({ locating: false }); }
  },

  showSheet() {
    if (this.data.open && !this.data.waiting && !this.data.inside && !this.data.locating) this.setData({ sheet: true });
  },
  closeSheet() { if (!this.data.busy) this.setData({ sheet: false }); },
  input(e) { this.setData({ note: e.detail.value }); },
  async submit(e) {
    if (this.data.busy || this.data.locating || this.loading) return;
    this.update();
    const { activityId, note, issue, waiting, open, inside, sheet } = this.data;
    if (!open) return;
    const apply = e.currentTarget.dataset.action === 'apply';
    if (apply) {
      if (!sheet || waiting || inside) return;
      if (!note.trim()) return wx.showToast({ title: '请填写现场说明', icon: 'none' });
    } else {
      if (!inside || !this.point) return;
      if (Date.now() - this.point.at > 60000) {
        await this.refreshLocation();
        return wx.showToast({ title: '已刷新定位，请再次确认', icon: 'none' });
      }
    }
    this.setData({ busy: true });
    try {
      const result = apply ? await checkinAPI.apply(activityId, { issue, explanation: note.trim() })
        : await checkinAPI.create({ activityId, latitude: this.point.latitude, longitude: this.point.longitude });
      const row = unwrap(result);
      if (!apply && row.isValid === false) throw new Error('位置无效，请重新定位');
      this.setData({ sheet: false, note: '' });
      wx.showToast({ title: apply ? '已提交核实申请' : '签到成功' });
    } catch (error) {
      wx.showToast({ title: error.message || '提交失败，请刷新确认', icon: 'none' });
      this.setData({ sheet: false, inside: false, distance: '', issue: 'unavailable' });
    } finally {
      await this.load(false);
      this.setData({ busy: false });
    }
  },
  openMap() {
    const { activity, latitude, longitude, configured } = this.data;
    if (configured) wx.openLocation({ latitude, longitude, name: activity.place, address: activity.address, scale: 15 });
  },
  onShareAppMessage() {
    return { title: this.data.activity?.title || '活动签到', path: '/pkg-biz/checkin/index?id=' + this.data.activityId };
  }
});
