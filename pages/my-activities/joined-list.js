const { readPages, joinedActivities } = require('../../utils/page-data.js');
const { registrationAPI, activityAPI } = require('../../utils/api.js');
const { parseDate } = require('../../utils/date-helper.js');
const { calculateActivityStatus } = require('../../utils/formatter.js');
const app = getApp();

Page({
  data: {
    activities: [],
    loading: true
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onShow() {
    this.loadActivities();
  },

  /**
   * 加载已参加的活动列表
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

      const registrations = await readPages(page => registrationAPI.getMyRegistrations({ ...page, status:'approved' }), active);
      const entries = await joinedActivities(registrations.filter(r => r.status === 'approved'), new Map(), activityAPI, active);
      if (!active()) return;
      const joinedActivitiesList = [];
      for (const { reg:registration, activity } of entries) {
        if (!activity) continue;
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

        joinedActivitiesList.push({
              id: activity.id,
              title: activity.title,
          date: activity.date || activity.startTime?.slice(0,10),
              status: dynamicStatus,  // 使用动态计算的中文状态
              statusClass: statusClass,
              registrationId: registration.id,
              registeredAt: registration.createdAt || registration.registeredAt
            });
      }

      // 按报名时间倒序排列
      joinedActivitiesList.sort((a,b) => {
        return parseDate(b.registeredAt) - parseDate(a.registeredAt);
      });

      this.setData({
        activities:joinedActivitiesList,
        loading: false
      });

      wx.hideLoading();
      if (entries.some(entry => entry.failed)) wx.showToast({ title:'部分活动加载失败', icon:'none' });
    } catch (err) {
      if (!active()) return;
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
   * 跳转到活动列表页
   */
  goToActivityList() {
    wx.switchTab({
      url: '/pages/activities/list'
    });
  }
});
