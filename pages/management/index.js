// pages/management/index.js
const { activityAPI, registrationAPI, reviewAPI, administratorAPI, activityRecapAPI } = require('../../utils/api.js');
const { checkManagementPermission } = require('../../utils/activity-management-helper.js');
const { calculateActivityStatus } = require('../../utils/formatter.js');
const app = getApp();

Page({
  data: {
    activityId: '',
    activity: null,
    hasPermission: false,
    stopOnly: false,
    role: '', // 'creator' 或 'admin'
    administrators: [],
    loading: true,
    // 系统信息
    statusBarHeight: 0,
    navBarHeight: 0,
    scrollHeight: 0,

    // 评价统计（仅已结束活动显示）
    reviewStatistics: null,  // { totalReviews, averageRating, ratingDistribution }

    // 人员列表弹窗
    showUserListModal: false,
    modalTitle: '',
    userList: [],
    userListType: '', // 'total', 'approved', 'pending', 'administrators'

    // 功能菜单
    menuItems: [
      {
        id: 'edit',
        icon: '/images/ui-icons-mini/refresh-v2/management-edit-blue.png',
        iconBg: '#eaf2ff',
        title: '编辑活动',
        desc: '修改活动基本信息',
        path: '/pkg-biz/create/index',
        availableWhen: ['进行中', '即将开始', '报名中'] // 已结束的活动不可编辑
      },
      {
        id: 'registrations',
        icon: '/images/ui-icons-mini/refresh-v2/management-registration-teal.png',
        iconBg: '#eaf5f5',
        title: '报名管理',
        desc: '查看和管理报名用户',
        path: '/pages/management/registrations'
      },
      {
        id: 'checkins',
        icon: '/images/ui-icons-mini/refresh-v2/location-orange.png',
        iconBg: '#fff4e5',
        title: '签到管理',
        desc: '查看报名人员签到与位置核验状态',
        path: '/pages/management/checkins/index',
        requiresCheckin: true
      },
      {
        id: 'lists',
        icon: '/images/ui-icons-mini/refresh-v2/management-lists-slate.png',
        iconBg: '#f0f3f5',
        title: '名单管理',
        desc: '管理活动报名黑白名单',
        availableWhen: ['进行中', '即将开始', '报名中'] // 已结束的活动不需要黑名单
      },
      {
        id: 'administrators',
        icon: '/images/ui-icons-mini/refresh-v2/management-admin-violet.png',
        iconBg: '#f0edff',
        title: '管理员管理',
        desc: '添加或移除活动管理员',
        path: '/pages/management/administrators',
        creatorOnly: true // 仅创建者可见
      },
      {
        id: 'reviews',
        icon: '/images/ui-icons-mini/refresh-v2/star-gold.png',
        iconBg: '#fff5de',
        title: '评价管理',
        desc: '查看和管理活动评价',
        path: '/pages/management/reviews',
        availableWhen: ['已结束'] // 仅已结束的活动显示
      }
    ],
    visibleMenuItems: []
  },

  getVisibleMenuItems(activity, role, access = {}) {
    const admin = role === 'admin';
    const visibleItems = [];
    for (const item of this.data.menuItems) {
      if (item.requiresCheckin && activity.needCheckin === false) continue;
      if (item.creatorOnly && admin) continue;
      if (item.id === 'reviews' && activity.status !== '已结束') continue;
      if (item.id === 'edit' && admin) {
        if (access.editNotes) {
          visibleItems.push({ ...item, id: 'notes', title: '说明与集合指引', availableWhen: null, desc: '仅修改本场文字说明' });
          visibleItems.push({ ...item, id: 'schedule', title: '时间与地点', availableWhen: null,
            locked: !access.schedule, desc: !access.scheduleOpen ? '当前活动已锁定' : access.schedule ? '已授权' : '未授权' });
        }
        continue;
      }
      if (item.id === 'lists' && access.scoped) {
        visibleItems.push({ ...item, title: '黑白名单', availableWhen: null, locked: !access.lists,
          desc: access.lists ? '管理本场报名规则' : '未授权' });
      } else visibleItems.push(item);
    }
    return visibleItems.map((item, index) => ({
      ...item,
      centerInLastRow: visibleItems.length % 2 === 1 && index === visibleItems.length - 1
    }));
  },

  onLoad(query) {
    // ========== 【重要】登录前置检查 ==========
    // 管理活动需要登录，避免用户进入页面后才发现无权限
    const token = wx.getStorageSync('token');
    if (!token || token.trim().length === 0) {
      console.warn('用户未登录，无法管理活动');
      wx.showModal({
        title: '需要登录',
        content: '管理活动需要登录，请先登录后再试',
        confirmText: '去登录',
        cancelText: '返回',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) {
            // 直接跳转到登录页面
            wx.navigateTo({
              url: '/pages/auth/login'
            });
          } else {
            wx.navigateBack();
          }
        },
        fail: () => {
          wx.navigateBack();
        }
      });
      return; // 中止页面加载
    }
    // ========== 登录检查结束 ==========

    // 获取状态栏高度和系统信息
    const statusBarHeight = app.globalData.statusBarHeight || 0;
    const navBarHeight = statusBarHeight + 44;

    // 计算滚动区域高度 = 窗口高度 - 导航栏高度
    const windowInfo = wx.getWindowInfo();
    const scrollHeight = windowInfo.windowHeight - navBarHeight;

    this.setData({
      statusBarHeight,
      navBarHeight,
      scrollHeight
    });

    const activityId = query.id;
    if (!activityId) {
      wx.showToast({ title: '活动ID不能为空', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 1500);
      return;
    }

    this.setData({ activityId });
    return this.loadActivityData();
  },

  onHide() { this._refresh = true; },
  onShow() {
    if (!this._refresh || !this.data.activityId) return;
    this._refresh = false;
    this.setData({ visibleMenuItems: [], showUserListModal: false, userList: [], hasPermission: false });
    return this.loadActivityData();
  },

  // 加载活动数据
  async loadActivityData() {
    try {
      wx.showLoading({ title: '加载中...' });

      const { activityId } = this.data;

      // 【修复】获取当前用户ID，避免使用默认值
      let currentUserId = app.globalData.currentUserId;

      // 【关键修复】如果 currentUserId 为空或为默认测试值，尝试从存储中读取
      if (!currentUserId || currentUserId === 'u1') {
        console.warn('⚠️ app.globalData.currentUserId 无效，尝试从存储读取');

        // 尝试从本地存储读取
        try {
          const { getSecureStorage } = require('../../utils/security.js');
          currentUserId = getSecureStorage('currentUserId');
        } catch (err) {
          currentUserId = wx.getStorageSync('currentUserId');
        }

        // 如果还是读取不到，检查 token 是否存在
        if (!currentUserId) {
          const token = wx.getStorageSync('token');
          if (!token) {
            wx.hideLoading();
            wx.showModal({
              title: '未登录',
              content: '请先登录后再管理活动',
              confirmText: '去登录',
              showCancel: false,
              success: () => {
                wx.navigateTo({ url: '/pages/auth/login' });
              }
            });
            return;
          }

          // 有 token 但没有 currentUserId，说明数据不一致
          console.error('❌ 数据异常：存在token但currentUserId为空');
          wx.hideLoading();
          wx.showModal({
            title: '数据异常',
            content: '登录信息不完整，请重新登录',
            confirmText: '去登录',
            showCancel: false,
            success: () => {
              // 清除异常数据
              app.clearUserInfo();
              wx.navigateTo({ url: '/pages/auth/login' });
            }
          });
          return;
        }

        // 更新全局数据
        app.globalData.currentUserId = currentUserId;
      }

      // 从后端API获取活动详情
      const [detailResult, overview] = await Promise.all([
        activityAPI.getDetail(activityId), administratorAPI.getAccess(activityId).catch(() => null)
      ]);
      const access = overview?.code === 0 ? overview.data : {};

      if (detailResult.code !== 0) {
        throw new Error(detailResult.message || '获取活动详情失败');
      }

      const activity = detailResult.data;

      if (!activity) {
        wx.hideLoading();
        wx.showToast({ title: '活动不存在', icon: 'none' });
        setTimeout(() => wx.navigateBack(), 1500);
        return;
      }

      const permission = access?.scoped ? {
        role: access.owner ? 'creator' : 'admin', hasPermission: true
      } : checkManagementPermission(activity, currentUserId);
      if (!permission.hasPermission) {
        wx.hideLoading();

        wx.showModal({
          title: '无管理权限',
          content: '当前账号已没有本场管理权限。',
          showCancel: false,
          success: () => {
            wx.navigateBack();
          }
        });
        return;
      }

      // 获取活动的报名记录
      const registrationsResult = await registrationAPI.getByActivity(activityId, {
        page: 0,
        size: 1000 // 获取所有报名记录
      });

      const allRegistrations = registrationsResult.code === 0
        ? (registrationsResult.data.content || registrationsResult.data || [])
        : [];

      // 统计数据
      const totalRegistrations = allRegistrations.length;
      const approvedCount = allRegistrations.filter(r => r.status === 'approved').length;
      const pendingCount = allRegistrations.filter(r => r.status === 'pending').length;

      // 获取管理员列表（如果有）
      const administrators = activity.administrators || [];

      // 【关键修复】动态计算活动状态
      const enrichedActivity = {
        ...activity,
        status: calculateActivityStatus(activity)  // 动态计算活动状态
      };
      const visibleMenuItems = this.getVisibleMenuItems(enrichedActivity, permission.role, access);

      // 如果活动已结束，加载评价统计数据
      let reviewStatistics = null;
      if (enrichedActivity.status === '已结束') {
        try {
          const reviewStatsResult = await reviewAPI.getStatistics(activityId);
          if (reviewStatsResult.code === 0) {
            reviewStatistics = reviewStatsResult.data;
          }
        } catch (reviewErr) {
          console.warn('获取评价统计失败');
          // 不影响主流程，继续执行
        }
      }

      this.setData({
        activity: enrichedActivity,
        visibleMenuItems, scoped: !!access.scoped, stopOnly: !!access.stopOnly,
        hasPermission: true,
        role: permission.role,
        administrators,
        totalRegistrations,
        approvedCount,
        pendingCount,
        reviewStatistics,
        loading: false
      });

      wx.hideLoading();
    } catch (err) {
      wx.hideLoading();
      console.error('加载活动数据失败');
      wx.showToast({
        title: err.message || '加载失败',
        icon: 'none',
        duration: 2000
      });
      setTimeout(() => wx.navigateBack(), 2000);
    }
  },

  // 只有已发布但当前不能编辑的历史回顾需要单独保留停止入口。
  stopLegacyRecap() {
    const { activityId, hasPermission, stopOnly } = this.data;
    if (!hasPermission || !stopOnly) return;
    wx.showModal({
      title: '停止旧回顾的发布？',
      content: '停止后原链接将失效。',
      confirmText: '停止发布',
      success: async res => {
        if (!res.confirm || !this.data.hasPermission || !this.data.stopOnly || activityId !== this.data.activityId) return;
        try {
          const result = await activityRecapAPI.stop(activityId);
          if (result.code !== 0) throw new Error(result.message);
          this.setData({ stopOnly: false });
          await this.loadActivityData();
        } catch (err) {
          wx.showToast({ title: err.message || '停止发布失败', icon: 'none' });
        }
      }
    });
  },

  // 菜单项点击
  onMenuItemTap(e) {
    const { id, path, creatorOnly, availableWhen } = e.currentTarget.dataset;
    const { activityId, role, activity } = this.data;
    const menu = this.data.visibleMenuItems.find(item => item.id === id);
    if (!menu || !this.data.hasPermission) return;
    if (menu.locked) {
      wx.showToast({ title: menu.desc === '未授权' ? '请先联系发起人授权' : menu.desc, icon: 'none' });
      return;
    }
    if (id === 'notes' || id === 'schedule') return wx.navigateTo({
      url: `/pages/management/activity-edit?id=${encodeURIComponent(activityId)}&type=${id}`
    });
    // 检查是否仅创建者可访问
    if (creatorOnly && role !== 'creator') {
      wx.showToast({ title: '仅创建者可访问此功能', icon: 'none' });
      return;
    }

    // 检查活动状态限制
    if (availableWhen && !availableWhen.includes(activity.status)) {
      wx.showModal({
        title: '功能限制',
        content: `此功能仅在活动状态为"${availableWhen.join('、')}"时可用。\n\n当前活动状态：${activity.status}`,
        showCancel: false,
        confirmText: '我知道了'
      });
      return;
    }

    // 名单管理先选择类型，再进入现有的名单页面
    if (id === 'lists') {
      wx.showActionSheet({
        itemList: ['黑名单管理', '白名单管理'],
        itemColor: '#3b82f6',
        success: (result) => {
          const listPath = result.tapIndex === 0
            ? '/pages/management/blacklist'
            : '/pages/management/whitelist';
          wx.navigateTo({ url: `${listPath}?id=${activityId}` });
        }
      });
      return;
    }

    // 跳转到对应页面
    let url = `${path}?id=${activityId}`;

    // 编辑活动需要额外参数
    if (id === 'edit') {
      url += '&mode=edit';
    }

    wx.navigateTo({ url });
  },

  // 返回
  goBack() {
    const pages = getCurrentPages();

    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      // 没有上一页，跳转到活动列表
      wx.switchTab({ url: '/pages/activities/list' });
    }
  },

  // 打开人员列表弹窗
  async openUserListModal(e) {
    const type = e.currentTarget.dataset.type;
    const { activityId } = this.data;

    let title = '';
    let userList = [];

    try {
      wx.showLoading({ title: '加载中...' });

      // 获取报名记录
      const registrationsResult = await registrationAPI.getByActivity(activityId, {
        page: 0,
        size: 1000
      });

      const allRegistrations = registrationsResult.code === 0
        ? (registrationsResult.data.content || registrationsResult.data || [])
        : [];

      switch (type) {
        case 'total':
          title = '全部报名人员';
          userList = allRegistrations.map(r => ({
            id: r.userId,
            name: r.name || r.userId,
            status: r.status
          }));
          break;
        case 'approved':
          title = '已通过人员';
          userList = allRegistrations
            .filter(r => r.status === 'approved')
            .map(r => ({
              id: r.userId,
              name: r.name || r.userId,
              status: r.status
            }));
          break;
        case 'pending':
          title = '待审核人员';
          userList = allRegistrations
            .filter(r => r.status === 'pending')
            .map(r => ({
              id: r.userId,
              name: r.name || r.userId,
              status: r.status
            }));
          break;
        case 'administrators':
          title = '管理员列表';
          userList = this.data.administrators.map(admin => ({
            id: admin.userId,
            name: admin.name || admin.userId,
            role: admin.userId === this.data.activity.organizerId ? '创建者' : '管理员'
          }));
          break;
      }

      this.setData({
        showUserListModal: true,
        modalTitle: title,
        userList,
        userListType: type
      });

      wx.hideLoading();
    } catch (err) {
      wx.hideLoading();
      console.error('加载人员列表失败');
      wx.showToast({
        title: '加载失败',
        icon: 'none'
      });
    }
  },

  // 关闭人员列表弹窗
  closeUserListModal() {
    this.setData({
      showUserListModal: false,
      modalTitle: '',
      userList: [],
      userListType: ''
    });
  }
});
