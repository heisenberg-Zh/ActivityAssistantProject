// pages/registration/index.js
const { activityAPI, registrationAPI, userAPI } = require('../../utils/api.js');
const { validateRegistrationForm } = require('../utils/validator.js');
const { formatMobile, getAvatarColor, getNameInitial, fixImageUrl } = require('../../utils/formatter.js');
const { groupOptions, signupNotes, activityTiming, activityTimeLabel } = require('../../utils/activity-display.js');
const { formatDateCN, isBeforeRegisterDeadline } = require('../../utils/datetime.js');
const { getCurrentUserId } = require('../utils/user-helper.js');
const { submitGuard } = require('../utils/submit-guard.js');
const { getActivityImage } = require('../../utils/default-images.js');
const { markActivityRead } = require('../../utils/activity-read.js');
const { hasRegistrationSummary, legacyRegistrations } = require('../../utils/registration-state.js');

const formatLastRegistrationTime = (value) => {
  if (!value) return '';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');

  return `${month}月${day}日 ${hours}:${minutes}`;
};

const safeParseCustomData = (value) => {
  if (!value) return {};
  if (typeof value === 'object') {
    return value && !Array.isArray(value) ? value : {};
  }
  if (typeof value !== 'string') return {};

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    return {};
  }
};

const normalizeSyncFieldValue = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
};

const buildLatestRegistrationSyncPayload = (registration, customFields) => {
  if (!registration || !Array.isArray(customFields) || customFields.length === 0) {
    return { values: {}, count: 0 };
  }

  const values = {};
  const customData = safeParseCustomData(registration.customData);

  customFields.forEach(field => {
    if (!field || !field.id) return;

    let nextValue = '';
    if (field.id === 'name') {
      nextValue = normalizeSyncFieldValue(registration.name);
    } else if (field.id === 'mobile') {
      nextValue = normalizeSyncFieldValue(registration.mobile);
    } else {
      nextValue = normalizeSyncFieldValue(customData[field.id]);
    }

    if (nextValue) {
      values[field.id] = nextValue;
    }
  });

  return {
    values,
    count: Object.keys(values).length
  };
};

// 旧数据可能没有字段配置，沿用创建页的昵称必填、联系方式选填。
function registrationFields(detail, group) {
  const configured = [group?.customFields, detail.customFields]
    .find(fields => Array.isArray(fields) && fields.length);
  return configured || [
    { id: 'name', label: '昵称', required: true, desc: '默认获取微信昵称，可修改', isCustom: false },
    { id: 'mobile', label: '联系方式', required: false, desc: '用于联系参与者', isCustom: false }
  ];
}

function registrationDetail(data) {
  const options = groupOptions(data);
  const timing = activityTiming(data);
  // 分组顺序可变，所有预选、重新核对和提交都使用同一份字符串 ID。
  const groups = options.map((option, index) => ({ ...data.groups[index], id: option.id }));
  return {
    detail: {
      ...data, groups, hasGroups: groups.length > 0,
      timeRange: activityTimeLabel(data), status: timing.status,
      imageUrl: getActivityImage(data.image, data.type)
    },
    deadline: formatDateCN(data.registerDeadline),
    progress: timing.progress,
    isFull: !(Number(data.total) > Number(data.joined || 0)),
    groupOptions: options
  };
}

function initialForm(fields, previous = {}) {
  const values = {};
  fields.forEach(field => {
    values[field.id] = ['name', 'mobile'].includes(field.id) ? (previous[field.id] || '') : '';
  });
  return values;
}

// 生成温馨提示
const generateGuidelines = (detail, supplement = false) => {
  const guidelines = [];

  if (!supplement) guidelines.push(detail.needReview
    ? '报名提交后请等待组织者审核'
    : '报名提交后立即生效，请确认信息准确无误');
  // 截止时间提示
  guidelines.push('报名截止时间后将无法取消报名，请谨慎操作');

  // 签到提示
  if (detail.needCheckin !== false) {
    guidelines.push('签到从活动开始前 30 分钟开放，至活动结束前截止');
    if (detail.checkinRadius) guidelines.push(`请在活动地点 ${detail.checkinRadius} 米范围内签到`);
  }

  // 联系方式提示
  guidelines.push('请确保填写的联系方式准确，以便接收活动通知');

  // 名额紧张提示
  if (detail.joined >= detail.total * 0.8) {
    guidelines.push('活动名额有限，报名从速，先到先得');
  }

  // 取消提示
  guidelines.push('如因特殊原因无法参加，请及时联系组织者');

  return guidelines;
};

function initialRegistrationState() {
  return {
    id: '',
    detail: {},
    deadline: '',
    progress: 0,
    notes: {},
    groupOptions: [],
    groupNotice: '',
    guidelines: [],
    participants: [],
    allRegistrations: [], // 存储所有报名记录，用于分组筛选
    customFields: [], // 动态字段配置
    formData: {}, // 动态表单数据
    agree: false,
    isRegistered: false,
    isEditMode: false,
    editRegistrationId: '',
    isSupplementMode: false,
    supplementCode: '',
    isFull: false,
    selectedGroupId: null, // 选中的分组ID
    showGroupSelection: true, // 是否显示分组选择界面
    fromShare: false, // 是否通过分享进入（用于提示策略）
    shareToken: '', // 私密活动分享token（分享进入时传入）
    lastRegistration: null,
    lastRegistrationSyncValues: {},
    lastRegistrationSyncCount: 0,
    lastRegistrationTimeText: '',
    showLastRegistrationSync: false,
    loadingLastRegistration: false
  };
}

Page({
  data: initialRegistrationState(),

  onShow() {
    if (this._loginQuery) {
      const query = this._loginQuery;
      this._loginQuery = null;
      if (wx.getStorageSync('token')) return this.onLoad(query);
      this.leaveRegistration();
    } else if (this._account && !this.sameAccount()) {
      this.clearRegistrationContext();
      this.leaveRegistration();
    }
  },

  sameAccount() {
    return !!wx.getStorageSync('token') && !!this._account && this._account === getCurrentUserId();
  },

  clearRegistrationContext() {
    this._loginQuery = null;
    this._account = null;
    this.setData({ ...initialRegistrationState(), myRegistration: null,
      registeredGroupName: '', registrationStatus: '' });
  },

  handleInvalidInvitation(message) {
    if (!(this.data.fromShare || this.data.shareToken) || !/分享链接|活动入口|私密活动/.test(message)) return false;
    this.clearRegistrationContext();
    wx.showModal({
      title: '链接不可用',
      content: '当前入口已失效，请联系组织者确认。',
      showCancel: false,
      confirmText: '我知道了',
      confirmColor: '#3b82f6',
      success: () => this.leaveRegistration()
    });
    return true;
  },

  leaveRegistration() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/home/index' });
  },

  onLoad(query) {
    // 进入报名页也视为“已读”（活动相关入口）
    try {
      const id = String(query.id || '').trim();
      if (id) markActivityRead(id);
    } catch (e) {}

    // ========== 【重要】登录前置检查 ==========
    // 报名需要登录，避免用户填写完表单后才发现无权限
    const token = wx.getStorageSync('token');
    if (!token || token.trim().length === 0) {
      console.warn('用户未登录，无法报名');
      wx.showModal({
        title: '需要登录',
        content: '报名参加活动需要登录，请先登录后再试',
        confirmText: '去登录',
        cancelText: '返回',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) {
            this._loginQuery = { ...query };
            wx.navigateTo({ url: '/pages/auth/login', fail: () => this.leaveRegistration() });
          } else {
            this.leaveRegistration();
          }
        },
        fail: () => this.leaveRegistration()
      });
      return; // 中止页面加载
    }
    // ========== 登录检查结束 ==========

    const id = String(query.id || '').trim();
    if (!id) {
      wx.showToast({ title: '缺少活动编号，请返回重试', icon: 'none' });
      return;
    }
    const fromShare = query.from === 'share';
    const shareToken = query.shareToken ? String(query.shareToken).trim() : '';
    const isEditMode = query.mode === 'edit';
    const isSupplementMode = query.mode === 'supplement';
    const editRegistrationId = query.registrationId ? String(query.registrationId).trim() : '';
    const supplementCode = query.supplementCode ? String(query.supplementCode).trim() : '';
    this._account = getCurrentUserId();
    this.setData({ fromShare, shareToken, isEditMode, editRegistrationId, isSupplementMode, supplementCode });
    const preferredGroup = query.groupId == null ? '' : String(query.groupId);
    return this.loadActivityDetail(id, preferredGroup);
  },

  requestActivity(id) {
    const params = {};
    if (this.data.fromShare) params.from = 'share';
    if (this.data.shareToken) params.shareToken = this.data.shareToken;
    return activityAPI.getDetail(id, params);
  },

  // 加载活动详情
  async loadActivityDetail(id, preferredGroup = '') {
    try {
      wx.showLoading({ title: '加载中...' });

      const result = await this.requestActivity(id);

      if (!this.sameAccount()) {
        wx.hideLoading();
        return;
      }
      if (result.code !== 0 || !result.data) throw new Error(result.message || '活动不存在');

      const activity = registrationDetail(result.data);
      const { detail, deadline, progress, isFull } = activity;
      const guidelines = generateGuidelines(detail, this.data.isSupplementMode);

      if (this.data.isEditMode) {
        const registrationId = this.data.editRegistrationId;
        if (!registrationId) {
          throw new Error('缺少报名记录ID');
        }
        const registrationResult = await registrationAPI.getDetail(registrationId);
        if (registrationResult.code !== 0 || !registrationResult.data) {
          throw new Error(registrationResult.message || '报名记录不存在');
        }
        const registration = registrationResult.data;
        if (registration.activityId != null && String(registration.activityId) !== id) {
          throw new Error('报名记录与活动不匹配');
        }
        wx.hideLoading();
        if (!this.sameAccount()) return;
        this.showEditState(id, detail, registration, { deadline, progress, isFull });
        return;
      }

      // 检查当前用户是否已报名
      const currentUserId = getCurrentUserId();

      let myRegistrationFromMy = detail.myRegistration;
      if (!hasRegistrationSummary(detail)) {
        const legacy = await legacyRegistrations(registrationAPI, [detail]);
        myRegistrationFromMy = legacy.get(id);
      } else if (myRegistrationFromMy && ['approved', 'pending'].includes(myRegistrationFromMy.status)) {
        // 只有查看本人表单时才读取姓名和自定义答案。
        const response = await registrationAPI.getDetail(myRegistrationFromMy.id);
        if (response.code !== 0 || !response.data) throw new Error('暂时无法读取本人的报名信息');
        myRegistrationFromMy = response.data;
      }
      if (!this.sameAccount()) {
        wx.hideLoading();
        return;
      }

      if (myRegistrationFromMy && ['approved', 'pending'].includes(myRegistrationFromMy.status)) {
        wx.hideLoading();
        this.showRegisteredState(id, detail, myRegistrationFromMy);
        return;
      }

      // 从后端API获取该用户对此活动的报名记录
      const userRegistrationsResult = await registrationAPI.getByActivity(id, {
        page: 0, size: 100, shareToken: this.data.shareToken || undefined
      });
      if (!this.sameAccount()) {
        wx.hideLoading();
        return;
      }
      const allRegistrations = userRegistrationsResult.code === 0
        ? (userRegistrationsResult.data.content || userRegistrationsResult.data || [])
        : [];

      const userRegs = allRegistrations.filter(
        r => currentUserId && String(r.userId) === String(currentUserId)
          && (r.status === 'approved' || r.status === 'pending')
      );
      const isRegistered = userRegs.length > 0;
      const myRegistration = isRegistered ? userRegs[0] : null; // 获取我的报名记录

      // 【新增】如果用户已报名，显示已报名信息并提供取消报名选项
      if (isRegistered && myRegistration) {
        wx.hideLoading();

        // 显示已报名状态页面
        this.showRegisteredState(id, detail, myRegistration);
        return;
      }

      // 存储所有报名记录，用于后续筛选
      const approvedRegs = allRegistrations.filter(r => r.status === 'approved');

      const { hasGroups } = detail;
      const customFields = hasGroups ? [] : registrationFields(detail);
      wx.hideLoading();

      this.setData({
        id,
        ...activity,
        notes: signupNotes(detail),
        guidelines,
        isRegistered,
        groupNotice: myRegistrationFromMy?.status === 'rejected' ? '上次报名未通过，可以重新申请。'
          : myRegistrationFromMy?.status === 'cancelled' ? '上次报名已取消，可以重新报名。' : '',
        allRegistrations: approvedRegs, // 存储已审核通过的报名记录
        customFields,
        formData: initialForm(customFields),
        showGroupSelection: hasGroups,
        lastRegistration: null,
        lastRegistrationSyncValues: {},
        lastRegistrationSyncCount: 0,
        lastRegistrationTimeText: '',
        showLastRegistrationSync: false,
        loadingLastRegistration: false
      });

      if (preferredGroup && hasGroups) {
        this.applyGroup(preferredGroup);
        return;
      }
      if (preferredGroup && !hasGroups) {
        this.setData({ groupNotice: '原分组已取消，请重新核对本场活动的费用与要求。' });
      }
      this.loadParticipants(id);

      // 如果是微信用户且无分组，自动填充昵称
      if (!hasGroups) {
        this.autoFillUserInfo();
        if (!this.data.isSupplementMode) {
          this.loadLatestRegistrationInfo();
        }
      }
    } catch (err) {
      wx.hideLoading();
      console.error('加载活动详情失败');
      const message = (err && err.message) ? String(err.message) : '加载失败';
      if (this.handleInvalidInvitation(message)) return;
      if (this.data.fromShare) {
        if (message.includes('报名已截止')) {
          wx.showModal({
            title: '报名已截止',
            content: '该活动报名已截止。已报名用户请前往「我的活动」查看该活动。谢谢理解。',
            showCancel: false,
            confirmText: '去我的活动',
            confirmColor: '#3b82f6',
            success: () => {
              wx.navigateTo({ url: '/pages/my-activities/index' });
            }
          });
          return;
        }
      }

      wx.showToast({ title: message || '加载失败', icon: 'none' });
    }
  },

  // 加载参与者列表
  async loadParticipants(id, groupId = null) {
    try {
      const { allRegistrations } = this.data;

      // 如果指定了分组ID，只显示该分组的参与者
      const activityRegs = allRegistrations.filter(r => {
        // 如果有分组ID，只显示该分组的参与者
        if (groupId != null) {
          return String(r.groupId) === String(groupId);
        }
        return true;
      });

      const participants = activityRegs.map((reg, index) => ({
        id: reg.id,
        index: String(index + 1),
        name: reg.name,
        mobile: formatMobile(reg.mobile),
        time: formatDateCN(reg.registeredAt),
        avatar: fixImageUrl(reg.userAvatar || reg.avatar || ''),
        initial: getNameInitial(reg.name || 'U'),
        bg: getAvatarColor(reg.name),
        groupId: reg.groupId
      }));

      console.log(`加载参与者列表: 分组=${groupId || '全部'}, 人数=${participants.length}`);
      this.setData({ participants });
    } catch (err) {
      console.error('加载参与者列表失败');
    }
  },

  onParticipantAvatarError(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.data.participants.length) return;
    const participants = this.data.participants.slice();
    participants[index] = { ...participants[index], avatar: '' };
    this.setData({ participants });
  },

  // 显示已报名状态
  buildRegistrationFormState(detail, registration) {
    const registeredGroupId = registration.groupId == null ? null : String(registration.groupId);
    const registeredGroup = (registeredGroupId && detail && detail.hasGroups && Array.isArray(detail.groups))
      ? detail.groups.find(g => g.id === registeredGroupId)
      : null;
    const customFields = registrationFields(detail, registeredGroup);
    const formData = {
      name: registration.name || '',
      mobile: registration.mobile || '',
      ...safeParseCustomData(registration.customData)
    };

    return {
      customFields,
      formData,
      notes: signupNotes(detail, registeredGroup),
      registeredGroupName: detail.hasGroups && registeredGroupId
        ? ((registeredGroup && registeredGroup.name) || '未知分组')
        : null
    };
  },

  showEditState(id, detail, registration, meta) {
    const formState = this.buildRegistrationFormState(detail, registration);
    this.setData({
      id,
      detail,
      deadline: meta.deadline,
      progress: meta.progress,
      notes: formState.notes,
      guidelines: ['请核对并更新报名信息，报名分组暂不支持修改', '保存后导出数据将使用最新报名信息'],
      isFull: meta.isFull,
      isRegistered: false,
      isEditMode: true,
      myRegistration: registration,
      selectedGroupId: registration.groupId == null ? null : String(registration.groupId),
      customFields: formState.customFields,
      formData: formState.formData,
      showGroupSelection: false,
      registrationStatus: registration.status,
      registeredGroupName: formState.registeredGroupName,
      agree: true,
      lastRegistration: null,
      lastRegistrationSyncValues: {},
      lastRegistrationSyncCount: 0,
      lastRegistrationTimeText: '',
      showLastRegistrationSync: false,
      loadingLastRegistration: false
    });
  },

  showRegisteredState(id, detail, myRegistration) {
    const formState = this.buildRegistrationFormState(detail, myRegistration);
    const { progress } = activityTiming(detail);

    // 生成温馨提示（已报名状态）
    const guidelines = [
      myRegistration.status === 'pending'
        ? '您的报名正在审核中，请耐心等待组织者审核'
        : '您已成功报名此活动',
      '如需取消报名，请点击下方"取消报名"按钮',
      '报名信息如下，仅供查看，无法修改'
    ];

    // 设置页面数据
    this.setData({
      id,
      detail,
      deadline: formatDateCN(detail.registerDeadline),
      progress,
      ...formState,
      guidelines,
      isRegistered: true,
      myRegistration,
      showGroupSelection: false, // 不显示分组选择
      registrationStatus: myRegistration.status, // 保存报名状态
      lastRegistration: null,
      lastRegistrationSyncValues: {},
      lastRegistrationSyncCount: 0,
      lastRegistrationTimeText: '',
      showLastRegistrationSync: false,
      loadingLastRegistration: false,
      selectedGroupId: myRegistration.groupId == null ? null : String(myRegistration.groupId)
    });

    // 显示提示
    const statusText = myRegistration.status === 'pending' ? '审核中' : '已报名';
    wx.showToast({
      title: `您已报名此活动（${statusText}）`,
      icon: 'none',
      duration: 2000
    });
  },

  // 自动填充用户信息（从用户资料API获取）
  async autoFillUserInfo() {
    try {
      // 从后端API获取用户资料
      const result = await userAPI.getProfile();
      if (!this.sameAccount()) return;
      if (result.code === 0 && result.data) {
        const profile = result.data;
        const updates = {};

        // 填充昵称（如果字段存在）
        if (!this.data.formData.name && this.data.customFields.some(f => f.id === 'name')) {
          updates['formData.name'] = profile.nickname || '';
        }

        // 填充手机号（如果字段存在）
        if (!this.data.formData.mobile && this.data.customFields.some(f => f.id === 'mobile')) {
          updates['formData.mobile'] = profile.phone || '';
        }

        // 批量更新数据
        if (Object.keys(updates).length > 0) {
          this.setData(updates);
        }
      }
    } catch (err) {
      console.warn('获取用户资料失败，尝试使用缓存');

      // 降级方案：从缓存获取微信昵称
      try {
        const userInfo = wx.getStorageSync('userInfo');
        if (userInfo && userInfo.nickName && !this.data.formData.name && this.data.customFields.some(f => f.id === 'name')) {
          this.setData({
            'formData.name': userInfo.nickName
          });
        }
      } catch (cacheErr) {
        console.error('获取缓存用户信息也失败');
      }
    }
  },

  async loadLatestRegistrationInfo() {
    const { detail, customFields, isRegistered, showGroupSelection, selectedGroupId } = this.data;

    if (isRegistered || showGroupSelection || !Array.isArray(customFields) || customFields.length === 0) {
      this.setData({
        lastRegistration: null,
        lastRegistrationSyncValues: {},
        lastRegistrationSyncCount: 0,
        lastRegistrationTimeText: '',
        showLastRegistrationSync: false,
        loadingLastRegistration: false
      });
      return;
    }

    const seriesId = (detail && (detail.seriesId || detail.id)) ? String(detail.seriesId || detail.id).trim() : '';
    if (!seriesId) {
      this.setData({
        lastRegistration: null,
        lastRegistrationSyncValues: {},
        lastRegistrationSyncCount: 0,
        lastRegistrationTimeText: '',
        showLastRegistrationSync: false,
        loadingLastRegistration: false
      });
      return;
    }

    this.setData({ loadingLastRegistration: true });

    try {
      const result = await registrationAPI.getLatestBySeries(seriesId);
      if (this.data.showGroupSelection || selectedGroupId !== this.data.selectedGroupId) return;
      const latestRegistration = result && result.code === 0 ? result.data : null;
      const syncPayload = buildLatestRegistrationSyncPayload(latestRegistration, customFields);

      this.setData({
        lastRegistration: latestRegistration,
        lastRegistrationSyncValues: syncPayload.values,
        lastRegistrationSyncCount: syncPayload.count,
        lastRegistrationTimeText: latestRegistration ? formatLastRegistrationTime(latestRegistration.registeredAt) : '',
        showLastRegistrationSync: !!latestRegistration && syncPayload.count > 0,
        loadingLastRegistration: false
      });
    } catch (error) {
      if (this.data.showGroupSelection || selectedGroupId !== this.data.selectedGroupId) return;
      console.warn('加载上次报名信息失败');
      this.setData({
        lastRegistration: null,
        lastRegistrationSyncValues: {},
        lastRegistrationSyncCount: 0,
        lastRegistrationTimeText: '',
        showLastRegistrationSync: false,
        loadingLastRegistration: false
      });
    }
  },

  syncLastRegistration() {
    const { showLastRegistrationSync, lastRegistrationSyncValues, lastRegistrationSyncCount, formData } = this.data;
    if (!showLastRegistrationSync || !lastRegistrationSyncCount) {
      wx.showToast({ title: '暂无可同步信息', icon: 'none' });
      return;
    }

    this.setData({
      formData: {
        ...formData,
        ...lastRegistrationSyncValues
      }
    });

    wx.showToast({
      title: `已同步 ${lastRegistrationSyncCount} 项信息`,
      icon: 'success'
    });
  },

  // 表单输入
  onInput(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [`formData.${field}`]: e.detail.value });
  },

  // 选择分组
  selectGroup(e) {
    this.applyGroup(String(e.currentTarget.dataset.groupId));
    wx.pageScrollTo({ scrollTop: 0, duration: 180 });
  },

  applyGroup(groupId) {
    const { detail, id, groupOptions, isRegistered, isEditMode, isSupplementMode } = this.data;
    if (isRegistered || isEditMode) return;
    const group = detail.groups.find(g => g.id === groupId);
    const option = groupOptions.find(g => g.id === groupId);
    if (!group || !option || option.full) {
      this.setData({ showGroupSelection: true, selectedGroupId: null,
        groupNotice: group ? '该分组已满，请选择其他分组。' : '原分组已不存在，请重新选择。' });
      return;
    }

    // 获取该分组的自定义字段
    const customFields = registrationFields(detail, group);

    // 更换分组只保留通用信息，避免跨组提交自定义答案。
    const formData = initialForm(customFields, this.data.formData);

    this.setData({
      selectedGroupId: groupId,
      showGroupSelection: false,
      customFields,
      formData,
      registeredGroupName: group.name,
      groupNotice: '',
      notes: signupNotes(detail, group),
      agree: false,
      lastRegistration: null,
      lastRegistrationSyncValues: {},
      lastRegistrationSyncCount: 0,
      lastRegistrationTimeText: '',
      showLastRegistrationSync: false,
      loadingLastRegistration: false
    });

    // 重新加载该分组的参与者列表
    this.loadParticipants(id, groupId);

    // 自动填充用户信息
    this.autoFillUserInfo();
    if (!isSupplementMode) this.loadLatestRegistrationInfo();
  },

  // 返回分组选择
  backToGroupSelection() {
    if (this.data.isRegistered || this.data.isEditMode) return;
    this.setData({
      showGroupSelection: true,
      selectedGroupId: null,
      agree: false,
      notes: {},
      registeredGroupName: '',
      lastRegistration: null,
      lastRegistrationSyncValues: {},
      lastRegistrationSyncCount: 0,
      lastRegistrationTimeText: '',
      showLastRegistrationSync: false,
      loadingLastRegistration: false
    });
    wx.pageScrollTo({ scrollTop: 0, duration: 180 });
  },

  // 同意协议
  toggleAgree(e) {
    this.setData({ agree: e.detail.value.length > 0 });
  },

  // 查看活动报名协议
  viewAgreement() {
    wx.navigateTo({
      url: '/pages/agreement/index'
    });
  },

  // 查看隐私政策
  viewPrivacyPolicy() {
    wx.navigateTo({
      url: '/pages/policy/index'
    });
  },

  // 获取手机号（微信快捷方式）
  getPhoneNumber(e) {
    if (e.detail.errMsg === 'getPhoneNumber:ok') {
      // 这里需要后端解密
      wx.showToast({ title: '获取成功', icon: 'success' });
    }
  },

  // 验证表单
  validateForm() {
    const { formData, customFields, agree } = this.data;

    // 验证协议
    if (!agree) {
      wx.showToast({ title: '请先阅读并同意活动须知', icon: 'none' });
      return false;
    }

    // 动态验证必填字段
    for (const field of customFields) {
      if (field.required) {
        const value = formData[field.id];

        // 验证是否填写
        if (!value || value.trim().length === 0) {
          wx.showToast({ title: `请填写${field.label}`, icon: 'none' });
          return false;
        }

        // 特殊字段的额外验证
        if (field.id === 'name') {
          if (value.trim().length < 2) {
            wx.showToast({ title: '昵称至少2个字', icon: 'none' });
            return false;
          }
          if (value.length > 20) {
            wx.showToast({ title: '昵称不能超过20个字', icon: 'none' });
            return false;
          }
        }

        if (field.id === 'mobile') {
          const mobileReg = /^1[3-9]\d{9}$/;
          if (!mobileReg.test(value)) {
            wx.showToast({ title: '联系方式格式不正确', icon: 'none' });
            return false;
          }
        }
      }
    }

    return true;
  },

  // 取消报名
  cancelRegistration() {
    const { id, detail, myRegistration } = this.data;

    // 检查是否有报名记录
    if (!myRegistration || !myRegistration.id) {
      wx.showToast({ title: '未找到报名记录', icon: 'none' });
      return;
    }

    // 校验报名截止时间
    const deadlineCheck = isBeforeRegisterDeadline(detail.registerDeadline);
    if (!deadlineCheck.valid) {
      wx.showModal({
        title: '无法取消报名',
        content: deadlineCheck.message + '\n\n报名截止后不支持取消报名操作，如有问题请联系活动组织者。',
        showCancel: false,
        confirmText: '我知道了'
      });
      return;
    }

    wx.showModal({
      title: '确认取消报名',
      content: '确定要取消报名吗？取消后需要重新报名才能参加活动。',
      confirmText: '确认取消',
      confirmColor: '#ef4444',
      success: async (res) => {
        if (res.confirm) {
          wx.showLoading({ title: '处理中...' });

          try {
            // 【修复】调用真实API取消报名
            const result = await registrationAPI.cancel(myRegistration.id);

            wx.hideLoading();

            if (result.code === 0) {
              wx.showToast({ title: '已取消报名', icon: 'success' });

               // 延迟跳转到活动详情页
               setTimeout(() => {
                 wx.redirectTo({
                   url: `/pages/activities/detail?id=${id}&t=${Date.now()}`
                });
              }, 1500);
            } else {
              wx.showToast({ title: result.message || '取消失败', icon: 'none' });
            }
          } catch (err) {
            wx.hideLoading();
            console.error('取消报名失败');
            wx.showToast({ title: '取消失败，请重试', icon: 'none' });
          }
        }
      }
    });
  },

  // 提交报名
  async submit() {
    if (this._submitted || this._submitting || !this.sameAccount()) return;
    const { id, detail, formData, isRegistered, isFull, selectedGroupId, isEditMode, isSupplementMode } = this.data;

    if (isEditMode) {
      if (!this.validateForm()) {
        return;
      }
      return this.performUpdate(id, formData);
    }

    // 检查是否已报名
    if (isRegistered) {
      wx.showToast({ title: '您已报名，请勿重复报名', icon: 'none' });
      return;
    }

    // 如果有分组，检查是否选择了分组
    if (detail.hasGroups && !selectedGroupId) {
      wx.showToast({ title: '请先选择报名分组', icon: 'none' });
      return;
    }

    // 停留在表单期间可能已过截止时间。现场补录沿用原有的补录规则。
    const timing = activityTiming(detail);
    if (!isSupplementMode && !timing.canRegister) {
      wx.showToast({ title: timing.registerButtonText, icon: 'none', duration: 2500 });
      return;
    }
    if (isFull) {
      wx.showToast({ title: '活动已满员', icon: 'none' });
      return;
    }

    // 如果有分组，检查分组是否已满员
    if (detail.hasGroups && selectedGroupId) {
      const group = detail.groups.find(g => g.id === selectedGroupId);
      if (!group || !group.total || Number(group.joined || 0) >= Number(group.total)) {
        this.backToGroupSelection();
        this.setData({ groupNotice: '原分组已满或不存在，请重新选择。' });
        return;
      }
    }

    // 验证表单
    if (!this.validateForm()) {
      return;
    }

    // 如果有多个分组，显示二次确认
    if (!isSupplementMode && detail.hasGroups && detail.groups && detail.groups.length > 1 && selectedGroupId) {
      const selectedGroup = detail.groups.find(g => g.id === selectedGroupId);
      const groupName = selectedGroup ? selectedGroup.name : '未知分组';

      wx.showModal({
        title: '确认报名信息',
        content: `本活动有 ${detail.groups.length} 个分组\n您选择报名的是：${groupName}\n\n请确认后提交报名`,
        confirmText: '确认报名',
        confirmColor: '#3b82f6',
        cancelText: '重新选择',
        success: (res) => {
          if (res.confirm) {
            // 用户确认后执行提交
            this.performSubmit(id, detail, formData, selectedGroupId);
          } else if (res.cancel) {
            // 用户选择重新选择，返回分组选择界面
            this.backToGroupSelection();
          }
        }
      });
    } else {
      // 没有多分组或只有一个分组，直接提交
      return this.performSubmit(id, detail, formData, selectedGroupId);
    }
  },

  // 执行实际的报名提交
  async performUpdate(id, formData) {
    const registrationId = this.data.editRegistrationId;
    if (!registrationId) {
      wx.showToast({ title: '缺少报名记录ID', icon: 'none' });
      return;
    }

    const lockKey = `registration-update:${registrationId}`;
    if (submitGuard.isSubmitting?.(lockKey)) return;
    return submitGuard.wrapAsync(
      lockKey,
      async () => {
        try {
          const { name, mobile, ...customFields } = formData;
          const updateData = {
            name: name || '',
            mobile: mobile || null,
            customData: Object.keys(customFields).length > 0
              ? JSON.stringify(customFields)
              : null
          };

          const result = await registrationAPI.update(registrationId, updateData);
          if (result.code === 0) {
            this._submitted = true;
            wx.showToast({ title: '保存成功', icon: 'success' });
            setTimeout(() => { if (this.sameAccount()) wx.navigateBack(); }, 1200);
          } else {
            wx.showToast({ title: result.message || '保存失败', icon: 'none' });
          }
        } catch (err) {
          console.error('更新报名信息失败');
          wx.showToast({ title: err.message || '保存失败，请重试', icon: 'none' });
        }
      }
    );
  },

  // 用户填表期间，分组可能已被调整。多人争抢同一名额仍需服务端校验。
  async verifySelectedGroup(id, groupId) {
    const result = await this.requestActivity(id).catch(err => ({ code: -1, message: err?.message }));
    if (!this.sameAccount()) return '请重新登录';
    if (!result || result.code !== 0 || !result.data) {
      if (/分享链接|活动入口|私密活动/.test(result?.message)) throw new Error(result.message);
      return '暂时无法核对分组，请稍后重试';
    }
    const activity = registrationDetail(result.data);
    const { detail, groupOptions: options } = activity;
    const option = options.find(g => g.id === groupId);
    const group = detail.groups.find(g => g.id === groupId);
    const notes = signupNotes(detail, group);
    const fields = registrationFields(detail, group);
    let notice = '';
    if (!group) {
      notice = options.length ? '原分组已不存在，请重新选择。' : '原分组已取消，请重新核对本场活动的费用与要求。';
    } else if (option.full) {
      notice = '该分组已满，请选择其他分组。';
    } else if (group.name !== this.data.registeredGroupName
      || JSON.stringify(notes) !== JSON.stringify(this.data.notes)
      || JSON.stringify(fields) !== JSON.stringify(this.data.customFields)) {
      notice = '分组信息有变，请重新核对费用和报名要求。';
    }
    if (notice) {
      this.backToGroupSelection();
      this.setData({ ...activity, groupNotice: notice, guidelines: generateGuidelines(detail, false) });
      if (!detail.hasGroups) {
        this.setData({
          showGroupSelection: false, notes, customFields: fields,
          formData: initialForm(fields, this.data.formData)
        });
        this.loadParticipants(id);
        this.loadLatestRegistrationInfo();
      }
      return notice;
    }
    const timing = activityTiming(detail);
    return timing.canRegister ? '' : timing.registerButtonText;
  },

  async performSubmit(id, detail, formData, selectedGroupId) {
    // 防重复提交：使用活动ID作为锁定标识
    const lockKey = `registration:${id}`;
    if (this._submitted || this._submitting || !this.sameAccount() || submitGuard.isSubmitting?.(lockKey)) return;
    // 使用submitGuard包装提交逻辑
    return submitGuard.wrapAsync(
      lockKey,
      async () => {
        this._submitting = true;
        try {
          wx.showLoading({ title: '提交中...', mask: true });
          if (selectedGroupId && !this.data.isSupplementMode) {
            const notice = await this.verifySelectedGroup(id, selectedGroupId);
            if (notice) {
              wx.hideLoading();
              if (!this.data.groupNotice) wx.showToast({ title: notice, icon: 'none' });
              return;
            }
          }
          const { name, mobile, ...customFields } = formData;

          // 构建提交数据
          const submissionData = {
            activityId: id,
            ...(detail.isPublic === false && this.data.shareToken ? { shareToken: this.data.shareToken } : {}),
            groupId: selectedGroupId || null,
            name: name || '',
            mobile: mobile || null,
            // 将其他自定义字段打包到 customData JSON 字符串中
            customData: Object.keys(customFields).length > 0
              ? JSON.stringify(customFields)
              : null
          };


          if (!this.sameAccount() || this._submitted) {
            wx.hideLoading();
            return;
          }
          const result = this.data.isSupplementMode
            ? await registrationAPI.createCodeSupplement(id, {
              groupId: selectedGroupId || null,
              name: name || '',
              mobile: mobile || '',
              customData: Object.keys(customFields).length > 0 ? JSON.stringify(customFields) : null,
              code: this.data.supplementCode
            })
            : await registrationAPI.create(submissionData);

          wx.hideLoading();
          if (!this.sameAccount()) return;
          if (result.code === 0) {
            this._submitted = true;
            const needReview = result.data?.status ? result.data.status === 'pending' : detail.needReview;
            const message = this.data.isSupplementMode ? '补录成功' : (needReview ? '已提交，等待审核' : '报名成功');
            wx.showToast({ title: message, icon: 'success' });
            // API 已统一失效活动缓存。详情页会重新按账号读取本场的报名。
            setTimeout(() => {
              if (this.sameAccount()) wx.redirectTo({ url: '/pages/activities/detail?id=' + encodeURIComponent(id) });
            }, 1500);
          } else {
            // 【优化】友好的错误提示
            let errorMessage = result.message || '报名失败';
            if (this.handleInvalidInvitation(errorMessage)) return;
            // 特殊错误处理
            if (errorMessage.includes('已报名') || errorMessage.includes('重复报名')) {
              errorMessage = '您已报名此活动，无需重复报名';
              // 延迟返回详情页
              setTimeout(() => {
                wx.navigateBack();
              }, 1500);
            }

            wx.showToast({
              title: errorMessage,
              icon: 'none',
              duration: 2000
            });
          }
        } catch (err) {
          wx.hideLoading();
          if (!this.sameAccount() || this.handleInvalidInvitation(err?.message)) return;
          console.error('报名失败');

          // 【优化】更友好的错误提示
          let errorMessage = '报名失败，请重试';
          if (err.message) {
            if (err.message.includes('已报名') || err.message.includes('重复报名')) {
              errorMessage = '您已报名此活动，无需重复报名';
            } else if (/分组|已满|已截止|入口已失效|活动已结束/.test(err.message)) {
              errorMessage = err.message;
            } else if (err.message.includes('网络')) {
              errorMessage = '网络连接失败，请检查网络后重试';
            }
          }

          wx.showToast({
            title: errorMessage,
            icon: 'none',
            duration: 2000
          });
        } finally {
          this._submitting = false;
        }
      },
      {
        lockTime: 5000, // 锁定5秒
        showTips: true,
        tipsMessage: '报名提交中，请勿重复操作'
      }
    );
  },

  // 查看所有参与者
  viewAllParticipants() {
    const { id, detail, selectedGroupId, participants } = this.data;

    if (participants.length === 0) {
      wx.showToast({ title: '暂无报名人员', icon: 'none' });
      return;
    }

    // 构建跳转参数
    let url = `/pages/participants/index?activityId=${id}`;

    // 如果有选中的分组，传递分组信息
    if (selectedGroupId) {
      const group = detail.groups.find(g => g.id === selectedGroupId);
      if (group) {
        url += `&groupId=${encodeURIComponent(group.id)}&groupName=${encodeURIComponent(group.name)}`;
      }
    }

    url += `&activityTitle=${encodeURIComponent(detail.title)}`;

    wx.navigateTo({ url });
  },

  // 取消
  cancel() {
    const { showGroupSelection, detail } = this.data;

    // 如果正在显示报名表单且活动有分组，返回到分组选择
    if (!showGroupSelection && detail.hasGroups && !this.data.isEditMode && !this.data.isRegistered) {
      this.backToGroupSelection();
      return;
    }

    // 否则返回上一页
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      // 没有上一页，跳转到活动列表
      wx.switchTab({ url: '/pages/activities/list' });
    }
  },

  // 分享
  share() {
    wx.showShareMenu({ withShareTicket: true });
  },

  // 分享给好友
  onShareAppMessage() {
    const { detail, id } = this.data;
    return {
      title: detail.title || '活动报名',
      path: `/pkg-biz/registration/index?id=${id}`,
      imageUrl: detail.poster || ''
    };
  },

  // 分享到朋友圈
  onShareTimeline() {
    const { detail } = this.data;
    return {
      title: detail.title || '活动报名',
      imageUrl: detail.poster || ''
    };
  }
});
