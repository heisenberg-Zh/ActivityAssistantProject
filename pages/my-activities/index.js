// pages/my-activities/index.js
const { activityAPI, registrationAPI, reviewAPI } = require('../../utils/api.js');
const { activityTiming } = require('../../utils/activity-display.js');
const { card, compareSchedule } = require('../../utils/activity-card.js');
const { getActivityImage } = require('../../utils/default-images.js');
const { forAccount } = require('../../utils/activity-drafts.js');
const { readPages, joinedActivities } = require('../../utils/page-data.js');
const { getCreateActivityAccess, getDeniedMessage } = require('../../utils/create-activity-access.js');
const app = getApp();

const PAGE_SIZE = 30;
const quietRequest = { showError: false };

// 时间校准值由逻辑层持有，返回时仅这些值更新无需重绘列表。
function sameCards(next, previous) {
  if (next.length !== previous.length) return false;
  const visible = (key, value) => key === 'serverTime' || key === 'receivedAt' ? undefined : value;
  return next.every((item, index) => item.id === previous[index].id &&
    JSON.stringify(item, visible) === JSON.stringify(previous[index], visible));
}

const ROLE_OPTIONS = [
  { key: 'all', name: '全部' },
  { key: 'created', name: '我创建' },
  { key: 'managed', name: '我管理' },
  { key: 'joined', name: '我参加' },
  { key: 'draft', name: '草稿' }
];

const STATUS_OPTIONS_ALL = [
  { key: 'all', name: '全部' },
  { key: '待发布', name: '待发布' },
  { key: '报名中', name: '报名中' },
  { key: '即将开始', name: '即将开始' },
  { key: '进行中', name: '进行中' },
  { key: '已结束', name: '已结束' }
];

const STATUS_OPTIONS_CREATED_MANAGED = STATUS_OPTIONS_ALL.concat([
  { key: '已取消', name: '已取消' }
]);

const STATUS_OPTIONS_JOINED = [
  { key: 'all', name: '全部' },
  { key: '报名中', name: '报名中' },
  { key: '即将开始', name: '即将开始' },
  { key: '进行中', name: '进行中' },
  { key: '已结束', name: '已结束' },
  { key: '待审核', name: '待审核' }
];

const STATUS_OPTIONS_DRAFT = [
  { key: 'all', name: '全部' }
];

const withActive = (items, activeKey) => items.map(item => ({ ...item, active: item.key === activeKey }));

const getStatusOptionsByRole = (roleKey) => {
  if (roleKey === 'created' || roleKey === 'managed') return STATUS_OPTIONS_CREATED_MANAGED;
  if (roleKey === 'joined') return STATUS_OPTIONS_JOINED;
  if (roleKey === 'draft') return STATUS_OPTIONS_DRAFT;
  return STATUS_OPTIONS_ALL;
};

const parseTime = (timeStr) => {
  if (!timeStr) return null;
  const date = new Date(timeStr);
  return isNaN(date.getTime()) ? null : date;
};

const isScheduledPublish = (activity) => {
  if (!activity) return false;
  const scheduledTime = parseTime(activity.scheduledPublishTime);
  return activity.status === 'pending' && !!scheduledTime && scheduledTime.getTime() > Date.now();
};

Page({
  data: {
    roleFilters: withActive(ROLE_OPTIONS, 'all'),
    statusFilters: withActive(STATUS_OPTIONS_ALL, 'all'),
    activeRole: 'all',
    activeStatus: 'all',

    showHistory: false,
    list: [],
    display: [],
    loading: false,
    refreshing: false,
    error: '',

    showReviewModal: false,
    currentActivityId: '',
    currentActivityTitle: '',
    rating: 0,
    reviewText: '',
    hoverRating: 0,

    isLoggedIn: false
  },

  onLoad(options = {}) {
    const tab = options.tab;

    const next = { activeRole: 'all', activeStatus: 'all', showHistory: false };
    if (tab === 'drafts') next.activeRole = 'draft';
    if (tab === 'created') next.activeRole = 'created';
    if (tab === 'managed') next.activeRole = 'managed';
    if (tab === 'joined') next.activeRole = 'joined';
    if (tab === 'scheduled') next.activeStatus = '待发布';
    if (tab === 'ended') next.activeStatus = '已结束';

    const statusOptions = getStatusOptionsByRole(next.activeRole);
    if (!statusOptions.some(o => o.key === next.activeStatus)) next.activeStatus = 'all';

    this.setData({
      ...next,
      roleFilters: withActive(ROLE_OPTIONS, next.activeRole),
      statusFilters: withActive(statusOptions, next.activeStatus)
    });
  },

  onShow() {
    this._hidden = false;
    return this.checkAndLoadData();
  },

  onHide() {
    this._hidden = true;
  },

  onUnload() {
    this._hidden = true;
    this._unloaded = true;
    this._activitiesGeneration = (this._activitiesGeneration || 0) + 1;
  },

  resetAccount(owner) {
    this._owner = owner;
    this._matches = [];
    this._hasSnapshot = false;
    this._displayLimit = PAGE_SIZE;
    this._scrollTop = 0;
    this.closeReviewModal();
    this.setData({ list: [], display: [], error: '', loading: false, refreshing: false });
  },

  checkAndLoadData() {
    return this.loadActivities();
  },

  async loadActivities() {
    if (this._unloaded) return;
    const generation = (this._activitiesGeneration || 0) + 1;
    this._activitiesGeneration = generation;
    const isLoggedIn = app.checkLoginStatus();
    const currentUserId = isLoggedIn ? app.globalData.currentUserId : null;
    if (!isLoggedIn || this._owner !== currentUserId) this.resetAccount(currentUserId);
    if (!isLoggedIn) {
      this.setData({ isLoggedIn: false });
      return;
    }
    const active = () => generation === this._activitiesGeneration && app.checkLoginStatus() &&
      currentUserId === app.globalData.currentUserId;
    this._draftStore = forAccount(app, wx);
    // 包括已确认的空列表。再次显示时保留原视图，直到新数据可一次性替换。
    const refreshing = !!this._hasSnapshot;
    this.setData({ isLoggedIn: true, loading: !refreshing, refreshing, error: '' });
    try {
      const drafts = this._draftStore.read();
      const draftItems = (drafts || []).map(draft => ({
        id: draft.draftId,
        displayId: draft.draftId,
        title: draft?.form?.title || '未命名草稿',
        type: draft?.form?.type || '',
        status: '草稿',
        image: getActivityImage(null, draft.form.type),
        rawStatus: 'draft',
        roleKey: 'draft',
        role: '草稿',
        timeRange: draft?.form?.startDate ? `${draft.form.startDate} ${draft.form.startTime || ''}` : '',
        place: draft?.form?.place || '',
        joined: 0,
        total: draft?.form?.total || 0,
        registerDeadline: null,
        isScheduled: false,
        registrationId: null,
        registrationStatus: null,
        registrationStatusText: '',
        registrationBadgeClass: '',
        actions: [
          { label: '继续编辑', action: 'editDraft', type: 'primary' },
          { label: '删除', action: 'deleteDraft', type: 'danger' }
        ]
      }));

      const settled = await Promise.allSettled([
        readPages(page => activityAPI.getMyActivities(page, quietRequest), active),
        readPages(page => activityAPI.getManagedActivities(page, quietRequest), active),
        readPages(page => registrationAPI.getMyRegistrations(page, quietRequest), active)
      ]);
      if (!active()) return;
      const errors = [];
      const [created, managed, registrations] = settled.map((result,i) => {
        if (result.status === 'fulfilled') return result.value;
        errors.push(['我创建','我管理','我参加'][i]);
        return [];
      });
      const unavailableRoles = ['created','managed','joined'].filter((_,i) => settled[i].status !== 'fulfilled');
      // 网络失败时保留同一账号之前读到的卡片，需刷新后再执行写操作。
      const items = this.data.list.filter(row => unavailableRoles.includes(row.roleKey))
        .map(row => ({ ...row, actions:row.actions.filter(a => a.action === 'detail') }));
      const known = new Map();
      for (const [roleKey, role, rows] of [['created','我创建',created],['managed','我管理',managed]]) {
        for (const a of rows) {
          if (!a?.id) continue;
          known.set(a.id, a);
          const item = { ...card(a), roleKey, role, rawStatus:a.status, isScheduled:isScheduledPublish(a) };
          item.actions = this.getActionsForItem(item);
          items.push(item);
        }
      }
      const recent = new Map();
      for (const reg of registrations) {
        if (!reg?.activityId || recent.has(reg.activityId)) continue;
        recent.set(reg.activityId, reg);
      }
      const rows = Array.from(recent.values()).filter(reg => ['approved','pending'].includes(reg.status) || this.data.showHistory);
      const joined = await joinedActivities(rows, known, {
        getDetail: id => activityAPI.getDetail(id, {}, quietRequest)
      }, active);
      if (!active()) return;
      if (joined.some(entry => entry.failed)) errors.push('部分活动详情');
      joined.forEach(({activity, reg}) => {
        const base = activity || { id:reg.activityId, title:reg.activityTitle, type:reg.activityType,
          startTime:reg.activityStartTime, status:reg.activityStatus, isDeleted:reg.activityDeleted };
        const row = { ...card(base, { ...reg, ...base.myRegistration }), roleKey:'joined', role:'我参加',
          registrationId:reg.id, unavailable:!activity || base.isDeleted || base.isHidden };
        if (!activity) row.status = reg.activityDeleted ? '已删除' : '详情暂不可用';
        row.actions = this.getActionsForItem(row);
        items.push(row);
      });
      const list = items.concat(draftItems).sort(compareSchedule);
      const error = errors.length ? errors.join('、') + '未能加载' : '';
      await this.applyFilters({ list, refresh: true, error, active });
    } catch (err) {
      if (!active()) return;
      const list = this.data.list.map(row => row.roleKey === 'draft' ? row :
        { ...row, actions: row.actions.filter(action => action.action === 'detail') });
      await this.applyFilters({ list, refresh: true, error: '活动加载失败', active });
    }
  },

  getActionsForItem(item) {
    const actions = [];

    if (item.roleKey === 'draft') {
      return item.actions || [];
    }

    if (item.roleKey === 'created') {
      if (item.isScheduled || item.rawStatus === 'pending') {
        actions.push({ label: '手动发布', action: 'publishNow', type: 'primary' });
        actions.push({ label: '编辑', action: 'edit', type: 'secondary' });
        if (item.isScheduled) actions.push({ label: '取消定时', action: 'cancelScheduled', type: 'danger' });
      } else if (item.status === '进行中') {
        actions.push({ label: '管理', action: 'manage', type: 'primary' });
        actions.push({ label: '详情', action: 'detail', type: 'secondary' });
      } else if (item.status === '即将开始') {
        actions.push({ label:'管理', action:'manage', type:'secondary' });
        actions.push({ label: '编辑', action: 'edit', type: 'primary' });
        actions.push({ label: '详情', action: 'detail', type: 'secondary' });
      } else {
        actions.push({ label: '管理', action: 'manage', type: 'primary' });
        actions.push({ label: '详情', action: 'detail', type: 'secondary' });
      }
      actions.push({ label: '复制', action: 'copy', type: 'secondary' });
      return actions;
    }

    if (item.roleKey === 'managed') {
      actions.push({ label: '管理', action: 'manage', type: 'primary' });
      actions.push({ label: '详情', action: 'detail', type: 'secondary' });
      actions.push({ label: '复制', action: 'copy', type: 'secondary' });
      return actions;
    }

    if (item.roleKey === 'joined' && !item.unavailable) {
      if (item.canCancel) actions.push({ label:'取消报名', action:'cancelRegistration', type:'danger' });
      if (item.buttonAction !== 'viewRegistration') actions.push({ label:'详情', action:'detail' });
      if (item.buttonAction) actions.push({ label:item.buttonText, action:item.buttonAction, type:'primary' });
      if (item.registrationStatus === 'approved' && item.status === '已结束') {
        actions.push({ label:'评价', action:'review', type:'primary' });
      }
    }

    return actions;
  },

  onRoleTap(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeRole) return;

    const statusOptions = getStatusOptionsByRole(key);
    const nextStatus = statusOptions.some(o => o.key === this.data.activeStatus) ? this.data.activeStatus : 'all';
    const nextHistory = key === 'joined' ? this.data.showHistory : false;

    this.setData({
      activeRole: key,
      roleFilters: withActive(ROLE_OPTIONS, key),
      activeStatus: nextStatus,
      statusFilters: withActive(statusOptions, nextStatus),
      showHistory: nextHistory
    });

    this.applyFilters();
  },

  onStatusTap(e) {
    const key = e.currentTarget.dataset.key;
    if (!key || key === this.data.activeStatus) return;

    this.setData({
      activeStatus: key,
      statusFilters: withActive(getStatusOptionsByRole(this.data.activeRole), key)
    });

    this.applyFilters();
  },

  toggleHistory() {
    if (this.data.activeRole !== 'joined') return;
    const next = !this.data.showHistory;
    this.setData({ showHistory: next });
    // 历史模式需要刷新报名列表（决定是否拉取 rejected/cancelled）
    this.loadActivities();
  },

  onPageScroll(e) {
    this._scrollTop = e.scrollTop;
  },

  // 仅在深处浏览且卡片发生变化时定位。原卡片消失时以仍可见的相邻卡片为准。
  capturePosition() {
    if (this._hidden || !this._scrollTop || !this.data.display.length) return null;
    const query = wx.createSelectorQuery();
    if (!query?.selectAll) return null;
    const scrollTop = this._scrollTop;
    const previous = this._matches;
    const shown = this.data.display.length;
    return new Promise(resolve => {
      query.selectAll('.activity-list-card').boundingClientRect();
      query.exec(([rects]) => {
        const visible = (rects || []).filter(rect => rect.bottom > 0 && rect.dataset).slice(0, 3);
        resolve({ scrollTop, previous, shown, visible });
      });
    });
  },

  restorePosition(position, matches) {
    const current = () => this._matches === matches && !this._hidden && this._scrollTop === position.scrollTop;
    if (!current()) return;
    const anchor = position.visible.find(rect => this.data.display.some(item => item.id === rect.dataset.id));
    if (!anchor) return;
    const index = this.data.display.findIndex(item => item.id === anchor.dataset.id);
    const query = wx.createSelectorQuery();
    query.select('#mine-row-' + index).boundingClientRect();
    query.exec(([rect]) => {
      if (!rect || !current() || rect.dataset?.id !== anchor.dataset.id) return;
      const shift = rect.top - anchor.top;
      if (Math.abs(shift) >= 2) wx.pageScrollTo({ scrollTop: Math.max(0, position.scrollTop + shift), duration: 0 });
    });
  },

  async applyFilters({ list = this.data.list, refresh = false, error = '', active = () => true } = {}) {
    const roleKey = this.data.activeRole;
    const statusKey = this.data.activeStatus;

    const includeHistory = this.data.showHistory === true;

    const display = (list || []).filter((item) => {
      // 身份过滤
      if (roleKey !== 'all' && item.roleKey !== roleKey) return false;

      // 状态过滤
      if (statusKey !== 'all') {
        if (statusKey === '待发布') {
          if (!(item.isScheduled === true || item.rawStatus === 'pending' || item.status === '待发布')) return false;
        } else if (statusKey === '待审核') {
          if (!(item.roleKey === 'joined' && item.registrationStatus === 'pending')) return false;
        } else {
          if (item.status !== statusKey && !(statusKey === '报名中' && item.status === '已满员')) return false;
        }
      }

      // 我参加：默认不含历史 rejected/cancelled（按钮开关外的兜底）
      if (item.roleKey === 'joined' && !includeHistory && !['approved','pending'].includes(item.registrationStatus)) {
        return false;
      }

      return true;
    });

    const combined = new Map();
    for (const row of display) {
      const prev = combined.get(row.id);
      if (!prev) { combined.set(row.id, { ...row, actions:row.actions.slice() }); continue; }
      prev.role += ' · ' + row.role;
      if (row.roleKey === 'joined') {
        Object.assign(prev, { registrationId:row.registrationId, registrationStatusText:row.registrationStatusText,
          hint:row.hint, tone:row.tone, buttonAction:row.buttonAction });
      }
      for (const a of row.actions) if (!prev.actions.some(x => x.action === a.action)) prev.actions.push(a);
    }
    const matches = Array.from(combined.values());
    const limit = refresh ? this._displayLimit || PAGE_SIZE : PAGE_SIZE;
    const visibleCards = matches.slice(0, limit);
    const changed = !sameCards(visibleCards, this.data.display);
    const pending = refresh && changed && this.capturePosition();
    const position = pending ? await pending : null;
    if (!active()) return;
    // 量取位置时用户可能又更换了筛选项，或继续向下浏览。
    if (position && (position.previous !== this._matches || position.shown !== this.data.display.length)) {
      return this.applyFilters({ list, refresh, error, active });
    }
    if (refresh) {
      this.data.list = list;
      this._hasSnapshot = !error || list.length > 0;
    }
    this._matches = matches;
    this._displayLimit = limit;
    const patch = refresh ? { loading: false, refreshing: false, error } : {};
    if (changed) patch.display = visibleCards;
    if (changed || refresh) {
      this.setData(patch, () => {
        if (position && active()) this.restorePosition(position, matches);
      });
    }
  },

  onReachBottom() {
    if (!this._matches || this.data.display.length >= this._matches.length) return;
    this._displayLimit = (this._displayLimit || PAGE_SIZE) + PAGE_SIZE;
    this.setData({ display: this._matches.slice(0, this._displayLimit) });
  },

  resetFilters() {
    this.setData({ activeRole:'all', activeStatus:'all', showHistory:false,
      roleFilters:withActive(ROLE_OPTIONS,'all'), statusFilters:withActive(STATUS_OPTIONS_ALL,'all') });
    this.applyFilters();
  },

  async handleAction(e) {
    const action = e.currentTarget.dataset.action;
    const id = e.currentTarget.dataset.id;
    const registrationId = e.currentTarget.dataset.registrationId;

    if (!action || !id || this._owner !== app.globalData.currentUserId || !app.checkLoginStatus()) return;

    switch (action) {
      case 'editDraft':
        {
          const access = await getCreateActivityAccess();
          if (!this._draftStore.active()) return;
          if (!access.canCreate) {
            wx.showModal({ title: '暂无法操作', content: getDeniedMessage('draft'), showCancel: false });
            return;
          }
        }
        wx.navigateTo({ url: `/pkg-biz/create/index?mode=draft&draftId=${id}` });
        return;
      case 'deleteDraft':
        this.deleteDraft(id);
        return;
      case 'manage':
        wx.navigateTo({ url: `/pages/management/index?id=${id}` });
        return;
      case 'edit':
        wx.navigateTo({ url: `/pkg-biz/create/index?mode=edit&id=${id}` });
        return;
      case 'copy':
        {
          const access = await getCreateActivityAccess();
          if (!this._draftStore.active()) return;
          if (!access.canCreate) {
            wx.showModal({ title: '暂无法操作', content: getDeniedMessage('copy'), showCancel: false });
            return;
          }
        }
        wx.navigateTo({ url: `/pkg-biz/create/index?mode=copy&id=${id}` });
        return;
      case 'detail':
        wx.navigateTo({ url: `/pages/activities/detail?id=${id}` });
        return;
      case 'checkin':
        {
        const item = this._matches?.find(row => row.id === id);
        if (!item || item.buttonAction !== 'checkin' || !activityTiming(item).canCheckin) {
          this.loadActivities();
            return;
          }
          wx.navigateTo({ url: `/pkg-biz/checkin/index?id=${id}` });
          return;
        }
      case 'review':
        this.openReviewModal(id);
        return;
      case 'register':
        if (!activityTiming(this._matches?.find(x => x.id === id) || {}).canRegister) return this.loadActivities();
        wx.navigateTo({ url: '/pkg-biz/registration/index?id=' + encodeURIComponent(id) });
        return;
      case 'viewRegistration':
        wx.navigateTo({ url: `/pkg-biz/registration/index?id=${id}` });
        return;
      case 'cancelRegistration':
        this.cancelRegistration(id, registrationId);
        return;
      case 'publishNow':
        this.publishNow(id);
        return;
      case 'cancelScheduled':
        this.cancelScheduled(id);
        return;
      default:
        wx.showToast({ title: '功能开发中', icon: 'none' });
    }
  },

  async publishNow(activityId) {
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '发布活动需要登录后才能操作，是否前往登录？',
        confirmText: '去登录',
        cancelText: '暂不',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: '/pages/auth/login' });
        }
      });
      return;
    }

    wx.showModal({
      title: '确认发布',
      content: '确定要立即发布该活动吗？',
      confirmText: '发布',
      confirmColor: '#3b82f6',
      success: async (res) => {
        if (!res.confirm || !this._draftStore.active()) return;
        try {
          const scheduler = require('../../utils/scheduler.js');
          wx.showLoading({ title: '发布中...' });
          const result = await activityAPI.publish(activityId);
          wx.hideLoading();
          if (result.code !== 0) throw new Error(result.message || '发布失败');
          scheduler.cancelTask(activityId);
          wx.showToast({ title: '发布成功', icon: 'success' });
          setTimeout(() => this.loadActivities(), 600);
        } catch (err) {
          wx.hideLoading();
          console.error('发布失败:', err);
          wx.showToast({ title: err?.message || '发布失败', icon: 'none' });
        }
      }
    });
  },

  cancelScheduled(activityId) {
    wx.showModal({
      title: '取消定时发布',
      content: '确定要取消该活动的定时发布吗？（仅移除本设备的定时任务）',
      confirmText: '确定',
      confirmColor: '#ef4444',
      success: (res) => {
        if (!res.confirm || !this._draftStore.active()) return;
        try {
          const scheduler = require('../../utils/scheduler.js');
          scheduler.cancelTask(activityId);
          wx.showToast({ title: '已取消定时', icon: 'success' });
          setTimeout(() => this.loadActivities(), 600);
        } catch (e) {
          wx.showToast({ title: '取消失败', icon: 'none' });
        }
      }
    });
  },

  deleteDraft(draftId) {
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '删除草稿需要登录后才能操作，是否前往登录？',
        confirmText: '去登录',
        cancelText: '暂不',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: '/pages/auth/login' });
        }
      });
      return;
    }

    const store = this._draftStore;
    wx.showModal({
      title: '确认删除',
      content: '确定要删除这个草稿吗？',
      confirmText: '删除',
      confirmColor: '#ef4444',
      success: (res) => {
        if (!res.confirm) return;
        try {
          store.remove(draftId);
          wx.showToast({ title: '已删除', icon: 'success' });
          setTimeout(() => this.loadActivities(), 400);
        } catch (err) {
          console.error('删除草稿失败:', err);
          wx.showToast({ title: '删除失败', icon: 'none' });
        }
      }
    });
  },

  cancelRegistration(activityId, registrationId) {
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '取消报名需要登录后才能操作，是否前往登录？',
        confirmText: '去登录',
        cancelText: '暂不',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: '/pages/auth/login' });
        }
      });
      return;
    }

    const resolvedRegistrationId = registrationId
      || (this.data.display || []).find(x => x.id === activityId)?.registrationId
      || (this.data.list || []).find(x => x.id === activityId)?.registrationId;

    if (!resolvedRegistrationId) {
      wx.showToast({ title: '报名记录缺失', icon: 'none' });
      return;
    }

    const item = (this.data.display || []).find(x => x.id === activityId);
    if (!item || !activityTiming(item).withinDeadline) {
      wx.showModal({
        title: '无法取消报名',
        content: '报名截止后不支持取消报名，如有问题请联系活动组织者。',
        showCancel: false,
        confirmText: '我知道了'
      });
      return;
    }

    wx.showModal({
      title: '确认取消报名',
      content: '确定要取消报名吗？取消后可重新报名。',
      confirmText: '确认取消',
      confirmColor: '#ef4444',
      success: async (res) => {
        if (!res.confirm || this._owner !== app.globalData.currentUserId || !app.checkLoginStatus()) return;
        try {
          const result = await registrationAPI.cancel(resolvedRegistrationId);
          if (result.code !== 0) throw new Error(result.message || '取消失败');
          wx.showToast({ title: '已取消报名', icon: 'success' });
          setTimeout(() => this.loadActivities(), 600);
        } catch (err) {
          console.error('取消报名失败:', err);
          wx.showToast({ title: err?.message || '取消失败', icon: 'none' });
        }
      }
    });
  },

  async openReviewModal(activityId) {
    const activity = (this.data.display || []).find(item => item.id === activityId);
    if (!activity) return;
    const generation = this._activitiesGeneration;
    try {
      const result = await reviewAPI.getMyReview(activityId);
      if (generation !== this._activitiesGeneration || this._owner !== app.globalData.currentUserId) return;
      if (result.code === 0 && result.data) {
        this.setData({
          showReviewModal: true,
          currentActivityId: activityId,
          currentActivityTitle: activity.title,
          rating: result.data.rating || 0,
          reviewText: result.data.content || '',
          hoverRating: 0
        });
        return;
      }
    } catch (e) {
      // ignore and fallback to empty
    }
    if (generation !== this._activitiesGeneration || this._owner !== app.globalData.currentUserId) return;
    this.setData({
      showReviewModal: true,
      currentActivityId: activityId,
      currentActivityTitle: activity.title,
      rating: 0,
      reviewText: '',
      hoverRating: 0
    });
  },

  closeReviewModal() {
    this.setData({
      showReviewModal: false,
      currentActivityId: '',
      currentActivityTitle: '',
      rating: 0,
      reviewText: '',
      hoverRating: 0
    });
  },

  preventClose() {},

  onStarTap(e) {
    const rating = e.currentTarget.dataset.star;
    this.setData({ rating, hoverRating: 0 });
  },

  onStarTouchStart(e) {
    const rating = e.currentTarget.dataset.star;
    this.setData({ hoverRating: rating });
  },

  onStarTouchEnd() {
    this.setData({ hoverRating: 0 });
  },

  onReviewInput(e) {
    this.setData({ reviewText: e.detail.value || '' });
  },

  async submitReview() {
    const { currentActivityId, rating, reviewText } = this.data;
    if (!currentActivityId) return;

    if (!rating || rating <= 0) {
      wx.showToast({ title: '请先点击星级评分', icon: 'none' });
      return;
    }

    try {
      wx.showLoading({ title: '提交中...' });
      const result = await reviewAPI.createOrUpdate({
        activityId: currentActivityId,
        rating,
        content: reviewText || ''
      });
      wx.hideLoading();
      if (result.code !== 0) throw new Error(result.message || '提交失败');
      wx.showToast({ title: '评价提交成功', icon: 'success' });
      this.closeReviewModal();
    } catch (err) {
      wx.hideLoading();
      console.error('提交评价失败:', err);
      wx.showToast({ title: err?.message || '提交失败，请重试', icon: 'none' });
    }
  },

  goLogin() {
    wx.navigateTo({ url: '/pages/auth/login' });
  }
});
