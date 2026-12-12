// pages/registration/index.js
const { activityAPI, registrationAPI, userAPI } = require('../../utils/api.js');
const { validateRegistrationForm } = require('../utils/validator.js');
const { formatMobile, formatMoney, getAvatarColor, getNameInitial, fixImageUrl, calculateActivityStatus } = require('../../utils/formatter.js');
const { formatDateCN, isBeforeRegisterDeadline } = require('../../utils/datetime.js');
const { getCurrentUserId } = require('../utils/user-helper.js');
const { submitGuard } = require('../utils/submit-guard.js');
const { getActivityImage } = require('../../utils/default-images.js');
const { markActivityRead } = require('../../utils/activity-read.js');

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

// 生成温馨提示
const generateGuidelines = (detail) => {
  const guidelines = [];

  // 审核提示
  if (detail.needReview) {
    guidelines.push('本活动需要审核，报名后请耐心等待审核通过');
  } else {
    guidelines.push('报名提交后立即生效，请确认信息准确无误');
  }

  // 截止时间提示
  guidelines.push('报名截止时间后将无法取消报名，请谨慎操作');

  // 签到提示
  guidelines.push('请在规定的时间范围内进行现场签到（默认为活动开始前后30分钟）');
  guidelines.push('签到需在活动地点范围内（通常为50-500米）');

  // 联系方式提示
  guidelines.push('请确保填写的联系方式准确，以便接收活动通知');

  // 费用提示
  if (detail.feeType === 'AA') {
    guidelines.push('本活动AA制，费用由参与者现场自行结算');
  } else if (detail.feeType !== '免费') {
    guidelines.push(`本活动收费${formatMoney(detail.fee)}/人，请提前做好缴费准备`);
  }

  // 名额紧张提示
  if (detail.joined >= detail.total * 0.8) {
    guidelines.push('活动名额有限，报名从速，先到先得');
  }

  // 取消提示
  guidelines.push('如因特殊原因无法参加，请及时联系组织者');

  return guidelines;
};

Page({
  data: {
    id: '',
    detail: {},
    deadline: '',
    progress: 0,
    feeInfo: '',
    guidelines: [],
    participants: [],
    allRegistrations: [], // 存储所有报名记录，用于分组筛选
    customFields: [], // 动态字段配置
    formData: {}, // 动态表单数据
    displayRequirements: '', // 展示用：报名要求（无分组取活动级，有分组取所选/已报分组）
    displayDescription: '', // 展示用：活动说明及注意事项（无分组取活动级，有分组取所选/已报分组）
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

    const id = query.id || 'a1';
    const fromShare = query.from === 'share';
    const shareToken = query.shareToken ? String(query.shareToken).trim() : '';
    const isEditMode = query.mode === 'edit';
    const isSupplementMode = query.mode === 'supplement';
    const editRegistrationId = query.registrationId ? String(query.registrationId).trim() : '';
    const supplementCode = query.supplementCode ? String(query.supplementCode).trim() : '';
    this.setData({ fromShare, shareToken, isEditMode, editRegistrationId, isSupplementMode, supplementCode });
    this.loadActivityDetail(id);
    // 注意：loadParticipants 将在 loadActivityDetail 完成后自动调用
  },

  // 加载活动详情
  async loadActivityDetail(id) {
    try {
      wx.showLoading({ title: '加载中...' });

      const params = {};
      if (this.data.fromShare) params.from = 'share';
      if (this.data.shareToken) params.shareToken = this.data.shareToken;

      // 从后端API获取活动详情（私密活动分享进入需携带 shareToken）
      const result = await activityAPI.getDetail(id, params);

      if (result.code !== 0 || !result.data) {
        wx.hideLoading();
        wx.showToast({
          title: result.message || '活动不存在',
          icon: 'none'
        });
        return;
      }

      const detail = result.data;

      // 计算报名截止时间
      const deadline = formatDateCN(detail.registerDeadline);

      // 计算进度
      const progress = Math.min(100, Math.round((detail.joined / detail.total) * 100));

      // 生成费用说明
      let feeInfo = '';
      if (detail.feeType === '免费') {
        feeInfo = '本次活动免费参加';
      } else if (detail.feeType === 'AA') {
        feeInfo = `本次活动采用AA制，预估每人${formatMoney(detail.fee)}，具体费用以现场消费为准`;
      } else {
        feeInfo = `本次活动费用${formatMoney(detail.fee)}/人`;
      }

      // 生成指引（温馨提示）
      const guidelines = generateGuidelines(detail);

      // 检查是否已满员
      const isFull = detail.joined >= detail.total;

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
        if (registration.activityId && registration.activityId !== id) {
          throw new Error('报名记录与活动不匹配');
        }
        wx.hideLoading();
        this.showEditState(id, detail, registration, { deadline, progress, feeInfo, isFull });
        this.loadParticipants(id);
        return;
      }

      // 检查当前用户是否已报名
      const currentUserId = getCurrentUserId();

      // 先从“我的报名”获取当前用户在该活动的真实报名状态（包含 pending/rejected/cancelled）
      // 注意：/registrations/activity/{id} 对非组织者默认只返回 approved，无法用于判断 pending
      let myRegistrationFromMy = null;
      try {
        const myRegsResult = await registrationAPI.getMyRegistrations({ page: 0, size: 200 });
        const myRegs = myRegsResult.code === 0
          ? (myRegsResult.data.content || myRegsResult.data || [])
          : [];
        myRegistrationFromMy = myRegs.find(r => r.activityId === id) || null;
      } catch (e) {
        myRegistrationFromMy = null;
      }

      const isRegisteredByMy = !!myRegistrationFromMy && (myRegistrationFromMy.status === 'approved' || myRegistrationFromMy.status === 'pending');
      if (isRegisteredByMy) {
        wx.hideLoading();
        this.showRegisteredState(id, detail, myRegistrationFromMy);
        return;
      }

      // 从后端API获取该用户对此活动的报名记录
      const userRegistrationsResult = await registrationAPI.getByActivity(id, { page: 0, size: 100 });
      const allRegistrations = userRegistrationsResult.code === 0
        ? (userRegistrationsResult.data.content || userRegistrationsResult.data || [])
        : [];

      const userRegs = allRegistrations.filter(
        r => r.userId === currentUserId && r.status !== 'cancelled' && r.status !== 'rejected'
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

      // 判断是否有分组
      const hasGroups = detail.hasGroups && detail.groups && detail.groups.length > 0;

      // 如果没有分组，直接加载自定义字段
      let customFields = [];
      let formData = {};
      let showGroupSelection = hasGroups; // 有分组时显示分组选择

      const displayRequirements = hasGroups ? '' : (detail.requirements || '');
      const displayDescription = hasGroups ? '' : (detail.description || '');

      if (!hasGroups) {
        // 获取自定义字段配置
        customFields = detail.customFields || [
          { id: 'name', label: '昵称', required: true, desc: '默认获取微信昵称，可修改', isCustom: false },
          { id: 'mobile', label: '联系方式', required: true, desc: '用于联系参与者', isCustom: false }
        ];

        // 初始化表单数据
        customFields.forEach(field => {
          formData[field.id] = '';
        });
      }

      wx.hideLoading();

      // 动态计算活动状态
      const enrichedDetail = {
        ...detail,
        status: calculateActivityStatus(detail),
        imageUrl: getActivityImage(detail.image, detail.type)
      };

      this.setData({
        id,
        detail: enrichedDetail,
        deadline,
        progress,
        feeInfo,
        guidelines,
        isFull,
        isRegistered,
        allRegistrations: approvedRegs, // 存储已审核通过的报名记录
        customFields,
        formData,
        displayRequirements,
        displayDescription,
        showGroupSelection,
        lastRegistration: null,
        lastRegistrationSyncValues: {},
        lastRegistrationSyncCount: 0,
        lastRegistrationTimeText: '',
        showLastRegistrationSync: false,
        loadingLastRegistration: false
      });

      // 【关键修复】在数据设置完成后，加载参与者列表
      this.loadParticipants(id);

      // 如果是微信用户且无分组，自动填充昵称
      if (!hasGroups) {
        this.autoFillUserInfo();
        if (!this.data.isSupplementMode) {
          this.loadLatestRegistrationInfo();
        }
      }
    } catch (err) {
      console.error('加载活动详情失败:', err);
      const message = (err && err.message) ? String(err.message) : '加载失败';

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

        if (message.includes('分享链接已失效') || message.includes('分享链接无效')) {
          wx.showModal({
            title: '链接不可用',
            content: message,
            showCancel: false,
            confirmText: '我知道了',
            confirmColor: '#3b82f6',
            success: () => {
              wx.navigateBack();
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
        if (groupId) {
          return r.groupId === groupId;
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
      console.error('加载参与者列表失败:', err);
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
    const registeredGroupId = registration && registration.groupId ? registration.groupId : null;
    const registeredGroup = (registeredGroupId && detail && detail.hasGroups && Array.isArray(detail.groups))
      ? detail.groups.find(g => g.id === registeredGroupId)
      : null;
    const customFields = (registeredGroup && registeredGroup.customFields) || detail.customFields || [
      { id: 'name', label: '姓名', required: true, desc: '请输入姓名', isCustom: false },
      { id: 'mobile', label: '联系方式', required: true, desc: '请输入联系方式', isCustom: false }
    ];
    const formData = {
      name: registration.name || '',
      mobile: registration.mobile || '',
      ...safeParseCustomData(registration.customData)
    };

    return {
      customFields,
      formData,
      displayRequirements: (registeredGroup && registeredGroup.requirements) || detail.requirements || '',
      displayDescription: (registeredGroup && registeredGroup.description) || detail.description || '',
      registeredGroupName: detail.hasGroups && registeredGroupId
        ? ((registeredGroup && registeredGroup.name) || '未知分组')
        : null
    };
  },

  showEditState(id, detail, registration, meta) {
    const formState = this.buildRegistrationFormState(detail, registration);
    this.setData({
      id,
      detail: {
        ...detail,
        status: calculateActivityStatus(detail),
        imageUrl: getActivityImage(detail.image, detail.type)
      },
      deadline: meta.deadline,
      progress: meta.progress,
      feeInfo: meta.feeInfo,
      guidelines: ['请核对并更新报名信息，报名分组暂不支持修改', '保存后导出数据将使用最新报名信息'],
      isFull: meta.isFull,
      isRegistered: false,
      isEditMode: true,
      myRegistration: registration,
      selectedGroupId: registration.groupId || null,
      customFields: formState.customFields,
      formData: formState.formData,
      displayRequirements: formState.displayRequirements,
      displayDescription: formState.displayDescription,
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
    console.log('用户已报名此活动，显示已报名状态', myRegistration);

    // 解析自定义字段数据
    // 已报名状态下：多分组活动按已报名分组展示“报名要求/活动说明”
    const registeredGroupId = myRegistration && myRegistration.groupId ? myRegistration.groupId : null;
    const registeredGroup = (registeredGroupId && detail && detail.hasGroups && Array.isArray(detail.groups))
      ? detail.groups.find(g => g.id === registeredGroupId)
      : null;
    const displayRequirements = (registeredGroup && registeredGroup.requirements) || detail.requirements || '';
    const displayDescription = (registeredGroup && registeredGroup.description) || detail.description || '';

    let formData = {
      name: myRegistration.name || '',
      mobile: myRegistration.mobile || ''
    };

    // 如果有customData，解析JSON
    if (myRegistration.customData) {
      try {
        const customData = typeof myRegistration.customData === 'string'
          ? JSON.parse(myRegistration.customData)
          : myRegistration.customData;
        formData = { ...formData, ...customData };
      } catch (err) {
        console.error('解析customData失败:', err);
      }
    }

    // 获取自定义字段配置
    const customFields = detail.customFields || [
      { id: 'name', label: '昵称', required: true, desc: '您之前填写的昵称', isCustom: false },
      { id: 'mobile', label: '联系方式', required: true, desc: '您之前填写的联系方式', isCustom: false }
    ];

    // 计算进度
    const progress = Math.min(100, Math.round((detail.joined / detail.total) * 100));

    // 生成费用说明
    let feeInfo = '';
    if (detail.feeType === '免费') {
      feeInfo = '本次活动免费参加';
    } else if (detail.feeType === 'AA') {
      feeInfo = `本次活动采用AA制，预估每人${formatMoney(detail.fee)}`;
    } else {
      feeInfo = `本次活动费用${formatMoney(detail.fee)}/人`;
    }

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
      detail: {
        ...detail,
        status: calculateActivityStatus(detail),
        imageUrl: getActivityImage(detail.image, detail.type)
      },
      deadline: formatDateCN(detail.registerDeadline),
      progress,
      feeInfo,
      guidelines,
      isRegistered: true,
      displayRequirements,
      displayDescription,
      myRegistration, // 保存报名记录，用于取消报名
      customFields,
      formData, // 显示用户之前填写的数据
      showGroupSelection: false, // 不显示分组选择
      registrationStatus: myRegistration.status, // 保存报名状态
      lastRegistration: null,
      lastRegistrationSyncValues: {},
      lastRegistrationSyncCount: 0,
      lastRegistrationTimeText: '',
      showLastRegistrationSync: false,
      loadingLastRegistration: false,
      registeredGroupName: detail.hasGroups && myRegistration.groupId
        ? (detail.groups.find(g => g.id === myRegistration.groupId)?.name || '未知分组')
        : null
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

      if (result.code === 0 && result.data) {
        const profile = result.data;
        const updates = {};

        // 填充昵称（如果字段存在）
        if (this.data.customFields.find(f => f.id === 'name')) {
          updates['formData.name'] = profile.nickname || '';
        }

        // 填充手机号（如果字段存在）
        if (this.data.customFields.find(f => f.id === 'mobile')) {
          updates['formData.mobile'] = profile.phone || '';
        }

        // 批量更新数据
        if (Object.keys(updates).length > 0) {
          this.setData(updates);
          console.log('已自动填充用户信息:', {
            nickname: profile.nickname || '(空)',
            phone: profile.phone || '(空)'
          });
        }
      }
    } catch (err) {
      console.warn('获取用户资料失败，尝试使用缓存:', err);

      // 降级方案：从缓存获取微信昵称
      try {
        const userInfo = wx.getStorageSync('userInfo');
        if (userInfo && userInfo.nickName) {
          this.setData({
            'formData.name': userInfo.nickName
          });
        }
      } catch (cacheErr) {
        console.error('获取缓存用户信息也失败:', cacheErr);
      }
    }
  },

  async loadLatestRegistrationInfo() {
    const { detail, customFields, isRegistered, showGroupSelection } = this.data;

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
      console.warn('加载上次报名信息失败:', error);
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
    const groupId = e.currentTarget.dataset.groupId;
    const { detail, id, allRegistrations } = this.data;

    // 查找分组
    const group = detail.groups.find(g => g.id === groupId);
    if (!group) {
      return;
    }

    // 检查是否已满员
    if (group.joined >= group.total) {
      wx.showToast({ title: '该分组已满员', icon: 'none' });
      return;
    }

    // 检查当前用户是否已报名该分组
    const currentUserId = getCurrentUserId();
    const userRegInGroup = allRegistrations.find(
      r => r.userId === currentUserId && r.groupId === groupId
    );
    const isRegistered = !!userRegInGroup;

    // 获取该分组的自定义字段
    const customFields = group.customFields || this.data.detail.customFields || [
      { id: 'name', label: '昵称', required: true, desc: '默认获取微信昵称，可修改', isCustom: false },
      { id: 'mobile', label: '联系方式', required: true, desc: '用于联系参与者', isCustom: false }
    ];

    // 初始化表单数据
    const formData = {};
    customFields.forEach(field => {
      formData[field.id] = '';
    });

    this.setData({
      selectedGroupId: groupId,
      showGroupSelection: false,
      customFields,
      formData,
      displayRequirements: group.requirements || detail.requirements || '',
      displayDescription: group.description || detail.description || '',
      isRegistered,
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
    this.loadLatestRegistrationInfo();
  },

  // 返回分组选择
  backToGroupSelection() {
    this.setData({
      showGroupSelection: true,
      selectedGroupId: null,
      agree: false,
      displayRequirements: '',
      displayDescription: '',
      lastRegistration: null,
      lastRegistrationSyncValues: {},
      lastRegistrationSyncCount: 0,
      lastRegistrationTimeText: '',
      showLastRegistrationSync: false,
      loadingLastRegistration: false
    });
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
      console.log('获取手机号成功:', e.detail);
      wx.showToast({ title: '获取成功', icon: 'success' });
    } else {
      console.log('获取手机号失败:', e.detail);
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

               // 清除活动详情缓存
               const { requestCache } = require('../../utils/request-manager.js');
               const detailCacheKey = requestCache.generateKey(`/api/activities/${id}`, {});
               requestCache.clear(detailCacheKey);

               // 分享进入时，详情接口缓存key会携带 from/shareToken 参数，需要一并清理
               if (this.data.fromShare) {
                 const shareParams = { from: 'share' };
                 if (this.data.shareToken) shareParams.shareToken = this.data.shareToken;
                 const shareDetailCacheKey = requestCache.generateKey(`/api/activities/${id}`, shareParams);
                 requestCache.clear(shareDetailCacheKey);
               }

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
            console.error('取消报名失败:', err);
            wx.showToast({ title: '取消失败，请重试', icon: 'none' });
          }
        }
      }
    });
  },

  // 提交报名
  async submit() {
    const { id, detail, formData, isRegistered, isFull, selectedGroupId, isEditMode, isSupplementMode } = this.data;

    if (isEditMode) {
      if (!this.validateForm()) {
        return;
      }
      this.performUpdate(id, formData);
      return;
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

    // 校验报名截止时间
    const deadlineCheck = isBeforeRegisterDeadline(detail.registerDeadline);
    if (!isSupplementMode && !deadlineCheck.valid) {
      wx.showToast({
        title: deadlineCheck.message,
        icon: 'none',
        duration: 2500
      });
      return;
    }

    // 检查是否已满员
    if (isFull) {
      wx.showToast({ title: '活动已满员', icon: 'none' });
      return;
    }

    // 如果有分组，检查分组是否已满员
    if (detail.hasGroups && selectedGroupId) {
      const group = detail.groups.find(g => g.id === selectedGroupId);
      if (group && group.joined >= group.total) {
        wx.showToast({ title: '该分组已满员', icon: 'none' });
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
      this.performSubmit(id, detail, formData, selectedGroupId);
    }
  },

  // 执行实际的报名提交
  async performUpdate(id, formData) {
    const registrationId = this.data.editRegistrationId;
    if (!registrationId) {
      wx.showToast({ title: '缺少报名记录ID', icon: 'none' });
      return;
    }

    return submitGuard.wrapAsync(
      `registration-update:${registrationId}`,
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
            const { requestCache } = require('../../utils/request-manager.js');
            requestCache.clear(requestCache.generateKey(`/api/activities/${id}`, {}));
            requestCache.clear(requestCache.generateKey(`/api/registrations/${registrationId}`, {}));
            wx.showToast({ title: '保存成功', icon: 'success' });
            setTimeout(() => wx.navigateBack(), 1200);
          } else {
            wx.showToast({ title: result.message || '保存失败', icon: 'none' });
          }
        } catch (err) {
          console.error('更新报名信息失败:', err);
          wx.showToast({ title: err.message || '保存失败，请重试', icon: 'none' });
        }
      }
    );
  },

  async performSubmit(id, detail, formData, selectedGroupId) {
    // 防重复提交：使用活动ID作为锁定标识
    const lockKey = `registration:${id}`;

    // 使用submitGuard包装提交逻辑
    return submitGuard.wrapAsync(
      lockKey,
      async () => {
        wx.showLoading({ title: '提交中...' });

        try {
          // 【修复】构建符合后端 DTO 的数据格式
          // 后端期望格式：{ activityId, groupId, name, mobile, customData }
          const { name, mobile, ...customFields } = formData;

          // 构建提交数据
          const submissionData = {
            activityId: id,
            groupId: selectedGroupId || null,
            name: name || '',
            mobile: mobile || null,
            // 将其他自定义字段打包到 customData JSON 字符串中
            customData: Object.keys(customFields).length > 0
              ? JSON.stringify(customFields)
              : null
          };

          console.log('提交报名数据:', submissionData);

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

          if (result.code === 0) {
            // 判断是否需要审核：检查活动级别或分组级别的needReview
            let needReview = detail.needReview; // 默认检查活动级别

            // 如果有分组，检查分组级别的needReview
            if (selectedGroupId && detail.hasGroups && detail.groups) {
              const selectedGroup = detail.groups.find(g => g.id === selectedGroupId);
              if (selectedGroup && selectedGroup.needReview !== undefined) {
                needReview = selectedGroup.needReview;
              }
            }

            const message = this.data.isSupplementMode ? '补录成功' : (needReview ? '报名成功，等待审核' : '报名成功');
            wx.showToast({ title: message, icon: 'success' });

             // 【修复】清除活动详情和报名列表的缓存，确保返回后显示最新数据
             const { requestCache } = require('../../utils/request-manager.js');
             // 清除活动详情缓存
             const detailCacheKey = requestCache.generateKey(`/api/activities/${id}`, {});
             requestCache.clear(detailCacheKey);
             console.log('已清除活动详情缓存:', detailCacheKey);

             // 分享进入时，详情接口缓存key会携带 from/shareToken 参数，需要一并清理
             if (this.data.fromShare) {
               const shareParams = { from: 'share' };
               if (this.data.shareToken) shareParams.shareToken = this.data.shareToken;
               const shareDetailCacheKey = requestCache.generateKey(`/api/activities/${id}`, shareParams);
               requestCache.clear(shareDetailCacheKey);
               console.log('已清除分享详情缓存:', shareDetailCacheKey);
             }

             // 延迟跳转到详情页，添加时间戳参数强制刷新
             setTimeout(() => {
               wx.redirectTo({
                 url: `/pages/activities/detail?id=${id}&t=${Date.now()}`
              });
            }, 1500);
          } else {
            // 【优化】友好的错误提示
            let errorMessage = result.message || '报名失败';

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
          console.error('报名失败:', err);

          // 【优化】更友好的错误提示
          let errorMessage = '报名失败，请重试';
          if (err.message) {
            if (err.message.includes('已报名') || err.message.includes('重复报名')) {
              errorMessage = '您已报名此活动，无需重复报名';
            } else if (err.message.includes('网络')) {
              errorMessage = '网络连接失败，请检查网络后重试';
            }
          }

          wx.showToast({
            title: errorMessage,
            icon: 'none',
            duration: 2000
          });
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
        url += `&groupId=${group.id}&groupName=${encodeURIComponent(group.name)}`;
      }
    }

    url += `&activityTitle=${encodeURIComponent(detail.title)}`;

    wx.navigateTo({ url });
  },

  // 取消
  cancel() {
    const { showGroupSelection, detail } = this.data;

    // 如果正在显示报名表单且活动有分组，返回到分组选择
    if (!showGroupSelection && detail.hasGroups) {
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
