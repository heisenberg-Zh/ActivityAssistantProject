// pages/participants/index.js
const { registrationAPI } = require('../../utils/api.js');
const { getAvatarColor, getNameInitial, fixImageUrl } = require('../../utils/formatter.js');

Page({
  data: {
    activityId: '',
    activityTitle: '',
    groupId: null,
    groupName: '',
    members: [],
    hasGroup: false,
    loading: true
  },

  onLoad(options) {
    const activityId = String(options.activityId || '').trim();
    const activityTitle = decodeURIComponent(options.activityTitle || '活动');
    const groupId = options.groupId || null;
    const groupName = options.groupName ? decodeURIComponent(options.groupName) : '';

    console.log('参与者列表页接收参数:', { activityId, groupId, groupName, activityTitle });

    this.setData({
      activityId,
      activityTitle,
      groupId,
      groupName,
      hasGroup: !!groupId
    });

    // 设置导航栏标题
    const title = groupId ? `${groupName} - 参与成员` : '参与成员';
    wx.setNavigationBarTitle({ title });

    this.loadMembers();
  },

  // 加载参与成员列表
  async loadMembers() {
    const { activityId, groupId } = this.data;

    if (!activityId) {
      wx.showToast({ title: '活动信息缺失', icon: 'none' });
      return;
    }

    try {
      wx.showLoading({ title: '加载中...' });
      this.setData({ loading: true });

      // 专用接口只返回已审核成员及当前查看者有权查看的字段
      const registrationsResult = await registrationAPI.getParticipants(activityId);

      if (registrationsResult.code !== 0) {
        throw new Error(registrationsResult.message || '获取报名记录失败');
      }

      const allRegistrations = registrationsResult.data || [];

      console.log('API返回的所有报名记录数量:', allRegistrations.length);

      let activityRegs = allRegistrations.filter(r => {
        // 如果有分组，只显示该分组的参与者
        if (groupId) {
          return r.groupId === groupId;
        }
        return true;
      });

      console.log('筛选后的已通过报名记录数量:', activityRegs.length);

      const members = activityRegs.map(reg => {
        const name = reg.name || '未知用户';

        return {
          id: reg.id,
          name: name,
          avatar: fixImageUrl(reg.avatar || ''), // 使用真实头像并修复URL
          initial: getNameInitial(name),
          bgColor: getAvatarColor(name),
          registeredAt: reg.registeredAt || reg.createdAt,
          groupId: reg.groupId,
          visibleFields: Array.isArray(reg.visibleFields) ? reg.visibleFields : []
        };
      });

      this.setData({
        members,
        loading: false
      });

      wx.hideLoading();

      if (members.length === 0) {
        wx.showToast({ title: '暂无参与者', icon: 'none' });
      }
    } catch (err) {
      wx.hideLoading();
      console.error('加载参与者列表失败:', err);
      this.setData({ loading: false });
      wx.showToast({
        title: err.message || '加载失败',
        icon: 'none',
        duration: 2000
      });
    }
  },

  onMemberAvatarError(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.data.members.length) return;
    const members = this.data.members.slice();
    members[index] = { ...members[index], avatar: '' };
    this.setData({ members });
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
