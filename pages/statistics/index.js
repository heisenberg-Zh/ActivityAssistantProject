// pages/statistics/index.js
const { statisticsAPI } = require('../../utils/api.js');
const { getCreateActivityAccess } = require('../../utils/create-activity-access.js');
const app = getApp();
const STAT_ICON_BASE = '/images/ui-icons-mini/refresh-v2/';

Page({
  data: {
    ranges: [
      { key: 'week', label: '本周', active: false },
      { key: 'month', label: '本月', active: false },
      { key: 'year', label: '本年', active: true },
      { key: 'all', label: '全部', active: false }
    ],
    currentRange: 'year',
    joinedStats: [],
    createdStats: [],
    loading: true,
    loadError: false,
    isLoggedIn: false,
    canCreateActivity: false,
    canViewCreatedDetail: false
  },

  /**
   * 生命周期函数--监听页面显示
   */
  onShow() {
    // 每次显示页面时检查登录状态并加载数据
    this.checkAndLoadData();
  },

  /**
   * 检查登录状态并加载数据
   */
  async checkAndLoadData() {
    const isLoggedIn = app.checkLoginStatus();
    const user = app.globalData.currentUserId || '';
    if (user !== this.owner) {
      this.owner = user;
      this.setData({ joinedStats: [], createdStats: [] });
    }
    this.setData({ isLoggedIn });

    if (!isLoggedIn) {
      this._statisticsRequestId = (this._statisticsRequestId || 0) + 1;
      // 游客模式：显示游客提示，不加载数据
      console.log('👤 游客模式：统计页面显示游客状态');
      this.setData({
        loading: false,
        joinedStats: [],
        createdStats: [],
        canCreateActivity: false,
        canViewCreatedDetail: false
      });
    } else {
      // 已登录：加载统计数据
      await this.loadStatistics();
    }
  },

  /**
   * 加载指定周期的统计数据
   */
  async loadStatistics(period = this.data.currentRange) {
    const requestId = (this._statisticsRequestId || 0) + 1;
    this._statisticsRequestId = requestId;
    const currentUserId = app.globalData.currentUserId || '';
    try {
      this.setData({ loading: true });

      const response = await statisticsAPI.getMyStatistics(period);
      if (requestId !== this._statisticsRequestId || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== currentUserId) return;

      if (response?.code === 0 && response.data) {
        const data = response.data;

        // 计算签到率格式
        const checkinRateValue = data.checkinRate == null ? '—' : Number(data.checkinRate) + '%';

        // 设置已参加活动的统计数据
        const joinedStats = [
          {
            label: '报名通过数',
            value: data.participatedActivities || 0,
            icon: `${STAT_ICON_BASE}calendar-blue.png`
          },
          {
            label: '签到次数',
            value: data.totalCheckins || 0,
            icon: `${STAT_ICON_BASE}check-green.png`
          },
          {
            label: '签到率',
            value: checkinRateValue,
            icon: `${STAT_ICON_BASE}trend-gold.png`
          },
          {
            label: '迟到次数',
            value: data.lateCount || 0,
            icon: `${STAT_ICON_BASE}clock-clay.png`
          }
        ];

        // 设置已创建活动的统计数据
        // 防御性处理：当创建活动数为0时，其他统计项显示空白
        const hasCreatedActivities = (data.createdActivities || 0) > 0;
        const createdStats = [
          {
            label: '创建活动数',
            value: data.createdActivities || 0,
            icon: `${STAT_ICON_BASE}flag-blue.png`
          },
          {
            label: '报名通过人次',
            value: hasCreatedActivities ? (data.totalRegistrations || 0) : '',
            icon: `${STAT_ICON_BASE}users-green.png`
          },
          {
            label: '无效签到',
            value: hasCreatedActivities ? (data.invalidCheckinCount || 0) : '',
            icon: `${STAT_ICON_BASE}alert-gold.png`
          },
          {
            label: '获得评价数',
            value: hasCreatedActivities ? (data.totalReviews || 0) : '',
            icon: `${STAT_ICON_BASE}star-clay.png`
          }
        ];

        let canCreateActivity = false;
        try {
          const access = await getCreateActivityAccess();
          canCreateActivity = !!access.canCreate || access.adminOnly === false;
        } catch (accessErr) {
          console.warn('加载创建活动权限失败:', accessErr);
        }

        if (requestId !== this._statisticsRequestId || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== currentUserId) return;

        this.setData({
          joinedStats,
          createdStats,
          currentRange: period,
          ranges: this.data.ranges.map(item => ({ ...item, active: item.key === period })),
          loadError: false,
          canCreateActivity,
          canViewCreatedDetail: hasCreatedActivities || canCreateActivity,
          loading: false
        });
      } else {
        throw new Error('数据格式错误');
      }
    } catch (error) {
      if (requestId !== this._statisticsRequestId || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== currentUserId) return;
      if (error && error.type === 'SESSION_CHANGED') return;
      console.error('加载统计数据失败:', error);
      this.setData({ loading: false, loadError: true });

      wx.showToast({
        title: '加载统计数据失败',
        icon: 'none',
        duration: 2000
      });
    }
  },

  /**
   * 时间筛选器点击事件
   */
  onRangeTap(e) {
    // 游客模式下不允许操作
    if (!this.data.isLoggedIn) {
      this.showLoginGuide();
      return;
    }

    const key = e.currentTarget.dataset.key;
    if (key === this.data.currentRange && !this.data.loadError) return;
    this.loadStatistics(key);
  },

  retryStatistics() {
    if (!this.data.loading) this.loadStatistics(this.data.currentRange);
  },

  /**
   * 跳转到已参加活动列表
   */
  goToJoinedList() {
    if (!this.data.isLoggedIn) {
      this.showLoginGuide();
      return;
    }
    wx.navigateTo({
      url: '/pages/my-activities/joined-list'
    });
  },

  /**
   * 跳转到已参加活动统计详情
   */
  goToJoinedDetail() {
    if (!this.data.isLoggedIn) {
      this.showLoginGuide();
      return;
    }
    wx.navigateTo({
      url: '/pkg-stats/joined-detail/index?period=' + this.data.currentRange
    });
  },

  /**
   * 跳转到已创建活动列表
   */
  goToCreatedList() {
    if (!this.data.isLoggedIn) {
      this.showLoginGuide();
      return;
    }
    wx.navigateTo({
      url: '/pages/my-activities/created-list'
    });
  },

  /**
   * 跳转到已创建活动统计详情
   */
  goToCreatedDetail() {
    if (!this.data.isLoggedIn) {
      this.showLoginGuide();
      return;
    }

    if (!this.data.canViewCreatedDetail) {
      wx.showModal({
        title: '暂不可用',
        content: '当前仅系统管理员可创建活动，暂无可查看的创建统计详情。',
        showCancel: false
      });
      return;
    }

    wx.navigateTo({
      url: '/pkg-stats/created-detail/index?period=' + this.data.currentRange
    });
  },

  /**
   * 显示登录引导
   */
  showLoginGuide() {
    wx.showModal({
      title: '需要登录',
      content: '该功能需要登录后才能使用，是否前往登录？',
      confirmText: '去登录',
      cancelText: '暂不',
      confirmColor: '#3b82f6',
      success: (res) => {
        if (res.confirm) {
          wx.navigateTo({
            url: '/pages/auth/login'
          });
        }
      }
    });
  },

  /**
   * 游客点击登录按钮
   */
  goLogin() {
    wx.navigateTo({
      url: '/pages/auth/login'
    });
  }
});
