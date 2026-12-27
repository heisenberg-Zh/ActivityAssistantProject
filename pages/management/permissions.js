const { activityAPI, administratorAPI } = require('../../utils/api.js');
const { getActivityImage } = require('../../utils/default-images.js');
const options = [
  { key: 'schedule', icon: 'location-orange', name: '时间与地点', hint: '调整时间、报名截止和地点' },
  { key: 'lists', icon: 'management-registration-teal', name: '黑白名单', hint: '添加、移除或调整名单状态' },
  { key: 'export', icon: 'export-green', name: '单次导出', hint: '成功生成一次文件后自动收回' }
];

Page({
  data: { options, saving: false, activity: null, target: null, rights: {}, canRevoke: false },
  onLoad({ id, user }) {
    this.id = id;
    this.user = user;
    this.session = wx.getStorageSync('token');
    return this.reload();
  },
  onShow() {
    if (this.session !== wx.getStorageSync('token')) {
      this.setData({ activity: null, target: null });
      wx.navigateBack();
    }
  },
  async reload() {
    this.setData({ activity: null });
    try {
      const [detail, target, users] = await Promise.all([
        activityAPI.getDetail(this.id), administratorAPI.getAccess(this.id, this.user),
        administratorAPI.getAdministrators(this.id)
      ]);
      const admin = users.data?.find(u => String(u.id || u.userId) === String(this.user));
      if (target.code !== 0 || !target.data?.scoped || !admin || detail.code !== 0 || !detail.data?.isOrganizer) {
        throw new Error('当前无法设置该用户的权限');
      }
      if (this.session !== wx.getStorageSync('token')) return;
      const activity = detail.data;
      this.setData({ activity: { ...activity, image: getActivityImage(activity.image, activity.type) }, target: admin });
      this.sync(target.data);
    } catch (err) {
      wx.showModal({ title: '权限不可用', content: err.message || '请返回后重试', showCancel: false,
        success: () => wx.navigateBack() });
    }
  },
  sync(access) {
    this.original = access;
    this.setData({ rights: { ...access }, canRevoke: options.some(o => access[o.key]) });
  },
  change(e) {
    if (this.data.saving) return;
    const key = e.currentTarget.dataset.key;
    this.setData({ rights: { ...this.data.rights, [key]: e.detail.value } });
  },
  revoke() {
    wx.showModal({ title: '撤销全部额外授权？', content: '日常管理权限保留。', confirmText: '撤销授权',
      confirmColor: '#bb3d39', success: res => { if (res.confirm) this.save(true); } });
  },
  async save(revoke = false) {
    if (this.data.saving || !this.original || this.session !== wx.getStorageSync('token')) return;
    const changes = {};
    for (const { key } of options) {
      if (revoke === true) changes[key.toUpperCase()] = false;
      else if (this.data.rights[key] !== this.original[key]) changes[key.toUpperCase()] = this.data.rights[key];
    }
    if (!Object.keys(changes).length) return wx.showToast({ title: '权限未变化', icon: 'none' });
    this.setData({ saving: true });
    try {
      const result = await administratorAPI.saveGrants(this.id, this.user, changes);
      if (result.code !== 0 || !result.data) throw new Error(result.message);
      this.sync(result.data);
      wx.showToast({ title: '本场权限已更新', icon: 'success' });
    } catch (err) {
      wx.showToast({ title: err.message || '保存失败，请重新核对', icon: 'none' });
      await this.reload();
    } finally { this.setData({ saving: false }); }
  }
});
