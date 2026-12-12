const { activityAPI } = require('../../utils/api.js');

Page({
  data: {
    exportStartDate: '',
    exportEndDate: '',
    exporting: false,
    isLoggedIn: false,
    continueFromLast: false,
    continuationStartDate: '',
    historyRecords: [],
    historyPage: 0,
    historyTotal: 0,
    historyHasMore: false,
    historyLoading: false,
    historyError: false,
    expandedHistoryId: ''
  },

  onLoad() {
    const app = getApp();
    const isLoggedIn = app.checkLoginStatus();
    this.setData({ isLoggedIn });
    if (!isLoggedIn) {
      wx.showModal({
        title: '需要登录',
        content: '数据导出需要登录后才能使用，是否前往登录？',
        confirmText: '去登录',
        cancelText: '返回',
        confirmColor: '#0f766e',
        success: (res) => {
          if (res.confirm) {
            wx.navigateTo({ url: '/pages/auth/login' });
          } else {
            wx.navigateBack();
          }
        }
      });
    }
  },

  onShow() {
    const app = getApp();
    const isLoggedIn = app.checkLoginStatus();
    const sessionToken = wx.getStorageSync('token') || '';
    if (this._historySessionToken !== sessionToken) {
      this._historySessionToken = sessionToken;
      this.setData({
        historyRecords: [],
        historyTotal: 0,
        historyPage: 0,
        historyHasMore: false,
        continuationStartDate: '',
        expandedHistoryId: ''
      });
    }
    this.setData({ isLoggedIn });
    if (isLoggedIn) this.loadExportHistory(true);
  },

  async loadExportHistory(reset = false) {
    if (this.data.historyLoading) return;
    const page = reset ? 0 : this.data.historyPage + 1;
    this.setData({ historyLoading: true, historyError: false });
    try {
      const result = await activityAPI.getExportHistory({ page, size: 5 });
      if (!result || result.code !== 0) {
        throw new Error(result?.message || '获取导出记录失败');
      }
      const pageData = result.data || {};
      const incoming = pageData.content || [];
      this.setData({
        historyRecords: reset ? incoming : this.data.historyRecords.concat(incoming),
        historyPage: page,
        historyTotal: pageData.totalElements || 0,
        historyHasMore: !!pageData.hasNext,
        continuationStartDate: pageData.continuationStartDate || '',
        historyLoading: false,
        historyError: false
      });
    } catch (error) {
      console.error('获取导出记录失败:', error);
      this.setData({ historyLoading: false, historyError: true });
    }
  },

  retryHistoryLoad() {
    return this.loadExportHistory(true);
  },

  loadMoreHistory() {
    return this.loadExportHistory(false);
  },

  onContinuationChange(e) {
    const checked = !!e.detail.value;
    if (!checked) {
      this.setData({ continueFromLast: false });
      return;
    }
    if (!this.data.continuationStartDate) {
      wx.showToast({ title: '暂无可接续的导出记录', icon: 'none' });
      return;
    }
    this.setData({
      continueFromLast: true,
      exportStartDate: this.data.continuationStartDate
    });
  },

  onStartDateChange(e) {
    const wasContinuing = this.data.continueFromLast;
    this.setData({
      exportStartDate: e.detail.value || '',
      continueFromLast: false
    });
    if (wasContinuing) {
      wx.showToast({ title: '已关闭接续，可继续调整日期', icon: 'none' });
    }
  },

  onEndDateChange(e) {
    this.setData({ exportEndDate: e.detail.value || '' });
  },

  clearDateRange() {
    this.setData({ exportStartDate: '', exportEndDate: '', continueFromLast: false });
  },

  toggleHistoryDetails(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ expandedHistoryId: this.data.expandedHistoryId === id ? '' : id });
  },

  repeatExportHistory(e) {
    const id = e.currentTarget.dataset.id;
    const record = this.data.historyRecords.find(item => item.id === id);
    if (!record) return;
    const startDate = record.startDate || '';
    const endDate = record.endDate || '';
    this.setData({
      exportStartDate: startDate,
      exportEndDate: endDate,
      continueFromLast: false
    });
    this.runExport(startDate, endDate);
  },

  async exportExcel() {
    return this.runExport(this.data.exportStartDate, this.data.exportEndDate);
  },

  async runExport(exportStartDate, exportEndDate) {
    if (this.data.exporting) return;

    const app = getApp();
    if (!app.checkLoginStatus()) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      return;
    }

    if (exportStartDate && exportEndDate && exportStartDate > exportEndDate) {
      wx.showToast({ title: '开始日期不能晚于结束日期', icon: 'none' });
      return;
    }

    const dateConfirmed = await this.confirmDateDefaults(exportStartDate, exportEndDate);
    if (!dateConfirmed) return;

    this.setData({ exporting: true });
    wx.showLoading({ title: '统计数据中...' });

    try {
      const summaryResult = await activityAPI.getExportSummary({
        startDate: exportStartDate,
        endDate: exportEndDate
      });
      if (!summaryResult || summaryResult.code !== 0) {
        throw new Error(summaryResult?.message || '获取导出概览失败');
      }

      const summary = summaryResult.data || {};
      wx.hideLoading();

      if (!summary.activityCount) {
        wx.showModal({
          title: '暂无可导出数据',
          content: '当前日期范围内没有符合条件的活动。',
          showCancel: false,
          confirmColor: '#0f766e'
        });
        return;
      }

      const exportConfirmed = await this.confirmExportSummary(summary);
      if (!exportConfirmed) return;

      wx.showLoading({ title: '生成文件中...' });
      const tempFilePath = await activityAPI.exportActivities({
        startDate: exportStartDate,
        endDate: exportEndDate
      });

      wx.hideLoading();
      await this.loadExportHistory(true);
      await new Promise((resolve, reject) => {
        wx.openDocument({
          filePath: tempFilePath,
          fileType: 'xlsx',
          showMenu: true,
          success: resolve,
          fail: reject
        });
      });
    } catch (err) {
      wx.hideLoading();
      console.error('导出数据失败:', err);
      wx.showToast({ title: err.message || '导出失败', icon: 'none' });
    } finally {
      this.setData({ exporting: false });
    }
  },

  confirmDateDefaults(startDate, endDate) {
    if (startDate && endDate) {
      return Promise.resolve(true);
    }

    const content = !startDate && !endDate
      ? '开始日期和结束日期均未填写，将导出全部符合权限的活动。是否继续？'
      : '导出范围按活动开始日期筛选，报名记录仅包含已通过报名。未填写开始日期时不限制起始日期；未填写结束日期时默认导出至今天。\n是否继续？';

    return new Promise((resolve) => {
      wx.showModal({
        title: '日期范围提示',
        content,
        confirmText: '继续',
        cancelText: '返回修改',
        confirmColor: '#0f766e',
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false)
      });
    });
  },

  confirmExportSummary(summary) {
    const content = [
      `导出范围：${summary.rangeText || '全部活动'}`,
      `活动数量：${summary.activityCount || 0} 场`,
      `报名记录数：${summary.registrationCount || 0} 条`,
      '',
      '确认导出 Excel 文件？'
    ].join('\n');

    return new Promise((resolve) => {
      wx.showModal({
        title: '确认导出',
        content,
        confirmText: '确认导出',
        cancelText: '取消',
        confirmColor: '#0f766e',
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false)
      });
    });
  }
});
