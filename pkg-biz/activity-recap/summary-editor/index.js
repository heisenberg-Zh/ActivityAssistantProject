Page({
  data: {
    text: '',
    count: 0,
    maxLength: 2000,
    cursor: 0,
    focusEditor: false,
    statusBarInsetRpx: 0
  },

  onLoad(query) {
    const key = query && query.key ? String(query.key) : '';
    const payload = key ? wx.getStorageSync(key) : null;
    if (key) wx.removeStorageSync(key);
    if (!payload || typeof payload !== 'object') {
      wx.showToast({ title: '编辑内容已失效，请重新打开', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 500);
      return;
    }

    this._eventChannel = this.getOpenerEventChannel && this.getOpenerEventChannel();
    const text = payload.value == null ? '' : String(payload.value);
    const maxLength = Number(payload.maxLength) || 2000;
    let statusBarInsetRpx = 0;
    try {
      const info = wx.getSystemInfoSync();
      statusBarInsetRpx = Math.ceil((info.statusBarHeight || 0) * 750 / (info.windowWidth || 375));
    } catch (error) {
      console.warn('获取状态栏高度失败', error);
    }
    this.setData({ text, count: text.length, cursor: text.length, maxLength, statusBarInsetRpx });
    setTimeout(() => this.setData({ focusEditor: true }), 80);
  },

  onInput(event) {
    const text = event.detail.value || '';
    this.setData({ text, count: text.length, cursor: typeof event.detail.cursor === 'number' ? event.detail.cursor : text.length });
  },

  emitChange() {
    if (this._eventChannel && this._eventChannel.emit) {
      this._eventChannel.emit('change', { value: this.data.text || '' });
    }
  },

  handleBack() {
    this.emitChange();
    wx.navigateBack();
  },

  handleDone() {
    this.emitChange();
    wx.hideKeyboard({
      complete: () => wx.navigateBack()
    });
  },

  onUnload() {
    this.emitChange();
  }
});
