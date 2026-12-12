const { checkinAPI } = require('../../../utils/api.js');
const { fixImageUrl, getAvatarColor, getNameInitial } = require('../../../utils/formatter.js');
const { formatDistance } = require('../../../utils/location.js');

const parseDate = (value) => {
  if (!value) return null;
  const date = new Date(String(value).replace(/-/g, '/').replace('T', ' '));
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatClock = (value) => {
  const date = parseDate(value);
  if (!date) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};

const formatActivityTime = (value) => {
  const date = parseDate(value);
  if (!date) return '活动时间未设置';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}月${day}日 ${formatClock(value)}`;
};

Page({
  data: {
    activityId: '',
    activity: null,
    statusBarHeight: 0,
    navBarHeight: 44,
    filter: 'all',
    filters: [],
    participants: [],
    page: 0,
    hasMore: false,
    initialLoading: true,
    loadingMore: false,
    refreshing: false,
    hasError: false,
    activityEnded: false
  },

  onLoad(options) {
    const token = wx.getStorageSync('token');
    const activityId = String(options.id || '').trim();
    if (!token) {
      wx.showModal({
        title: '需要登录',
        content: '请登录后查看活动签到管理',
        confirmText: '去登录',
        cancelText: '返回',
        success: (result) => result.confirm
          ? wx.navigateTo({ url: '/pages/auth/login' })
          : wx.navigateBack()
      });
      return;
    }
    if (!activityId) {
      wx.showToast({ title: '活动信息无效', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 800);
      return;
    }
    const statusBarHeight = getApp().globalData.statusBarHeight || 0;
    this.setData({
      activityId,
      statusBarHeight,
      navBarHeight: statusBarHeight + 44
    });
    this.loadOverview(true);
  },

  async loadOverview(reset = false) {
    if (this.data.initialLoading && !reset) return;
    if (!reset && !this.data.hasMore) return;
    const nextPage = reset ? 0 : this.data.page + 1;
    this.setData(reset
      ? { initialLoading: true, hasError: false }
      : { loadingMore: true });

    try {
      const result = await checkinAPI.getManagementOverview(this.data.activityId, {
        status: this.data.filter,
        page: nextPage,
        size: 20
      });
      if (result.code !== 0 || !result.data) throw new Error(result.message || '签到信息加载失败');

      const overview = result.data;
      overview.startTimeText = formatActivityTime(overview.startTime);
      const pageData = overview.participants || {};
      const content = Array.isArray(pageData.content) ? pageData.content : [];
      const participantRows = content.map((item) => {
        const hasCheckin = Boolean(item.checkinTime);
        const outOfRange = hasCheckin && item.isValid === false;
        const hasDistance = item.distance !== null && item.distance !== undefined && Number.isFinite(Number(item.distance));
        const name = item.registrationName || item.userNickname || '未填写姓名';
        return {
          ...item,
          name,
          avatar: fixImageUrl(item.userAvatar || ''),
          visibleFields: Array.isArray(item.visibleFields)
            ? item.visibleFields
              .filter((field) => field && String(field.label || '').trim() && String(field.value || '').trim())
              .map((field) => ({
                id: String(field.id || field.label),
                label: String(field.label).trim(),
                value: String(field.value).trim()
              }))
            : [],
          initial: getNameInitial(name),
          avatarColor: getAvatarColor(name),
          hasCheckin,
          outOfRange,
          timeText: formatClock(item.checkinTime),
          distanceText: hasDistance ? formatDistance(Number(item.distance)) : '',
          statusText: !hasCheckin ? '未记录签到' : (outOfRange ? '位置需核实' : '已签到'),
          statusClass: !hasCheckin ? 'unchecked' : (outOfRange ? 'review' : 'checked'),
          lateText: hasCheckin && item.isLate ? '迟到' : '',
          locationText: !hasCheckin
            ? (this.isActivityEnded(overview.endTime, overview.activityStatus) ? '未记录到签到，建议核实是否到场' : '活动结束后可核实是否到场')
            : (outOfRange
              ? (hasDistance
                ? `距活动地点约${formatDistance(Number(item.distance))}，超过${overview.checkinRadius || 0}米范围`
                : '签到位置超出范围，具体距离未记录')
              : (overview.locationVerificationConfigured === true && item.isValid === true && hasDistance
                ? `距活动地点约${formatDistance(Number(item.distance))}`
                : '未进行距离核验'))
        };
      });
      const allRows = reset ? participantRows : this.data.participants.concat(participantRows);
      const activityEnded = this.isActivityEnded(overview.endTime, overview.activityStatus);

      this.setData({
        activity: overview,
        participants: allRows,
        page: nextPage,
        hasMore: typeof pageData.hasNext === 'boolean'
          ? pageData.hasNext
          : Number(pageData.number || 0) + 1 < Number(pageData.totalPages || 0),
        activityEnded,
        filters: [
          { key: 'all', label: '全部', count: overview.approvedCount || 0 },
          { key: 'unchecked', label: '未记录签到', count: overview.uncheckedCount || 0 },
          { key: 'late', label: '迟到', count: overview.lateCount || 0 },
          { key: 'out_of_range', label: '位置异常', count: overview.outOfRangeCount || 0 }
        ],
        hasError: false
      });
    } catch (error) {
      console.error('加载签到管理信息失败:', error);
      this.setData({ hasError: true });
      if (reset && !this.data.participants.length) {
        wx.showToast({ title: error.message || '加载失败，请重试', icon: 'none' });
      }
    } finally {
      this.setData({ initialLoading: false, loadingMore: false, refreshing: false });
      wx.stopPullDownRefresh();
    }
  },

  isActivityEnded(endTime, status) {
    if (status === '已结束' || status === 'finished') return true;
    const end = parseDate(endTime);
    return Boolean(end && end.getTime() < Date.now());
  },

  switchFilter(event) {
    const filter = event.currentTarget.dataset.filter;
    if (!filter || filter === this.data.filter) return;
    this.setData({ filter, participants: [], page: 0, hasMore: true, initialLoading: false });
    this.loadOverview(true);
  },

  onRefresh() {
    this.setData({ refreshing: true });
    this.loadOverview(true);
  },

  onLoadMore() {
    if (!this.data.initialLoading && !this.data.loadingMore && this.data.hasMore) {
      this.loadOverview(false);
    }
  },

  retry() {
    this.loadOverview(true);
  },

  onAvatarError(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0) return;
    this.setData({ [`participants[${index}].avatar`]: '' });
  },

  goBack() {
    if (getCurrentPages().length > 1) wx.navigateBack({ delta: 1 });
    else wx.redirectTo({ url: `/pages/management/index?id=${this.data.activityId}` });
  }
});
