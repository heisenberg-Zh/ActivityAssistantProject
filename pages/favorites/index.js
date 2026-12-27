const { readPages } = require('../../utils/page-data.js');
const { favoriteAPI } = require('../../utils/api.js');
const { activityTiming, activityTimeLabel } = require('../../utils/activity-display.js');

function favoriteCard(row) {
  const id = row.activityId;
  if (row.activityStatus === 'deleted' || row.isHidden || row.isDeleted) {
    return { id, unavailable: true, title: '活动已不可查看' };
  }
  const activity = {
    status: row.activityStatus,
    startTime: row.startTime || row.activityStartTime,
    endTime: row.endTime || row.activityEndTime,
    registerDeadline: row.registerDeadline || row.activityRegisterDeadline,
    joined: row.joined || 0,
    total: row.total
  };
  return {
    id, title: row.activityTitle || '未命名活动', type: row.activityType || '',
    status: activityTiming(activity).status,
    timeRange: activityTimeLabel(activity, { showOtherYears: true }),
    isPrivate: row.isPublic === false,
    place: (row.place || '').trim(),
    joined: activity.joined, total: activity.total || '—'
  };
}

Page({
  data: {
    favoriteActivities: [],
    loading: false,
    isLoggedIn: false,
    loadError: false,
    removingId: ''
  },

  onShow() {
    return this.checkAndLoadData();
  },

  onUnload() {
    this._session = null;
  },

  checkAndLoadData() {
    const app = getApp();
    if (!app.checkLoginStatus()) {
      this._session = null;
      this.setData({ isLoggedIn: false, favoriteActivities: [], loading: false, loadError: false, removingId: '' });
      return;
    }
    return this.loadFavorites();
  },

  isCurrent(session) {
    const app = getApp();
    return !!session && session === this._session && app.checkLoginStatus() &&
      session.owner === app.globalData.currentUserId && session.token === wx.getStorageSync('token');
  },

  async loadFavorites() {
    const owner = getApp().globalData.currentUserId;
    const token = wx.getStorageSync('token');
    const sameAccount = this._session && this._session.owner === owner && this._session.token === token;
    const session = { owner, token };
    this._session = session;
    const active = () => this.isCurrent(session);
    this.setData({
      isLoggedIn: true, loading: true, loadError: false, removingId: '',
      favoriteActivities: sameAccount ? this.data.favoriteActivities : []
    });
    try {
      const rows = await readPages(page => favoriteAPI.getMyFavorites(page), active);
      if (active()) this.setData({ favoriteActivities: rows.map(favoriteCard), loading: false });
    } catch (error) {
      if (active()) this.setData({ loading: false, loadError: true });
    }
  },

  removeFavorite(e) {
    const id = e.currentTarget.dataset.id;
    const session = this._session;
    if (!this.isCurrent(session)) return this.checkAndLoadData();
    if (this.data.removingId || this.data.loading || session.confirming) return;
    const card = this.data.favoriteActivities.find(item => item.id === id);
    if (!card) return;
    session.confirming = true;
    wx.showModal({
      title: '取消收藏？',
      content: card.unavailable ? '确定移除这条失效收藏吗？' :
        '确定取消收藏「' + card.title + '」吗？\n不会影响已有报名。',
      confirmText: '取消收藏',
      cancelText: '保留收藏',
      confirmColor: '#bd403c',
      success: res => {
        if (res.confirm && this.isCurrent(session)) return this.confirmRemoval(session, id);
      },
      complete: () => { session.confirming = false; }
    });
  },

  async confirmRemoval(session, id) {
    this.setData({ removingId: id });
    try {
      const result = await favoriteAPI.remove(id);
      if (!this.isCurrent(session)) return;
      if (result?.code !== 0) throw new Error(result?.message || '取消失败，请重试');
      this.setData({ favoriteActivities: this.data.favoriteActivities.filter(item => item.id !== id) });
      wx.showToast({ title: '已取消收藏', icon: 'success' });
    } catch (error) {
      if (this.isCurrent(session)) wx.showToast({ title: error.message || '取消失败，请重试', icon: 'none' });
    } finally {
      if (this.isCurrent(session)) this.setData({ removingId: '' });
    }
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!this.isCurrent(this._session)) return this.checkAndLoadData();
    if (this.data.removingId || !this.data.favoriteActivities.some(item => item.id === id && !item.unavailable)) return;
    wx.navigateTo({ url: '/pages/activities/detail?id=' + encodeURIComponent(id) });
  },

  goLogin() {
    wx.navigateTo({ url: '/pages/auth/login' });
  }
});
