const { activityAPI } = require('../../utils/api.js');

// 首屏和导出前复核只需要汇总，逐场清单仅在展开历史记录时显示。
async function readExportSummary(startDate, endDate) {
  const result = await activityAPI.getExportSummary({ startDate, endDate });
  if (result?.code !== 0 || !result.data) throw new Error(result?.message || '导出统计加载失败');
  const { activityCount, registrationCount, singleUseCount = 0, scopeVersion } = result.data;
  return { activityCount, registrationCount, singleUseCount, scopeVersion: scopeVersion ?? null };
}

function exportRangeText(start, end) {
  if (start && end) return start + ' 至 ' + end;
  if (start) return start + ' 起，结束日期不限';
  if (end) return '截至 ' + end + '，开始日期不限';
  return '日期不限，导出全部符合权限的活动';
}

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
    expandedHistoryId: '',
    scope: null, scopeLoading: false, scopeError: ''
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
        confirmColor: '#195ed2',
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
        scope: null, scopeLoading: false, scopeError: '', historyLoading: false, historyRecords: [],
        continueFromLast: false, exportStartDate: '', exportEndDate: '',
        historyTotal: 0,
        historyPage: 0,
        historyHasMore: false,
        continuationStartDate: '',
        expandedHistoryId: ''
      });
    }
    this.setData({ isLoggedIn });
    if (isLoggedIn) return Promise.all([this.loadExportHistory(true), this.loadScope()]);
    this._scopeRequest = null;
  },

  async loadScope() {
    const { exportStartDate: startDate, exportEndDate: endDate } = this.data;
    const request = {};
    const session = wx.getStorageSync('token');
    this._scopeRequest = request;
    const current = () => request === this._scopeRequest && session === wx.getStorageSync('token');
    this.setData({ scopeLoading: true, scope: null, scopeError: '' });
    try {
      if (startDate && endDate && startDate > endDate) throw new Error('开始日期不能晚于结束日期');
      const scope = await readExportSummary(startDate, endDate);
      if (!current()) return;
      this.setData({ scope, scopeLoading: false });
      return scope;
    } catch (err) {
      if (current()) this.setData({ scopeLoading: false, scopeError: err.message || '导出统计加载失败' });
    }
  },

  async loadExportHistory(reset = false) {
    if (this.data.historyLoading) return;
    const session = wx.getStorageSync('token');
    const page = reset ? 0 : this.data.historyPage + 1;
    this.setData({ historyLoading: true, historyError: false });
    try {
      const result = await activityAPI.getExportHistory({ page, size: 5 });
      if (session !== wx.getStorageSync('token')) return;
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
      if (session !== wx.getStorageSync('token')) return;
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
    return this.loadScope();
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
    return this.loadScope();
  },

  onEndDateChange(e) {
    this.setData({ exportEndDate: e.detail.value || '' });
    return this.loadScope();
  },

  clearDateRange() {
    this.setData({ exportStartDate: '', exportEndDate: '', continueFromLast: false });
    return this.loadScope();
  },

  toggleHistoryDetails(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ expandedHistoryId: this.data.expandedHistoryId === id ? '' : id });
  },

  async repeatExportHistory(e) {
    if (this.data.exporting) return;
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
    if (await this.loadScope()) return this.runExport(startDate, endDate);
  },

  async exportExcel() {
    return this.runExport(this.data.exportStartDate, this.data.exportEndDate);
  },

  async runExport(exportStartDate, exportEndDate) {
    if (this.data.exporting) return;

    const app = getApp();
    const exportSession = wx.getStorageSync('token');
    if (!app.checkLoginStatus()) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      return;
    }

    if (exportStartDate && exportEndDate && exportStartDate > exportEndDate) {
      wx.showToast({ title: '开始日期不能晚于结束日期', icon: 'none' });
      return;
    }

    if (this.data.scopeLoading || !this.data.scope?.activityCount) return;
    const scope = this.data.scope;
    const request = this._scopeRequest;
    const current = () => exportSession === wx.getStorageSync('token') && app.checkLoginStatus()
      && exportStartDate === this.data.exportStartDate && exportEndDate === this.data.exportEndDate
      && request === this._scopeRequest;
    if (!current()) return;

    this.setData({ exporting: true });
    wx.showLoading({ title: '统计数据中...' });

    try {
      const summary = await readExportSummary(exportStartDate, exportEndDate);
      wx.hideLoading();
      if (!current()) return;
      if (summary.scopeVersion !== scope.scopeVersion || summary.singleUseCount !== scope.singleUseCount ||
          summary.activityCount !== scope.activityCount || summary.registrationCount !== scope.registrationCount) {
        this.setData({ scope: summary });
        wx.showToast({ title: '可导出内容有变，请重新确认', icon: 'none' });
        return;
      }

      const confirmed = await this.confirmExportSummary(summary, exportStartDate, exportEndDate);
      if (!confirmed || !current()) return;

      wx.showLoading({ title: '生成文件中...' });
      const tempFilePath = await activityAPI.exportActivities({
        startDate: exportStartDate,
        endDate: exportEndDate,
        ...(summary.scopeVersion ? { scopeVersion: summary.scopeVersion } : {})
      });

      wx.hideLoading();
      if (exportSession !== wx.getStorageSync('token')) return;
      await Promise.all([this.loadExportHistory(true), this.loadScope()]);
      if (exportSession !== wx.getStorageSync('token')) return;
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
      if (exportSession === wx.getStorageSync('token')) {
        this.loadScope();
        wx.showToast({ title: err.message || '导出失败', icon: 'none' });
      }
    } finally {
      this.setData({ exporting: false });
    }
  },

  confirmExportSummary(summary, startDate, endDate) {
    const content = [
      exportRangeText(startDate, endDate),
      summary.activityCount + ' 场活动，' + summary.registrationCount + ' 条已通过报名记录',
      summary.singleUseCount ? '本次将使用 ' + summary.singleUseCount + ' 次单场授权，文件生成后授权失效。' : ''
    ].filter(Boolean).join('\n');

    return new Promise((resolve) => {
      wx.showModal({
        title: '确认导出 Excel 文件？',
        content,
        confirmText: '确认导出',
        cancelText: '取消',
        confirmColor: '#195ed2',
        success: (res) => resolve(!!res.confirm),
        fail: () => resolve(false)
      });
    });
  }
});
