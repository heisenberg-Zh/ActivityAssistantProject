const { activityPhotoAPI, activityRecapAPI } = require('../../../utils/api.js');

Page({
  data: {
    activityId: '',
    activityTitle: '',
    recapTitle: '',
    summary: '',
    status: 'DRAFT',
    shareToken: '',
    photos: [],
    selectedCount: 0,
    saving: false,
    waitingForLogin: false,
    loadedOnce: false
  },

  onLoad(query) {
    const activityId = query.activityId || '';
    if (!activityId) {
      wx.showToast({ title: '活动信息缺失', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 500);
      return;
    }
    this.setData({ activityId });
    if (!wx.getStorageSync('token')) {
      this.setData({ waitingForLogin: true });
      wx.setStorageSync('postLoginReturnPath', `/pkg-biz/activity-recap/manage/index?activityId=${encodeURIComponent(activityId)}`);
      wx.navigateTo({ url: '/pages/auth/login' });
      return;
    }
    return this.loadData();
  },

  onHide() {
    this._wasHidden = true;
  },

  onShow() {
    if (this.data.waitingForLogin && this._wasHidden) {
      this.setData({ waitingForLogin: false });
      if (wx.getStorageSync('token')) return this.loadData();
      return this.leaveEditor();
    }
    if (this._session && this._session !== wx.getStorageSync('token')) this.leaveEditor();
  },

  leaveEditor() {
    this._session = null;
    this.setData({ activityTitle: '', recapTitle: '', summary: '', status: 'DRAFT', loadedOnce: false,
      shareToken: '', cover: '', photos: [], selectedCount: 0 });
    this._published = null;
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/home/index' });
  },

  async loadData() {
    this._session = wx.getStorageSync('token');
    wx.showLoading({ title: '加载中...' });
    try {
      // 先让服务端验证角色和结束时间，验证通过才加载可选照片。
      const recapResponse = await activityRecapAPI.getManage(this.data.activityId);
      if (recapResponse.code !== 0 || !recapResponse.data?.canManage) {
        throw new Error(recapResponse.message || '暂时无法加载活动回顾');
      }
      if (!this._session || this._session !== wx.getStorageSync('token')) return;
      const photoResponse = await activityPhotoAPI.list(this.data.activityId);
      if (photoResponse.code !== 0) throw new Error('暂时无法加载活动照片');
      const recap = recapResponse.data || {};
      const selectedIds = (recap.photos || []).map(photo => photo.id);
      const photos = await Promise.all((photoResponse.data.photos || []).map(async photo => {
        let displayUrl = '';
        try { displayUrl = await activityPhotoAPI.downloadImage(photo.imageUrl); } catch (error) { console.warn('回顾图片预览加载失败', error); }
        return { ...photo, displayUrl, selected: selectedIds.includes(photo.id) };
      }));
      if (!this._session || this._session !== wx.getStorageSync('token')) return;
      // 原有精选照片保持线上顺序，访客封面只取已保存的内容。
      photos.sort((a, b) => (a.selected ? selectedIds.indexOf(a.id) : selectedIds.length)
        - (b.selected ? selectedIds.indexOf(b.id) : selectedIds.length));
      this._published = { title: recap.title, cover: photos.find(p => p.selected)?.displayUrl || '' };
      this.setData({
        cover: this._published.cover, day: (recap.activityStartTime || '').slice(0, 10),
        activityTitle: recap.activityTitle || '',
        recapTitle: recap.title || this.buildDefaultRecapTitle(recap.activityTitle || ''),
        summary: recap.summary || '',
        status: recap.status || 'DRAFT',
        shareToken: recap.shareToken || '',
        photos,
        selectedCount: photos.filter(p => p.selected).length,
        loadedOnce: true
      });
    } catch (error) {
      wx.showToast({ title: error.message || '加载失败，请稍后重试', icon: 'none' });
      this.leaveEditor();
    } finally {
      wx.hideLoading();
    }
  },

  buildDefaultRecapTitle(activityTitle) {
    const title = String(activityTitle || '').trim() || '活动回顾';
    const suffix = '】精彩回顾';
    const maxTitleLength = 100 - 1 - suffix.length;
    if (title.length <= maxTitleLength) return `【${title}${suffix}`;

    const maxPrefixLength = maxTitleLength - 1;
    let prefix = '';
    for (const character of title) {
      if ((prefix + character).length > maxPrefixLength) break;
      prefix += character;
    }
    return `【${prefix}…${suffix}`;
  },

  onTitleInput(event) { this.setData({ recapTitle: event.detail.value }); },
  onSummaryInput(event) {
    const summary = event.detail.value || '';
    this.setData({ summary });
  },

  openSummaryEditor() {
    if (!this.data.loadedOnce || this._session !== wx.getStorageSync('token')) return;
    const key = `activityRecapSummary_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    wx.setStorageSync(key, {
      title: '编辑回顾说明',
      placeholder: '写下活动亮点或感想（选填）',
      maxLength: 2000,
      value: this.data.summary || ''
    });
    wx.navigateTo({
      url: `/pkg-biz/activity-recap/summary-editor/index?key=${encodeURIComponent(key)}`,
      success: result => {
        const channel = result.eventChannel;
        if (!channel || !channel.on) return;
        channel.on('change', payload => {
          if (!payload || typeof payload.value !== 'string') return;
          this.setData({ summary: payload.value });
        });
      },
      fail: () => {
        wx.removeStorageSync(key);
        wx.showToast({ title: '暂时无法打开全屏编辑', icon: 'none' });
      }
    });
  },

  togglePhoto(event) {
    if (this.data.saving || this.data.busy) return;
    const index = Number(event.currentTarget.dataset.index);
    const photos = this.data.photos.slice();
    const photo = photos[index];
    if (!photo) return;
    if (!photo.selected && this.data.selectedCount >= 10) {
      wx.showToast({ title: '最多精选10张照片', icon: 'none' });
      return;
    }
    photos[index] = { ...photo, selected: !photo.selected };
    this.setData({ photos, selectedCount: photos.filter(p => p.selected).length,
      cover: photos.find(p => p.selected)?.displayUrl || '' });
  },

  previewPhoto(event) {
    const current = event.currentTarget.dataset.src;
    const urls = this.data.photos.filter(photo => photo.displayUrl).map(photo => photo.displayUrl);
    if (current) wx.previewImage({ current, urls });
  },

  async saveDraft() {
    if (this.data.saving || !this.data.loadedOnce || this._session !== wx.getStorageSync('token')) return false;
    const title = (this.data.recapTitle || '').trim();
    if (!title) {
      wx.showToast({ title: '请填写回顾标题', icon: 'none' });
      return false;
    }
    if (this.data.status === 'PUBLISHED' && !this.data.selectedCount) {
      wx.showToast({ title: '已发布回顾至少保留一张照片', icon: 'none' });
      return false;
    }
    const cover = this.data.cover;
    this.setData({ saving: true });
    try {
      const response = await activityRecapAPI.save(this.data.activityId, {
        title,
        summary: (this.data.summary || '').trim(),
        photoIds: this.data.photos.filter(photo => photo.selected).map(photo => photo.id)
      });
      if (response.code !== 0) throw new Error(response.message || '保存失败');
      const recap = response.data || {};
      if (!this._session || this._session !== wx.getStorageSync('token')) return false;
      this._published = { title: recap.title || title, cover };
      this.setData({ status: recap.status || this.data.status, shareToken: recap.shareToken || '' });
      return true;
    } catch (error) {
      wx.showToast({ title: error.message || '保存失败，请重试', icon: 'none' });
      return false;
    } finally {
      this.setData({ saving: false });
    }
  },

  async handleSave() {
    if (this.data.saving || this.data.busy) return;
    const live = this.data.status === 'PUBLISHED';
    if (live) {
      const confirmed = await new Promise(resolve => wx.showModal({
        title: '立即更新线上内容？', content: '保存后，持原链接的访客可立即看到新内容。请确认照片和文字适合公开。',
        confirmText: '确认更新', confirmColor: '#195ed2', success: res => resolve(res.confirm), fail: () => resolve(false)
      }));
      if (!confirmed) return;
    }
    if (await this.saveDraft()) wx.showToast({ title: live ? '线上内容已更新' : '已保存', icon: 'success' });
  },

  async publishRecap() {
    if (!this.data.selectedCount) {
      wx.showToast({ title: '至少精选一张照片后才能发布', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '发布活动回顾',
      content: '发布后，已登录且持有分享链接的用户可以查看回顾。请确认照片和文字不包含不宜公开的信息。',
      confirmText: '确认发布',
      success: async result => {
        if (!result.confirm || this.data.busy || this.data.saving) return;
        if (!await this.saveDraft()) return;
        this.setData({ busy: true });
        try {
          const response = await activityRecapAPI.publish(this.data.activityId);
          if (response.code !== 0) throw new Error(response.message || '发布失败');
          this.setData({ status: 'PUBLISHED', shareToken: response.data.shareToken || '' });
          wx.showToast({ title: '回顾已发布', icon: 'success' });
        } catch (error) {
          wx.showToast({ title: error.message || '发布失败，请重试', icon: 'none' });
        } finally { this.setData({ busy: false }); }
      }
    });
  },

  stopSharing() {
    wx.showModal({
      title: '停止发布回顾？',
      content: '原链接和精选图片将停止对外开放。回顾内容会保留，重新发布时生成新链接。',
      confirmText: '停止发布',
      confirmColor: '#a44b43',
      success: async result => {
        if (!result.confirm || this.data.busy || this.data.saving || this._session !== wx.getStorageSync('token')) return;
        this.setData({ busy: true });
        try {
          const response = await activityRecapAPI.stop(this.data.activityId);
          if (response.code !== 0) throw new Error(response.message || '操作失败');
          this.setData({ status: 'STOPPED', shareToken: '' });
          wx.showToast({ title: '已停止发布', icon: 'success' });
        } catch (error) {
          wx.showToast({ title: error.message || '操作失败', icon: 'none' });
        } finally { this.setData({ busy: false }); }
      }
    });
  },

  onShareAppMessage() {
    if (!this._session || this._session !== wx.getStorageSync('token')
        || this.data.status !== 'PUBLISHED' || !this.data.shareToken) {
      return { title: '活动回顾', path: '/pages/home/index' };
    }
    return {
      title: this._published?.title || '活动回顾',
      path: `/pkg-biz/activity-recap/view/index?token=${encodeURIComponent(this.data.shareToken)}`,
      imageUrl: this._published?.cover || ''
    };
  }
});
