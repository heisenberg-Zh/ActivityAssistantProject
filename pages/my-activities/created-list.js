const { readPages } = require('../../utils/page-data.js');
const { activityAPI } = require('../../utils/api.js');
const { parseDate } = require('../../utils/date-helper.js');
const { calculateActivityStatus } = require('../../utils/formatter.js');
const { getCreateActivityAccess } = require('../../utils/create-activity-access.js');
const app = getApp();

Page({
  data: {
    activities: [],
    loading: true,
    canCreateActivity: false
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onShow() {
    this.refreshCreateActivityAccess();
    this.loadActivities();
  },

  async refreshCreateActivityAccess() {
    const access = await getCreateActivityAccess();
    this.setData({
      canCreateActivity: !!access.canCreate || access.adminOnly === false
    });
  },

  /**
   * 加载已创建的活动列表
   */
  async loadActivities() {
    const owner = app.globalData.currentUserId;
    const generation = this._generation = (this._generation || 0) + 1;
    const active = () => generation === this._generation && owner === app.globalData.currentUserId && app.checkLoginStatus();
    if (owner !== this._owner || !active()) this.setData({ activities:[], loading:false });
    if (!active()) return;
    this._owner = owner;
    try {
      this.setData({ loading: true });
      wx.showLoading({ title: '加载中...' });

      const createdActivities = await readPages(page => activityAPI.getMyActivities(page), active);
      if (!active()) return;

      // 处理活动数据
      const processedActivities = createdActivities.map(activity => {
        // 动态计算活动状态（根据时间）
        const dynamicStatus = calculateActivityStatus(activity);

        // 处理状态样式类
        let statusClass = 'ended';
        if (dynamicStatus === '进行中') {
          statusClass = 'ongoing';
        } else if (dynamicStatus === '即将开始') {
          statusClass = 'upcoming';
        } else if (dynamicStatus === '报名中') {
          statusClass = 'upcoming';
        }

        return {
          id: activity.id,
          title: activity.title,
          date: activity.date,
          status: dynamicStatus,  // 使用动态计算的中文状态
          statusClass: statusClass,
          createdAt: activity.createdAt
        };
      });

      // 按创建时间倒序排列
      processedActivities.sort((a, b) => {
        return parseDate(b.createdAt) - parseDate(a.createdAt);
      });

      this.setData({
        activities: processedActivities,
        loading: false
      });

      wx.hideLoading();
    } catch (err) {
      if (!active()) return;
      console.error('加载活动列表失败:', err);
      wx.hideLoading();
      wx.showToast({
        title: err.message || '加载失败',
        icon: 'none',
        duration: 2000
      });
      this.setData({ loading: false });
    }
  },

  /**
   * 跳转到创建活动页
   */
  async goToCreateActivity() {
    const access = await getCreateActivityAccess();
    if (!access.canCreate) {
      wx.showModal({
        title: '暂无法创建活动',
        content: access.message || '暂时无法校验创建权限，请稍后再试',
        showCancel: false
      });
      return;
    }

    wx.navigateTo({
      url: '/pkg-biz/create/index'
    });
  }
});
