// pages/participants/index.js
const { activityAPI, registrationAPI } = require('../../utils/api.js');
const { getAvatarColor, getNameInitial, fixImageUrl } = require('../../utils/formatter.js');

function buildGroupFilters(detail, members, selectedId, selectedName) {
  const groups = new Map();
  if (detail?.hasGroups && Array.isArray(detail.groups)) {
    detail.groups.forEach(group => {
      if (group.id != null && group.id !== '') groups.set(String(group.id), group.name);
    });
  }
  // 保留从报名页和旧链接进入时指定的分组，包括暂时没有成员的组。
  if (selectedId && !groups.has(selectedId)) groups.set(selectedId, selectedName || '当前分组');
  const counts = new Map();
  for (const member of members) {
    if (member.groupId == null || member.groupId === '') continue;
    const key = String(member.groupId);
    counts.set(key, (counts.get(key) || 0) + 1);
    if (!groups.has(key) && (detail?.hasGroups || !detail || selectedId)) {
      groups.set(key, '分组 ' + (groups.size + 1));
    }
  }
  if (!groups.size) return [];
  const options = [{ id: '', name: '全部', count: members.length }];
  groups.forEach((name, id) => options.push({ id, name, count: counts.get(id) || 0 }));
  return options;
}

Page({
  data: {
    activityId: '',
    activityTitle: '',
    groupId: '',
    groupName: '',
    filters: [],
    members: [],
    loading: true,
    loadError: false
  },

  onLoad(options) {
    this.setData({
      activityId: String(options.activityId || '').trim(),
      activityTitle: decodeURIComponent(options.activityTitle || '活动'),
      groupId: String(options.groupId ?? ''),
      groupName: decodeURIComponent(options.groupName || '')
    });
    this._session = wx.getStorageSync('token') || '';
    return this.loadMembers();
  },

  onShow() {
    if ((wx.getStorageSync('token') || '') !== this._session) {
      this._allMembers = [];
      this.setData({ members: [], filters: [], activityTitle: '', groupName: '', groupId: '' });
      this.goBack();
    }
  },

  async loadMembers() {
    const { activityId, groupId, groupName } = this.data;
    if (!activityId) {
      this.setData({ loading: false, loadError: true });
      return;
    }
    try {
      wx.showLoading({ title: '加载中...' });
      this.setData({ loading: true, loadError: false });

      // 只复用同场详情或报名页的分组及邀请，不将邀请写入页面地址或转发路径。
      const stack = getCurrentPages();
      const previous = stack[stack.length - 2];
      const source = previous?.data;
      const sameActivity = ['pages/activities/detail', 'pkg-biz/registration/index'].includes(previous?.route)
        && String(source?.id) === activityId;
      const params = {};
      if (sameActivity && source.detail?.isPublic === false && source.shareToken) {
        params.shareToken = source.shareToken;
      }
      // 直接打开成员页时才补取分组配置，分组配置不可用不影响有权查看的名单。
      const [result, detail] = await Promise.all([
        registrationAPI.getParticipants(activityId, params),
        sameActivity ? source.detail : activityAPI.getDetail(activityId)
          .then(res => res?.code === 0 ? res.data : null).catch(() => null)
      ]);
      if ((wx.getStorageSync('token') || '') !== this._session) return;
      if (result?.code !== 0 || !Array.isArray(result.data)) throw new Error('名单加载失败');

      // 名单与可见字段仅使用成员专用接口的返回值，不使用管理端报名明细。
      this._allMembers = result.data.map(reg => {
        const name = reg.name || '未知用户';
        return {
          id: reg.id, name,
          avatar: fixImageUrl(reg.avatar || ''),
          initial: getNameInitial(name),
          bgColor: getAvatarColor(name),
          registeredAt: reg.registeredAt || reg.createdAt,
          groupId: reg.groupId,
          visibleFields: Array.isArray(reg.visibleFields) ? reg.visibleFields : []
        };
      });
      const filters = buildGroupFilters(detail, this._allMembers, groupId, groupName);
      this.setData({ filters, loading: false, hasRegistrations: Number(detail?.joined) > 0 });
      this.showGroup(groupId);
    } catch (err) {
      if ((wx.getStorageSync('token') || '') === this._session) {
        this.setData({ loading: false, loadError: true });
      }
    } finally {
      wx.hideLoading();
    }
  },

  selectGroup(e) {
    const id = e.currentTarget.dataset.id;
    if (id !== this.data.groupId && this.data.filters.some(option => option.id === id)) {
      this.showGroup(id);
    }
  },

  showGroup(groupId) {
    const selectedIndex = this.data.filters.findIndex(option => option.id === groupId);
    const group = this.data.filters[selectedIndex];
    const groupName = groupId && group ? group.name : '';
    const members = groupId ? this._allMembers.filter(row => String(row.groupId) === groupId) : this._allMembers;
    this.setData({ members, groupId, groupName, scrollTarget: selectedIndex >= 0 ? 'members-group-' + selectedIndex : '' });
    wx.setNavigationBarTitle({ title: groupName ? groupName + ' - 参与成员' : '参与成员' });
  },

  onMemberAvatarError(e) {
    const index = Number(e.currentTarget.dataset.index);
    const row = this.data.members[index];
    if (!row || row.id !== e.currentTarget.dataset.id) return;
    const original = this._allMembers.find(member => member.id === row.id);
    if (original) original.avatar = '';
    this.setData({ ['members[' + index + '].avatar']: '' });
  },

  // 返回
  goBack() {
    const pages = getCurrentPages();

    if (pages.length > 1) {
      // 有上一页，返回上一页
      wx.navigateBack({ delta: 1 });
    } else {
      // 没有上一页，跳转到活动列表
      wx.switchTab({ url: '/pages/activities/list' });
    }
  },

  // 分享
  onShareAppMessage() {
    const { activityTitle, activityId, groupId, groupName } = this.data;
    let title = `${activityTitle} - 参与成员`;
    if (groupName) {
      title = `${activityTitle} - ${groupName} 参与成员`;
    }

    let path = `/pages/participants/index?activityId=${activityId}&activityTitle=${encodeURIComponent(activityTitle)}`;
    if (groupId) {
      path += `&groupId=${groupId}&groupName=${encodeURIComponent(groupName)}`;
    }

    return {
      title,
      path
    };
  }
});
