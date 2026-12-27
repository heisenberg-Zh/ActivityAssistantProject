const { activityRecapAPI, feedbackAPI } = require('../../../utils/api.js');

Page({
  data: {
    token: '',
    recap: null,
    photos: [],
    loading: true,
    unavailable: false,
    likeBusy: false,
    waitingForLogin: false
  },

  onLoad(query) {
    const token = query.token || '';
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) {
      this.setData({ loading: false, unavailable: true });
      return;
    }
    this.setData({ token });
    if (!wx.getStorageSync('token')) {
      this.setData({ waitingForLogin: true });
      wx.setStorageSync('postLoginReturnPath', `/pkg-biz/activity-recap/view/index?token=${encodeURIComponent(token)}`);
      wx.navigateTo({ url: '/pages/auth/login' });
      return;
    }
    return this.loadRecap();
  },

  onShow() {
    if (!this.data.token || !this._mustRefresh) return;
    this._mustRefresh = false;
    this.setData({ waitingForLogin: false });
    return this.loadRecap();
  },

  onHide() {
    // 从后台或图片预览返回时，不能继续展示已停用的回顾。
    this._mustRefresh = true;
    this._read = null;
    this.setData({ recap: null, photos: [], likeBusy: false, loading: true });
  },

  async loadRecap() {
    const session = wx.getStorageSync('token');
    const request = {};
    this._read = request;
    const current = () => this._read === request && session === wx.getStorageSync('token');
    this.setData({ loading: true, unavailable: false, recap: null, photos: [] });
    try {
      if (!session) throw new Error('请登录后查看回顾');
      const response = await activityRecapAPI.view(this.data.token);
      if (this._read !== request) return;
      if (!current() || response.code !== 0 || !response.data) throw new Error(response.message || '活动回顾无法访问');
      const recap = response.data || {};
      const formatTime = value => value ? String(value).replace('T', ' ').slice(0, 16) : '';
      recap.activityPeriod = `${formatTime(recap.activityStartTime)} — ${formatTime(recap.activityEndTime)}`;
      const photos = await Promise.all((recap.photos || []).map(async photo => {
        try { return { ...photo, displayUrl: await activityRecapAPI.downloadImage(photo.imageUrl) }; }
        catch (error) { console.warn('活动回顾照片加载失败', error); return { ...photo, displayUrl: '' }; }
      }));
      if (this._read !== request) return;
      if (!current()) throw new Error('请重新登录');
      this.setData({ recap, photos, loading: false });
    } catch (error) {
      if (this._read !== request) return;
      this.setData({ loading: false, unavailable: true, recap: null, photos: [] });
      this.errorMessage = error.message || '活动回顾暂时无法访问';
    }
  },

  onPullDownRefresh() {
    this.loadRecap().finally(() => wx.stopPullDownRefresh());
  },

  onBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/home/index' });
  },

  previewPhoto(event) {
    const current = event.currentTarget.dataset.src;
    const urls = this.data.photos.filter(photo => photo.displayUrl).map(photo => photo.displayUrl);
    if (current) wx.previewImage({ current, urls });
  },

  async toggleLike() {
    if (this.data.likeBusy || !this.data.recap) return;
    const read = this._read;
    const desired = !this.data.recap.liked;
    this.setData({ likeBusy: true });
    try {
      const response = await activityRecapAPI.setLiked(this.data.token, desired);
      if (this._read !== read || !this.data.recap) return;
      if (response.code !== 0) throw new Error(response.message || '操作失败');
      this.setData({ 'recap.liked': response.data.liked, 'recap.likeCount': response.data.likeCount });
    } catch (error) {
      if (this._read === read) {
        wx.showToast({ title: error.message || '操作失败，请重试', icon: 'none' });
        await this.loadRecap();
      }
    } finally {
      this.setData({ likeBusy: false });
    }
  },

  async reportRecap() {
    const options = ['内容不实或侵权', '不良或违规内容', '其他问题'];
    wx.showActionSheet({
      itemList: options,
      success: async result => {
        if (!this.data.recap) return;
        const reason = options[result.tapIndex] || '其他问题';
        try {
          const response = await feedbackAPI.submit({
            type: 'content_report',
            content: `活动回顾内容反馈\n活动ID：${this.data.recap.activityId}\n活动名称：${this.data.recap.activityTitle}\n反馈类型：${reason}\n回顾标题：${this.data.recap.title}`
          });
          if (response.code !== 0) throw new Error(response.message || '提交失败，请稍后重试');
          wx.showToast({ title: '已收到反馈，感谢您', icon: 'success' });
        } catch (error) {
          wx.showToast({ title: error.message || '提交失败，请稍后重试', icon: 'none' });
        }
      }
    });
  },

  onShareAppMessage() {
    if (!this.data.recap || this.data.unavailable) return { title: '活动记鹿', path: '/pages/home/index' };
    const recap = this.data.recap;
    return {
      title: recap.title || `${recap.activityTitle || '活动'} · 活动回顾`,
      path: `/pkg-biz/activity-recap/view/index?token=${encodeURIComponent(this.data.token)}`,
      imageUrl: this.data.photos.find(photo => photo.displayUrl)?.displayUrl || ''
    };
  }
});
