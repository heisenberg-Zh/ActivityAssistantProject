// pages/messages/index.js
const { messageAPI } = require('../../utils/api.js');
const { readPages } = require('../../utils/page-data.js');
const app = getApp();

Page({
  data: {
    filters: [
      { key: 'all', name: '全部', active: true },
      { key: 'activity', name: '活动', active: false },
      { key: 'signup', name: '报名', active: false },
      { key: 'manager', name: '管理', active: false },
      { key: 'system', name: '系统', active: false }
    ],
    activeFilter: 'all',
    allMessages: [],
    messages: [],
    isLoggedIn: false, unreadCount: 0, loading: false, error: ''
  },

  onShow() {
    return this.checkAndLoadData();
  },

  /**
   * 检查登录状态并加载数据
   */
  checkAndLoadData() {
    const isLoggedIn = app.checkLoginStatus();
    this.setData({ isLoggedIn });

    if (!isLoggedIn) {
      this._messagesGeneration = (this._messagesGeneration || 0) + 1;
      wx.hideLoading();
      this._owner = '';
      wx.removeTabBarBadge({ index:3 });
      this.setData({
        allMessages: [], unreadCount:0, error:'', loading:false,
        messages: []
      });
    } else {
      // 已登录：加载消息数据
      return this.loadMessages();
    }
  },

  // 加载消息列表（从后端API获取）
  async loadMessages() {
    const generation = (this._messagesGeneration || 0) + 1;
    this._messagesGeneration = generation;
    const currentUserId = app.globalData.currentUserId || '';
    if (this._owner !== currentUserId) {
      this._owner = currentUserId;
      this.setData({ allMessages: [], messages: [], unreadCount:0, activeFilter:'all' });
      this.setData({ filters:this.data.filters.map(item => ({ ...item, active:item.key==='all' })) });
    }
    const active = () => generation === this._messagesGeneration && this.isCurrent();
    this.setData({ loading:true, error:'' });
    try {
      const rows = await readPages(page => messageAPI.getMyMessages(page), active);
      if (!active()) return;
      this.data.allMessages = rows.map(item => this.formatMessage(item));
      this.setData({ loading:false });
      this.updateMessages(this.data.activeFilter);
    } catch (err) {
      if (!active()) return;
      this.setData({ loading:false, error:this.data.allMessages.length ?
        '消息更新失败，以下为上次加载的内容。' : '消息加载失败' });
    }
  },

  isCurrent() {
    return app.checkLoginStatus() && this._owner === app.globalData.currentUserId;
  },

  // 格式化消息为页面所需的格式
  formatMessage(notif) {
    const normalizeBoolean = (value) => {
      if (value === true) return true;
      if (value === false) return false;
      if (value === null || value === undefined) return false;
      const raw = String(value).trim().toLowerCase();
      if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true;
      if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false;
      return false;
    };

    const CATEGORY = {
      system: { key: 'system', name: '系统通知' },
      activity: { key: 'activity', name: '活动通知' },
      signup: { key: 'signup', name: '报名通知' },
      manager: { key: 'manager', name: '管理通知' }
    };

    let category = CATEGORY.system.key;
    let categoryName = CATEGORY.system.name;

    let iconPath = '/images/ui-icons-mini/refresh-v2/activity-reminder-gold.png';
    let iconBg = '#fff4d8';
    let iconColor = '#2563eb';
    let subTag = '';

    // 根据消息类型设置样式
    if (notif.type === 'publish_success') {
      category = CATEGORY.system.key;
      categoryName = CATEGORY.system.name;
      iconPath = '/images/ui-icons-mini/refresh-v2/check-green.png';
      iconBg = '#e7f6ed';
      iconColor = '#047857';
      subTag = '发布成功';
    } else if (notif.type === 'publish_failed') {
      category = CATEGORY.system.key;
      categoryName = CATEGORY.system.name;
      iconPath = '/images/ui-icons-mini/refresh-v2/alert-gold.png';
      iconBg = '#fff4d8';
      iconColor = '#B91C1C';
      subTag = '发布失败';
    } else if (notif.type && notif.type.startsWith('signup_')) {
      category = CATEGORY.signup.key;
      categoryName = CATEGORY.signup.name;
      iconPath = '/images/ui-icons-mini/refresh-v2/registration-review-blue.png';
      iconBg = '#e8f2ff';
      iconColor = '#2563eb';

      if (notif.type === 'signup_approved') {
        iconPath = '/images/ui-icons-mini/refresh-v2/check-green.png';
        iconBg = '#e7f6ed';
        iconColor = '#047857';
        subTag = '审核通过';
      } else if (notif.type === 'signup_rejected') {
        iconPath = '/images/ui-icons-mini/refresh-v2/alert-gold.png';
        iconBg = '#fff4d8';
        iconColor = '#B91C1C';
        subTag = '审核未通过';
      } else {
        subTag = '报名通知';
      }
    } else if (notif.type && notif.type.startsWith('manager_')) {
      category = CATEGORY.manager.key;
      categoryName = CATEGORY.manager.name;
      iconPath = '/images/ui-icons-mini/refresh-v2/admin-blue.png';
      iconBg = '#e8f2ff';
      iconColor = '#b45309';

      if (notif.type === 'manager_signup_closed') subTag = '报名截止';
      else if (notif.type && notif.type.startsWith('manager_pending_review_')) subTag = '待审核提醒';
      else if (notif.type === 'manager_activity_started') subTag = '活动已开始';
      else subTag = '管理提醒';
    } else if (notif.type === 'activity_reminder' || (notif.type && notif.type.startsWith('activity_'))) {
      category = CATEGORY.activity.key;
      categoryName = CATEGORY.activity.name;
      iconPath = '/images/ui-icons-mini/refresh-v2/calendar-green.png';
      iconBg = '#e7f6ed';
      iconColor = '#047857';

      if (notif.type === 'activity_updated') subTag = '信息更新';
      else if (notif.type === 'activity_upcoming') subTag = '即将开始';
      else if (notif.type === 'activity_started') subTag = '已开始';
      else if (notif.type === 'activity_ended') subTag = '已结束';
      else subTag = '活动提醒';
    } else if (notif.type === 'system') {
      category = CATEGORY.system.key;
      categoryName = CATEGORY.system.name;
      iconPath = '/images/ui-icons-mini/refresh-v2/activity-reminder-gold.png';
      iconBg = '#fff4d8';
      iconColor = '#2563eb';
      subTag = '系统通知';
    }

    const isRead = normalizeBoolean(notif.isRead);
    return {
      id: notif.id,
      title: notif.title,
      time: this.formatTime(notif.createdAt),
      content: notif.content,
      category,
      categoryName,
      iconPath,
      iconBg,
      iconColor,
      subTag,
      isRead,
      expanded: false,
      activityId: notif.activityId
    };
  },

  // 格式化时间
  formatTime(isoString) {
    if (!isoString) return '';
    const [date, time = ''] = String(isoString).replace(' ', 'T').split('T');
    const today = new Date(Date.now() + 28800000).toISOString().slice(0,10);
    const yesterday = new Date(Date.now() - 57600000).toISOString().slice(0,10);
    if (date === today) return time.slice(0,5);
    if (date === yesterday) return '昨天 ' + time.slice(0,5);
    return date.slice(date.slice(0,4) === today.slice(0,4) ? 5 : 0);
  },

  onFilterTap(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeFilter) {
      return;
    }
    this.updateMessages(key);
  },

  updateMessages(activeKey) {
    const messages = this.data.allMessages.filter(item => activeKey === 'all' || item.category === activeKey);
    const filters = this.data.filters.map(filter => Object.assign({}, filter, { active: filter.key === activeKey }));
    this._visible = 30;
    this.setData({ messages:messages.slice(0,30), filters, activeFilter:activeKey });
    this.updateUnreadBadge();
  },

  goBack() {
    const pages = getCurrentPages();

    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      // 没有上一页，跳转到"我的"页面
      wx.switchTab({ url: '/pages/profile/index' });
    }
  },

  onReachBottom() {
    this._visible = (this._visible || 30) + 30;
    this.renderMessages();
  },

  renderMessages() {
    const key = this.data.activeFilter;
    const messages = this.data.allMessages.filter(m => key === 'all' || m.category === key);
    this.setData({ messages: messages.slice(0,this._visible || 30) });
  },

  // 点击消息卡片：展开/收起；首次点击未读时标记已读（不跳转）
  async onMessageTap(e) {
    const { id } = e.currentTarget.dataset;
    if (!this.isCurrent() || this.data.loading || this._markingAll) return;
    const generation = this._messagesGeneration;
    if (!id) {
      console.error('消息ID不存在');
      return;
    }

    const target = this.data.allMessages.find(m => m && m.id === id);
    if (!target || target.marking) return;
    const wasExpanded = !!target.expanded;
    const wasRead = !!(target && target.isRead);

    this.updateMessageState(id, { expanded: !wasExpanded, marking: !wasRead });

    if (wasRead) {
      return;
    }

    try {
      // 调用后端API标记消息为已读
      const result = await messageAPI.markAsRead(id);
      if (!this.isCurrent() || generation !== this._messagesGeneration) return;
      if (result.code === 0) {
        this.updateMessageState(id, { isRead: true });
      } else {
        wx.showToast({
          title: result.message || '操作失败',
          icon: 'none',
          duration: 1500
        });
      }
    } catch (error) {
      console.error('标记已读失败:', error);
      wx.showToast({
        title: '操作失败，请稍后重试',
        icon: 'none',
        duration: 1500
      });
    } finally {
      if (this.isCurrent() && generation === this._messagesGeneration) this.updateMessageState(id, { marking:false });
    }
  },

  updateMessageState(id, patch) {
    const allMessages = (this.data.allMessages || []).map(m => {
      if (!m || m.id !== id) return m;
      return Object.assign({}, m, patch);
    });

    this.data.allMessages = allMessages;
    this.renderMessages();
    this.updateUnreadBadge();
  },

  updateUnreadBadge() {
    const unreadCount = (this.data.allMessages || []).filter(m => m && !m.isRead).length;
    this.setData({ unreadCount });
    if (unreadCount > 0) {
      wx.setTabBarBadge({
        index: 3,
        text: unreadCount > 99 ? '99+' : String(unreadCount)
      });
    } else {
      wx.removeTabBarBadge({ index: 3 });
    }
  },

  onViewActivityTap(e) {
    const { activityId } = e.currentTarget.dataset;
    if (!activityId || !this.isCurrent()) return;
    this.onMessageTap(e);
    try {
      const { markActivityRead } = require('../../utils/activity-read.js');
      markActivityRead(activityId);
    } catch (e) {}
    wx.navigateTo({ url: `/pages/activities/detail?id=${activityId}` });
  },

  // 全部标记为已读
  async markAllRead() {
    // 游客模式下不允许操作
    if (!this.data.isLoggedIn) {
      this.showLoginGuide();
      return;
    }

    // 检查是否有未读消息
    const unreadMessages = this.data.allMessages.filter(m => !m.isRead);

    if (unreadMessages.length === 0) {
      wx.showToast({
        title: '暂无未读消息',
        icon: 'none',
        duration: 2000
      });
      return;
    }

    if (!this.isCurrent() || this._markingAll || this.data.loading) return;
    const generation = this._messagesGeneration;
    wx.showModal({
      title: '全部标记为已读？',
      content: '所有分类的 ' + unreadMessages.length + ' 条未读消息都将标为已读。',
      confirmText: '确定',
      cancelText: '取消',
      success: async (res) => {
        if (res.confirm && generation === this._messagesGeneration && this.isCurrent() && !this._markingAll) {
          this._markingAll = true;
          try {
            wx.showLoading({ title: '处理中...' });

            // 调用后端API批量标记已读
            const result = await messageAPI.markAllAsRead();

            wx.hideLoading();
            if (!this.isCurrent() || generation !== this._messagesGeneration) return;
            if (result.code === 0) {
              this.data.allMessages = this.data.allMessages.map(m => ({ ...m, isRead:true }));
              this.updateMessages(this.data.activeFilter);

              wx.showToast({
                title: '全部已读',
                icon: 'success',
                duration: 1500
              });
            } else {
              wx.showToast({
                title: result.message || '操作失败',
                icon: 'none',
                duration: 1500
              });
            }
          } catch (error) {
            wx.hideLoading();
            console.error('批量标记已读失败:', error);
            wx.showToast({
              title: '操作失败，请稍后重试',
              icon: 'none',
              duration: 1500
            });
          } finally {
            this._markingAll = false;
          }
        }
      }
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
