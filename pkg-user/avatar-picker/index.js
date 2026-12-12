const { uploadAPI } = require('../../utils/api.js');
const { API_CONFIG } = require('../../utils/config.js');
const { fixImageUrl } = require('../../utils/formatter.js');

const SYSTEM_AVATAR_COUNT = 64;
const SYSTEM_AVATAR_PATH = (number) => `${API_CONFIG.baseUrl}/system-avatars/avatar_${(`00${number}`).slice(-3)}.jpg`;

Page({
  data: {
    avatars: [],
    currentAvatar: '',
    currentSource: 'LEGACY',
    avatarRefreshRequired: false,
    selectedAvatar: '',
    selectedIndex: -1,
    previewLoadFailed: false,
    busy: false
  },

  onLoad() {
    const avatars = Array.from({ length: SYSTEM_AVATAR_COUNT }, (_, index) => ({
      index,
      path: SYSTEM_AVATAR_PATH(index + 1),
      selected: false
    }));
    this.setData({ avatars });

    const channel = this.getOpenerEventChannel();
    channel.on('avatarPickerInit', (profile) => {
      const avatar = profile && profile.avatar ? fixImageUrl(String(profile.avatar).split('?')[0]) : '';
      const selectedIndex = avatars.findIndex((item) => item.path === avatar);
      this.setData({
        currentAvatar: avatar,
        currentSource: profile && profile.source ? profile.source : 'LEGACY',
        avatarRefreshRequired: profile && profile.avatarRefreshRequired === true,
        selectedAvatar: selectedIndex >= 0 ? avatars[selectedIndex].path : '',
        selectedIndex,
        previewLoadFailed: false,
        avatars: this.markSelected(avatars, selectedIndex)
      });
    });
  },

  markSelected(avatars, selectedIndex) {
    return avatars.map((item, index) => ({ ...item, selected: index === selectedIndex }));
  },

  onSelectSystemAvatar(event) {
    if (this.data.busy) return;
    const selectedIndex = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= this.data.avatars.length) return;
    const selectedAvatar = this.data.avatars[selectedIndex].path;
    this.setData({
      selectedAvatar,
      selectedIndex,
      previewLoadFailed: false,
      avatars: this.markSelected(this.data.avatars, selectedIndex)
    });
  },

  useSelectedAvatar() {
    if (!this.data.selectedAvatar || this.data.busy) {
      wx.showToast({ title: '请先选择一张系统头像', icon: 'none' });
      return;
    }
    this.returnAvatar(this.data.selectedAvatar, 'SYSTEM');
  },

  onChooseWechatAvatar(event) {
    const path = event && event.detail ? event.detail.avatarUrl : '';
    if (path) this.uploadAndReturn(path, 'WECHAT');
  },

  chooseLocalImage() {
    if (this.data.busy) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album'],
      sizeType: ['compressed'],
      success: (result) => {
        const path = result && result.tempFiles && result.tempFiles[0] && result.tempFiles[0].tempFilePath;
        if (path) this.uploadAndReturn(path, 'UPLOAD');
      },
      fail: (error) => {
        if (error && !String(error.errMsg || '').includes('cancel')) {
          wx.showToast({ title: '无法打开相册，请重试', icon: 'none' });
        }
      }
    });
  },

  async uploadAndReturn(path, source) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    wx.showLoading({ title: '正在处理头像', mask: true });
    try {
      const result = await uploadAPI.uploadAvatar(path);
      const avatar = result && result.data ? result.data.url : '';
      if (!avatar) throw new Error((result && result.message) || '头像上传失败');
      this.returnAvatar(avatar, source);
    } catch (error) {
      wx.showToast({ title: error.message || '上传失败，请重试', icon: 'none', duration: 2200 });
      this.setData({ busy: false });
    } finally {
      wx.hideLoading();
    }
  },

  returnAvatar(avatar, source) {
    this.getOpenerEventChannel().emit('avatarPicked', { avatar, source });
    wx.navigateBack();
  },

  onPreviewError(event) {
    console.warn('头像预览加载失败:', event.detail);
    this.setData({ previewLoadFailed: true });
  }
});
