// pages/activities/list.js
const { activityAPI, registrationAPI, adminAPI } = require('../../utils/api.js');
const { card, compareSchedule } = require('../../utils/activity-card.js');
const { activityTiming } = require('../../utils/activity-display.js');
const { readPages } = require('../../utils/page-data.js');
const { hasRegistrationSummary, legacyRegistrations } = require('../../utils/registration-state.js');
const { getReadMap, markActivityRead, isActivityRead } = require('../../utils/activity-read.js');
const app = getApp();

const TYPE_FILTER_OPTIONS = [
  { key: 'all', name: '全部' },
  { key: '聚会', name: '聚会' },
  { key: '培训', name: '培训' },
  { key: '户外', name: '户外' },
  { key: '运动', name: '运动' },
  { key: '其他', name: '其他' }
];

const STATUS_FILTER_OPTIONS_USER = [
  { key: 'all', name: '全部' },
  { key: '报名中', name: '报名中' },
  { key: '即将开始', name: '即将开始' },
  { key: '进行中', name: '进行中' },
  { key: '已结束', name: '已结束' }
];

const STATUS_FILTER_OPTIONS_ADMIN = [
  { key: 'all', name: '全部' },
  { key: '报名中', name: '报名中' },
  { key: '即将开始', name: '即将开始' },
  { key: '进行中', name: '进行中' },
  { key: '已结束', name: '已结束' },
  { key: '已取消', name: '已取消' }
];

const buildFilters = (options, activeKey) => options.map(opt => ({
  ...opt,
  active: opt.key === activeKey
}));

Page({
  data: {
    needsLogin: false,
    isSystemAdmin: false,
    keyword: '',

    statusFilters: buildFilters(STATUS_FILTER_OPTIONS_USER, 'all'),
    typeFilters: buildFilters(TYPE_FILTER_OPTIONS, 'all'),
    activeStatus: 'all',
    activeType: 'all',

    list: [],
    filtered: [],
    loading: true,

    // 系统管理员分页加载（普通用户不使用）
    adminPage: 0,
    adminSize: 50,
    adminHasMore: true,
    adminLoadingMore: false
  },

  onHide() { this._refreshOnShow = true; },

  async onShow() {
    const isLoggedIn = app.checkLoginStatus();
    if (!isLoggedIn) {
      this.setNeedsLogin();
      return;
    }

    const currentUserId = app.globalData.currentUserId || '';
    if (this._refreshOnShow || this.data.needsLogin || this._loadedUserId !== currentUserId) {
      this._refreshOnShow = false;
      await this.initAndLoad({ resetAdminPaging: true });
      return;
    }

    this.refreshReadFlags();
  },

  async onPullDownRefresh() {
    await this.initAndLoad({ resetAdminPaging: true });
    wx.stopPullDownRefresh();
  },

  async onReachBottom() {
    if (this.data.filtered.length < this._matches?.length) {
      this.setData({ filtered: this._matches.slice(0, this.data.filtered.length + 30) });
      return;
    }
    if (!this.data.isSystemAdmin || this.data.loading) return;
    if (!this.data.adminHasMore || this.data.adminLoadingMore) return;
    await this.loadSystemAdminActivities({ append: true });
  },

  setNeedsLogin() {
    this._sessionGeneration = (this._sessionGeneration || 0) + 1;
    this._loadedUserId = '';
    this._matches = [];
    this._sources = {};
    wx.hideLoading();
    this.setData({
      needsLogin: true,
      isSystemAdmin: false,
      keyword: '',
      activeStatus: 'all',
      activeType: 'all',
      statusFilters: buildFilters(STATUS_FILTER_OPTIONS_USER, 'all'),
      typeFilters: buildFilters(TYPE_FILTER_OPTIONS, 'all'),
      loading: false,
      list: [],
      filtered: [],
      adminPage: 0,
      adminHasMore: true,
      adminLoadingMore: false
    });
  },

  async initAndLoad({ resetAdminPaging = false } = {}) {
    const isLoggedIn = app.checkLoginStatus();
    if (!isLoggedIn) {
      this.setNeedsLogin();
      return;
    }

    const generation = (this._sessionGeneration || 0) + 1;
    this._sessionGeneration = generation;
    const currentUserId = app.globalData.currentUserId || '';
    if (currentUserId !== this._loadedUserId) this.resetForAccount();
    this._loadedUserId = currentUserId;
    this.setData({ needsLogin: false, loading: true, error: '' });

    let isSystemAdmin = false;
    try {
      const adminRes = await adminAPI.me();
      isSystemAdmin = !!(adminRes && adminRes.code === 0 && adminRes.data && adminRes.data.systemAdmin === true);
    } catch (e) {
      isSystemAdmin = false;
    }

    if (generation !== this._sessionGeneration || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== currentUserId) return;

    const statusOptions = isSystemAdmin ? STATUS_FILTER_OPTIONS_ADMIN : STATUS_FILTER_OPTIONS_USER;

    const activeStatus = statusOptions.some(o => o.key === this.data.activeStatus) ? this.data.activeStatus : 'all';
    const activeType = TYPE_FILTER_OPTIONS.some(o => o.key === this.data.activeType) ? this.data.activeType : 'all';

    const nextData = {
      isSystemAdmin,
      activeStatus,
      activeType,
      statusFilters: buildFilters(statusOptions, activeStatus),
      typeFilters: buildFilters(TYPE_FILTER_OPTIONS, activeType)
    };

    if (resetAdminPaging) {
      nextData.adminPage = 0;
      nextData.adminHasMore = true;
      nextData.adminLoadingMore = false;
    }

    if (isSystemAdmin !== this.data.isSystemAdmin) {
      this._sources = {};
      this._matches = [];
      Object.assign(nextData, { list: [], filtered: [] });
    }
    this.setData(nextData);

    if (isSystemAdmin) {
      await this.loadSystemAdminActivities({ append: false, generation, currentUserId });
    } else {
      await this.loadUserActivities(generation, currentUserId);
    }
  },

  resetForAccount() {
    this._sources = {};
    this._matches = [];
    this.setData({ list: [], filtered: [], keyword: '', activeStatus: 'all', activeType: 'all' });
  },

  async loadUserActivities(generation = this._sessionGeneration, currentUserId = app.globalData.currentUserId || '') {
    const active = () => generation === this._sessionGeneration && app.checkLoginStatus() &&
      currentUserId === app.globalData.currentUserId;
    try {
      const sort = { sortBy: 'startTime', sortDirection: 'desc' };
      const results = await Promise.allSettled([
        readPages(page => activityAPI.getList({ ...sort, ...page, isPublic: true }), active),
        readPages(page => activityAPI.getRelatedPrivateActivities({ ...sort, ...page }), active)
      ]);
      if (!active()) return;
      const missing = [];
      const [publicActivities, relatedPrivateActivities] = results.map((result,i) => {
        if (result.status === 'fulfilled') return result.value;
        missing.push(i ? '关联活动' : '公开活动');
        return this._sources?.[i] || [];
      });
      const relatedPrivateIds = new Set((relatedPrivateActivities || []).map(a => a && a.id).filter(Boolean));

      const regByActivityId = await legacyRegistrations(registrationAPI, publicActivities.concat(relatedPrivateActivities));

      const activityMap = new Map();
      const upsert = (activity, extras = {}) => {
        if (!activity || !activity.id) return;
        const prev = activityMap.get(activity.id) || {};
        activityMap.set(activity.id, { ...prev, ...activity, ...extras });
      };

      (publicActivities || []).forEach(a => upsert(a, { __sourcePublic: true }));
      (relatedPrivateActivities || []).forEach(a => upsert(a, { __sourceRelatedPrivate: true }));

      const mergedActivities = Array.from(activityMap.values());
      const readMap = getReadMap();

      const enriched = mergedActivities.map((activity) => {
        const rawReg = hasRegistrationSummary(activity) ? activity.myRegistration : regByActivityId.get(String(activity.id));
        const myReg = rawReg && (rawReg.status === 'approved' || rawReg.status === 'pending') ? rawReg : null;

        const presentation = card(activity, rawReg);
        const read = isActivityRead(activity.id, readMap);

        const isOrganizer = !!currentUserId && (activity.organizerId === currentUserId || activity.isOrganizer === true);
        const isAdmin = activity.isAdmin === true;
        const isRegistrant = !!myReg;
        const isRelatedPrivateSource = relatedPrivateIds.has(activity.id) || activity.__sourceRelatedPrivate === true;
        const isPrivate = activity.isPublic === false;

        const isRelated = isOrganizer || isAdmin || isRegistrant || (isPrivate && isRelatedPrivateSource);

        let relationTag = '';
        if (isOrganizer) relationTag = '我创建';
        else if (isAdmin) relationTag = '我管理';
        else if (isRegistrant) relationTag = '我参加';

        const privacyTag = isPrivate ? '私密' : '';

        return {
          ...presentation, desc: (activity.desc || '').slice(0, 140),
          relationTag, privacyTag, isRead: read, isRelated,
          stale: (isPrivate ? results[1] : results[0]).status !== 'fulfilled'
        };
      }).filter((item) => {
        // 普通用户：不展示草稿/待发布/已取消
        if (item.status === '草稿' || item.status === '待发布' || item.status === '已取消') return false;

        // 私密活动：无关不展示（兜底保护）
        if (item.isPublic === false && !item.isRelated) return false;

        // 已结束：仅展示与我相关
        if (item.status === '已结束' && !item.isRelated) return false;

        return true;
      }).sort(compareSchedule);

      if (generation !== this._sessionGeneration || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== (currentUserId || '')) return;

      this._sources = [publicActivities, relatedPrivateActivities];
      this.data.list = enriched;
      this.setData({ loading: false, error: missing.length ? missing.join('、') + '未能刷新' : '' });

      this.applyCurrentFilters();
    } catch (err) {
      console.error('加载活动数据失败:', err);
      if (generation !== this._sessionGeneration || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== (currentUserId || '')) return;
      if (err && err.type === 'SESSION_CHANGED') return;
      this.setData({ loading: false, error: '活动加载失败，请重试' });
    }
  },

  async loadSystemAdminActivities({ append, generation = this._sessionGeneration, currentUserId = app.globalData.currentUserId || '' }) {
    try {
      if (append) {
        this.setData({ adminLoadingMore: true });
      } else {
        this.setData({ loading: true, adminPage: 0, adminHasMore: true });
        wx.showLoading({ title: '加载中...' });
      }

      const nextPage = append ? this.data.adminPage + 1 : 0;
      const readMap = getReadMap();

      const res = await adminAPI.listActivities({
        page: nextPage,
        size: this.data.adminSize,
        sortBy: 'startTime',
        sortDirection: 'desc'
      });

      if (!res || res.code !== 0) {
        throw new Error(res?.message || '获取活动列表失败');
      }

      if (generation !== this._sessionGeneration || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== (currentUserId || '')) return;

      const pageData = res.data || {};
      const content = pageData.content || pageData || [];
      const totalPages = pageData.totalPages;
      const hasMore = typeof totalPages === 'number'
        ? nextPage + 1 < totalPages
        : (Array.isArray(content) && content.length >= this.data.adminSize);

      const existingMap = new Map((append ? this.data.list : []).map(a => [a.id, a]));

      (content || []).forEach((activity) => {
        if (!activity || !activity.id) return;

        const row = card(activity);
        if (['草稿','待发布'].includes(row.status)) return;
        existingMap.set(activity.id, {
          ...row, desc: (activity.desc || '').slice(0,140), isRead: isActivityRead(activity.id, readMap),
          privacyTag: activity.isPublic === false ? '私密' : ''
        });
      });

      this.data.list = Array.from(existingMap.values());
      this.setData({
        error: '',
        loading: false,
        adminPage: nextPage,
        adminHasMore: hasMore,
        adminLoadingMore: false
      });

      this.applyCurrentFilters(append ? this.data.filtered.length + 30 : 30);
      wx.hideLoading();
    } catch (err) {
      wx.hideLoading();
      console.error('加载系统活动数据失败:', err);
      if (generation !== this._sessionGeneration || !app.checkLoginStatus() || (app.globalData.currentUserId || '') !== currentUserId) return;
      if (err && err.type === 'SESSION_CHANGED') return;
      wx.showToast({
        title: err.message || '加载失败，请稍后重试',
        icon: 'none',
        duration: 2000
      });
      this.setData({ loading: false, adminLoadingMore: false, error: '活动加载失败，请重试' });
    }
  },

  onSearchInput(e) {
    const keyword = (e.detail.value || '').trim();
    this.setData({ keyword });
    this.applyCurrentFilters();
  },

  onStatusTap(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeStatus) return;
    const statusOptions = this.data.isSystemAdmin ? STATUS_FILTER_OPTIONS_ADMIN : STATUS_FILTER_OPTIONS_USER;
    this.setData({
      activeStatus: key,
      statusFilters: buildFilters(statusOptions, key)
    });
    this.applyCurrentFilters();
  },

  onTypeTap(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeType) return;
    this.setData({
      activeType: key,
      typeFilters: buildFilters(TYPE_FILTER_OPTIONS, key)
    });
    this.applyCurrentFilters();
  },

  applyCurrentFilters(limit = 30) {
    const kw = (this.data.keyword || '').toLowerCase();
    const activeStatus = this.data.activeStatus;
    const activeType = this.data.activeType;

    const filtered = (this.data.list || []).filter((item) => {
      const title = (item.title || '').toLowerCase();
      const place = (item.place || '').toLowerCase();
      const matchKeyword = !kw || title.includes(kw) || place.includes(kw) ||
        String(item.displayId).toLowerCase().includes(kw.replace(/^#/, '')) || String(item.id).toLowerCase().includes(kw);
      if (!matchKeyword) return false;

      const matchStatus = activeStatus === 'all' || item.status === activeStatus ||
        (activeStatus === '报名中' && item.status === '已满员');
      if (!matchStatus) return false;

      const matchType = activeType === 'all' || item.type === activeType ||
        (activeType === '其他' && !TYPE_FILTER_OPTIONS.some(t => t.key === item.type));
      if (!matchType) return false;

      return true;
    });

    this._matches = filtered;
    this.setData({ filtered: filtered.slice(0, limit), hasFilter: !!kw || activeStatus !== 'all' || activeType !== 'all' });
  },

  refreshReadFlags() {
    const readMap = getReadMap();
    this.data.list.forEach(item => { item.isRead = isActivityRead(item.id, readMap); });
    this.setData({ filtered: this._matches?.slice(0, this.data.filtered.length) || [] });
  },

  clearFilters() {
    this.setData({ keyword: '', activeStatus: 'all', activeType: 'all',
      typeFilters: buildFilters(TYPE_FILTER_OPTIONS, 'all'),
      statusFilters: buildFilters(this.data.isSystemAdmin ? STATUS_FILTER_OPTIONS_ADMIN : STATUS_FILTER_OPTIONS_USER, 'all') });
    this.applyCurrentFilters();
  },

  goLogin() {
    wx.navigateTo({ url: '/pages/auth/login' });
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/index' });
  },

  goDetail(e) {
    const id = e.currentTarget.dataset.id;
    markActivityRead(id);
    this.refreshReadFlags();
    wx.navigateTo({ url: `/pages/activities/detail?id=${id}` });
  },

  goRegister(e) {
    const id = e.currentTarget.dataset.id;
    const action = e.currentTarget.dataset.action;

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

    const item = this.data.filtered.find(row => row.id === id);
    if (!item || item.stale) return this.goDetail(e);
    if (action === 'checkin') {
      if (!activityTiming(item).canCheckin || item.buttonAction !== 'checkin') return this.goDetail(e);
      markActivityRead(id);
      return wx.navigateTo({ url: '/pkg-biz/checkin/index?id=' + encodeURIComponent(id) });
    }
    if (action === 'register' && !activityTiming(item).canRegister) return this.goDetail(e);

    if (action === 'register' || action === 'viewRegistration') {
      markActivityRead(id);
      this.refreshReadFlags();
      wx.navigateTo({ url: `/pkg-biz/registration/index?id=${id}` });
      return;
    }
  },

  goBack() {
    if (getCurrentPages().length > 1) {
      wx.navigateBack({ delta: 1 });
    }
  }
});
