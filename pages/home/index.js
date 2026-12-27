// pages/home/index.js
const { activityAPI, registrationAPI, appConfigAPI } = require('../../utils/api.js');
const { activityTiming, activityTimeLabel } = require('../../utils/activity-display.js');
const { getActivityImage } = require('../../utils/default-images.js');
const { getCreateActivityAccess } = require('../../utils/create-activity-access.js');
const { hasRegistrationSummary, legacyRegistrations } = require('../../utils/registration-state.js');
const app = getApp();

// 状态到CSS类名的映射
const STATUS_CLASS_MAP = {
  '报名中': 'registering',
  '进行中': 'ongoing',
  '已结束': 'ended',
  '已取消': 'cancelled',
  '已满员': 'full'
};

// 获取状态对应的CSS类名
const getStatusClass = (status) => {
  return STATUS_CLASS_MAP[status] || '';
};

// 判断活动是否应该在首页显示
// 规则：已取消的活动不显示；当天结束的活动仍显示，跨天后才不显示
const shouldShowInHome = (activity) => {
  // 已取消的活动不显示
  if (['已取消', '草稿', '待发布'].includes(activity.status)) {
    return false;
  }

  // 如果不是"已结束"状态，直接显示
  if (activity.status !== '已结束') {
    return true;
  }

  // 如果是"已结束"状态，检查是否是当天结束
  if (!activity.endTime) {
    return false;  // 没有结束时间，不显示
  }

  try {
    // 解析结束时间
    let endTimeStr = activity.endTime;
    if (endTimeStr.includes(' ') && !endTimeStr.includes('T')) {
      endTimeStr = endTimeStr.replace(' ', 'T');
    }
    endTimeStr = endTimeStr.replace(/\.\d+/, '');
    const endTime = new Date(endTimeStr);

    // 获取今天的日期（去掉时间部分）
    const today = new Date();
    const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    // 获取活动结束日期（去掉时间部分）
    const endDate = new Date(endTime.getFullYear(), endTime.getMonth(), endTime.getDate());

    // 如果结束日期 >= 今天，显示（包括当天结束的活动）
    // 如果结束日期 < 今天（已经过了结束日期），不显示
    return endDate >= todayDate;
  } catch (err) {
    console.error('解析活动结束时间失败:', err);
    return false;  // 解析失败，不显示
  }
};

function getHomeButtonState(activity, registration, timing, uncertain) {
  if (timing.status === '已结束') {
    return { buttonText: '查看详情', buttonStyle: 'btn--secondary', buttonAction: 'viewDetail' };
  }
  if (registration && registration.status === 'pending') {
    return { buttonText: '待审核', buttonStyle: 'btn--pending', buttonAction: 'viewDetail' };
  }
  if (registration && registration.status === 'approved') {
    const checked = registration.checkinTime || ['checked', 'late'].includes(registration.checkinStatus);
    if (timing.canCheckin && !checked) {
      return { buttonText: '去签到', buttonStyle: 'btn--primary', buttonAction: 'checkin' };
    }
    return { buttonText: checked && activity.needCheckin !== false ? '已签到' : '已报名',
      buttonStyle: 'btn--registered', buttonAction: 'viewDetail' };
  }
  if (uncertain) return { buttonText: '查看详情', buttonStyle: 'btn--secondary', buttonAction: 'viewDetail' };
  return {
    buttonText: timing.registerButtonText,
    buttonStyle: timing.canRegister ? 'btn--primary' : 'btn--disabled',
    buttonAction: timing.canRegister ? 'register' : 'viewDetail'
  };
}

const filterActivities = (list, category) =>
  category === 'all' ? list : list.filter(item => item.type === category);

Page({
  data: {
    categories: [
      { name: '全部', key: 'all', active: true },
      { name: '聚会', key: '聚会', active: false },
      { name: '培训', key: '培训', active: false },
      { name: '户外', key: '户外', active: false },
      { name: '运动', key: '运动', active: false },
      { name: '其他', key: '其他', active: false }
    ],
    list: [],
    activeCategory: 'all',
    loadError: '',
    partialError: '',
    hasHistory: false,
    enrichedActivities: [],
    loading: true,
    canCreateActivity: false,
    showProfileCompletionDialog: false,
    profileCompletionTitle: '',
    profileCompletionDescription: '',
    profileCompletionActionText: ''
  },

  // 每次显示页面时刷新数据
  async onShow() {
    const isLoggedIn = app.checkLoginStatus();
    const currentUserId = isLoggedIn ? (app.globalData.currentUserId || '') : '';
    if (this._lastSessionUserId !== undefined && this._lastSessionUserId !== currentUserId) {
      this._activityLoadGeneration = (this._activityLoadGeneration || 0) + 1;
      this.setData({ list: [], enrichedActivities: [], loading: true, loadError: '', partialError: '', hasHistory: false });
    }
    await this.refreshCreateActivityAccess();
    activityAPI.consumeActivityListDirty && activityAPI.consumeActivityListDirty();
    await this.loadActivities();
    this.maybePromptProfileCompletion();
  },

  async refreshCreateActivityAccess() {
    if (!app.checkLoginStatus || !app.checkLoginStatus()) {
      try {
        const configRes = await appConfigAPI.getCreateActivityConfig();
        const adminOnly = !!(
          configRes
          && configRes.code === 0
          && configRes.data
          && configRes.data.createActivityAdminOnly === true
        );
        this.setData({ canCreateActivity: !adminOnly });
      } catch (err) {
        console.warn('加载创建活动开关失败:', err);
        this.setData({ canCreateActivity: false });
      }
      return;
    }

    const access = await getCreateActivityAccess();
    this.setData({
      canCreateActivity: !!access.canCreate || access.adminOnly === false
    });
  },

  // 下拉刷新
  async onPullDownRefresh() {
    activityAPI.clearActivityCaches && activityAPI.clearActivityCaches();
    await this.loadActivities();
    wx.stopPullDownRefresh();
  },

  // 加载活动数据
  async loadActivities() {
    const generation = (this._activityLoadGeneration || 0) + 1;
    this._activityLoadGeneration = generation;
    try {
      this.setData({ loading: true, loadError: '', partialError: '' });
      let privateFailed = false;
      let registrationFailed = false;

      // 检查登录状态
      const isLoggedIn = app.checkLoginStatus();
      const currentUserId = isLoggedIn ? (app.globalData.currentUserId || null) : null;

      // 1. 请求公开活动列表
      const publicActivitiesResult = await activityAPI.getList({
        status: 'published',
        isPublic: true,
        page: 0,
        size: 50,
        sort: 'startTime,asc'
      });

      // 检查API响应
      if (publicActivitiesResult.code !== 0) {
        throw new Error(publicActivitiesResult.message || '获取活动列表失败');
      }

      // 获取公开活动列表
      let activities = publicActivitiesResult.data.content || publicActivitiesResult.data || [];

      // 仅合并当前账号有权查看的私密活动。
      if (isLoggedIn && currentUserId) {
        try {
          const relatedPrivateResult = await activityAPI.getRelatedPrivateActivities({
            page: 0,
            size: 100,
            status: 'published',
            sortBy: 'startTime',
            sortDirection: 'asc'
          });

          if (relatedPrivateResult.code === 0) {
            const myPrivateActivities = relatedPrivateResult.data.content || relatedPrivateResult.data || [];

            // 合并公开活动和私密活动，并去重（使用Map以id为key）
            const activityMap = new Map();

            // 先添加公开活动
            activities.forEach(activity => {
              activityMap.set(activity.id, activity);
            });

            // 再添加私密活动（如果有重复ID会覆盖，但实际上不会有重复因为私密活动不在公开列表）
            myPrivateActivities.forEach(activity => {
              activityMap.set(activity.id, activity);
            });

            // 转换回数组
            activities = Array.from(activityMap.values());

          } else {
            privateFailed = true;
          }
        } catch (err) {
          privateFailed = true;
        }
      }

      let legacy = new Map();
      let hasHistory = false;
      if (currentUserId) {
        try {
          legacy = await legacyRegistrations(registrationAPI, activities);
          if (!activities.length) {
            const history = await registrationAPI.getMyRegistrations({ page: 0, size: 1, status: 'approved' });
            hasHistory = history.code === 0 && (history.data.content || history.data).length > 0;
          }
        } catch (_) {
          registrationFailed = true;
        }
      }

      // 为活动列表添加已报名状态，并动态计算状态
      const enrichedActivities = activities.map(activity => {
        // 新版按场返回本人摘要，旧服务沿用原报名列表。
        const raw = isLoggedIn && (hasRegistrationSummary(activity)
          ? activity.myRegistration : legacy.get(String(activity.id)));
        const myReg = raw && ['approved', 'pending'].includes(raw.status) ? raw : null;
        const timing = activityTiming(activity);
        const { buttonText, buttonStyle, buttonAction } = getHomeButtonState(activity, myReg, timing, registrationFailed);
        const calculatedStatus = timing.status;
        const imageUrl = getActivityImage(activity.image, activity.type);

        return {
          ...activity,
          displayTime: activityTimeLabel(activity),
          progress: timing.progress,
          registrationStatus: raw ? raw.status : null,
          status: calculatedStatus,
          statusClass: getStatusClass(calculatedStatus), // 添加状态CSS类名
          imageUrl,  // 添加图片URL（自定义或默认）
          buttonText,
          buttonStyle,
          buttonAction
        };
      });

      // 首页只显示有效活动：过滤掉"已取消"和已过期的"已结束"活动
      // 当天结束的活动仍然显示，跨天后才不显示
      const validActivities = enrichedActivities.filter(shouldShowInHome)
        .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')));

      const stillLoggedIn = app.checkLoginStatus();
      const stillCurrentUserId = stillLoggedIn ? (app.globalData.currentUserId || '') : '';
      if (generation !== this._activityLoadGeneration) return;
      if (stillLoggedIn !== isLoggedIn || stillCurrentUserId !== (currentUserId || '')) {
        this.setData({ list: [], enrichedActivities: [], loading: false });
        return;
      }

      this.setData({
        list: filterActivities(validActivities, this.data.activeCategory),
        partialError: privateFailed || registrationFailed ? '部分活动或报名状态未能加载' : '',
        hasHistory: hasHistory || enrichedActivities.some(a => a.status === '已结束'
          && (a.organizerId === currentUserId || a.registrationStatus === 'approved')),
        enrichedActivities: validActivities,
        loading: false
      });
      this._lastSessionUserId = currentUserId || '';

    } catch (err) {
      if (generation !== this._activityLoadGeneration) return;
      if (err && err.type === 'SESSION_CHANGED') {
        this.setData({ list: [], enrichedActivities: [], loading: false });
        return;
      }
      console.error('加载活动数据失败:', err);
      this.setData({ loading: false, loadError: '活动加载失败，请检查网络后重试' });
    }
  },

  onCategoryTap(e) {
    const key = e.currentTarget.dataset.key;
    const categories = this.data.categories.map(item => Object.assign({}, item, { active: item.key === key }));
    this.setData({ categories, activeCategory: key, list: filterActivities(this.data.enrichedActivities, key) });
  },

  goHistory() {
    if (!app.checkLoginStatus()) return this.goMyActivities();
    wx.navigateTo({ url: '/pages/my-activities/index?tab=ended' });
  },

  browseActivities() {
    wx.switchTab({ url: '/pages/activities/list' });
  },

  async goCreateActivity() {
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '创建活动需要登录后才能使用，是否前往登录？',
        confirmText: '去登录',
        cancelText: '暂不',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) {
            wx.navigateTo({ url: '/pages/auth/login' });
          }
        }
      });
      return;
    }

    wx.showLoading({ title: '请稍候', mask: true });
    const access = await getCreateActivityAccess();
    wx.hideLoading();

    if (access.canCreate) {
      wx.navigateTo({ url: '/pkg-biz/create/index' });
      return;
    }

    wx.showModal({
      title: '暂无法创建活动',
      content: access.message || '暂时无法校验创建权限，请稍后再试',
      showCancel: false,
      confirmText: '我知道了',
      confirmColor: '#3b82f6'
    });
  },

  goMyActivities() {
    // 检查是否已登录
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '查看我的活动需要登录后才能使用，是否前往登录？',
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
      return;
    }
    wx.navigateTo({ url: '/pages/my-activities/index' });
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/activities/detail?id=${id}` });
  },

  goRegister(e) {
    // 【优先级1】先检查登录状态
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '报名活动需要登录后才能操作，是否前往登录？',
        confirmText: '去登录',
        cancelText: '暂不',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) {
            wx.navigateTo({ url: '/pages/auth/login' });
          }
        }
      });
      return;
    }

    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pkg-biz/registration/index?id=${id}` });
  },

  onCardButtonTap(e) {
    const id = e.currentTarget.dataset.id;
    const action = e.currentTarget.dataset.action;
    if (!id || !action) return;

    if (action === 'viewDetail') return this.goDetail(e);
    if (action === 'checkin') {
      const item = this.data.list.find(activity => String(activity.id) === String(id));
      if (!app.checkLoginStatus() || !item || !activityTiming(item).canCheckin) return this.goDetail(e);
      wx.navigateTo({ url: '/pkg-biz/checkin/index?id=' + encodeURIComponent(id) });
      return;
    }
    if (action === 'register') this.goRegister(e);
  },

  getProfileCompletionPromptKey(userId) {
    return `profile_completion_prompted_${userId || 'unknown'}`;
  },

  isDefaultNickname(nickname) {
    if (!nickname) return true;
    const trimmed = String(nickname).trim();
    if (!trimmed) return true;
    return /^用户[a-zA-Z0-9]{6}$/.test(trimmed);
  },

  isDefaultOrInvalidAvatar(avatar) {
    const val = String(avatar || '').trim();
    if (!val) return true;
    return val === '/default_avatar.png';
  },

  isSystemAvatar(avatar) {
    return /\/system-avatars\/avatar_\d{3}\.jpg(?:[?#]|$)/i.test(String(avatar || '').trim());
  },

  getCachedUserBasics() {
    const userId = app.globalData.currentUserId || wx.getStorageSync('currentUserId') || '';

    const globalUserInfo = app.globalData.userInfo || {};
    const storedUserInfo = wx.getStorageSync('userInfo') || {};

    const nickname = globalUserInfo.nickName || globalUserInfo.nickname || storedUserInfo.nickName || storedUserInfo.nickname || '';
    const avatar = globalUserInfo.avatarUrl || globalUserInfo.avatar || storedUserInfo.avatarUrl || storedUserInfo.avatar || '';
    const avatarSource = globalUserInfo.avatarSource || storedUserInfo.avatarSource || '';
    const avatarNoticePending = globalUserInfo.avatarNoticePending === true || storedUserInfo.avatarNoticePending === true;

    return { userId, nickname, avatar, avatarSource, avatarNoticePending };
  },

  maybePromptProfileCompletion() {
    try {
      if (!app.checkLoginStatus || !app.checkLoginStatus()) return;
      if (this.data.showProfileCompletionDialog) return;

      const { userId, nickname, avatar, avatarSource, avatarNoticePending } = this.getCachedUserBasics();
      if (!userId) return;
      // 存量用户的头像升级提示由个人中心处理，避免同一账号收到两种引导。
      if (avatarNoticePending) return;

      const promptKey = this.getProfileCompletionPromptKey(userId);
      const prompted = wx.getStorageSync(promptKey);
      if (prompted === true || prompted === 'true') return;

      const isNewUserAvatarPrompt = avatarSource === 'SYSTEM'
        && this.isDefaultNickname(nickname)
        && this.isSystemAvatar(avatar);
      const needPrompt = isNewUserAvatarPrompt || this.isDefaultOrInvalidAvatar(avatar);
      if (!needPrompt) return;

      this.setData({
        showProfileCompletionDialog: true,
        profileCompletionTitle: isNewUserAvatarPrompt ? '已为您分配系统头像' : '完善您的头像',
        profileCompletionDescription: isNewUserAvatarPrompt
          ? '您可以继续使用，也可以现在更换：从系统头像中挑选、使用微信头像，或上传自己的图片。之后也可以在个人中心修改。'
          : '您可以从系统头像中挑选、使用微信头像，或上传自己的图片。之后也可以在个人中心修改。',
        profileCompletionActionText: isNewUserAvatarPrompt ? '更换头像' : '设置头像'
      });
    } catch (e) {
      // 不阻断首页
    }
  },

  markProfileCompletionPrompted() {
    const { userId } = this.getCachedUserBasics();
    if (!userId) return;
    wx.setStorageSync(this.getProfileCompletionPromptKey(userId), true);
  },

  goManualProfileEdit() {
    this.markProfileCompletionPrompted();
    this.setData({ showProfileCompletionDialog: false });
    wx.navigateTo({ url: '/pkg-user/profile-edit/index' });
  },

  skipProfileCompletion() {
    this.markProfileCompletionPrompted();
    this.setData({ showProfileCompletionDialog: false });
  },

  onShareAppMessage() {
    return { title: '活动记鹿', path: '/pages/home/index' };
  }
});
