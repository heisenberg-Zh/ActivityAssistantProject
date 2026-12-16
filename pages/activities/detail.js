// pages/activities/detail.js
const { activityAPI, registrationAPI, userAPI, favoriteAPI, activityPhotoAPI } = require('../../utils/api.js');
const { parseDate } = require('../../utils/date-helper.js');
const { isInCheckinWindow } = require('../../utils/datetime.js');
const {
  formatMoney,
  formatParticipants,
  calculateActivityStatus,
  formatActivityStatus,
  getNameInitial,
  getAvatarColor,
  fixImageUrl
} = require('../../utils/formatter.js');
const { formatDateCN, getRelativeTime, isBeforeRegisterDeadline } = require('../../utils/datetime.js');
const { openMapNavigation } = require('../../utils/location.js');
const { checkActivityViewPermission } = require('../../utils/activity-helper.js');
const { checkManagementPermission } = require('../../utils/activity-management-helper.js');
const { getActivityImage } = require('../../utils/default-images.js');
const { markActivityRead } = require('../../utils/activity-read.js');
const { clearRequestCache } = require('../../utils/api.js');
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

const formatCheckinShortTime = (dateStr) => {
  if (!dateStr) return '';
  const raw = String(dateStr);
  const date = raw.includes('T') ? new Date(raw) : new Date(raw.replace(/-/g, '/'));
  if (isNaN(date.getTime())) return '';

  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${month}-${day} ${hour}:${minute}`;
};

Page({
  data: {
    id: '',
    detail: {},
    organizer: {},
    members: [],
    allRegistrations: [], // 存储所有报名记录，用于分组筛选
    progress: 0,
    feeInfo: '',
    statusInfo: {},
    canRegister: true,
    registerButtonText: '报名', // 报名按钮文本
    canCheckin: false,
    isRegistered: false,
    isCheckedIn: false,
    checkinCheckedHint: '',
    loading: true,
    hasLoadedOnce: false,
    currentGroupIndex: 0, // 当前查看的分组索引
    currentGroupId: null, // 当前分组ID（用于分组报名信息入口）
    // 权限相关
    hasPermission: true,
    permissionDeniedTitle: '无法查看此活动',
    permissionDeniedIcon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
    permissionDeniedReason: '',
    permissionDeniedHint: '请返回后选择其他活动查看',
    fromShare: false, // 是否通过分享链接访问
    shareToken: '', // 私密活动分享token（从分享/后端获取）
    shareReady: false, // 私密活动分享token是否已就绪（未就绪时禁用分享）
    // 管理权限
    canManage: false,
    managementRole: '', // 'creator' 或 'admin'
    canEditOwnRegistration: false,
    canSupplementByCode: false,
    activityPhotos: [],
    activityPhotoCount: 0,
    activityPhotoLimit: 10,
    canManagePhotos: false,
    photoLoading: false,
    photoLoadFailed: false,
    photoUploading: false,
    photoUploadProgress: 0,
    photoUploadSummary: '',
    failedPhotoCount: 0,
    collapsedEndedInfo: false,
    collapsedGroupRules: false,
    collapsedActivityDescription: false,
    showSupplementCodeModal: false,
    supplementCodeInput: '',
    supplementCodeError: '',
    supplementCodeChecking: false,
    // 收藏相关
    isFavorited: false // 是否已收藏
  },

  onOrganizerAvatarError() {
    if (this.data.organizer && this.data.organizer.avatar) {
      this.setData({ 'organizer.avatar': '' });
    }
  },

  onMemberAvatarError(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= this.data.members.length) return;
    const members = this.data.members.slice();
    members[index] = { ...members[index], avatar: '' };
    this.setData({ members });
  },

  noop() {},

  buildDetailErrorState(message) {
    const text = String(message || '加载失败');

    if (text.includes('已下架')) {
      return {
        title: '活动暂不可查看',
        icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
        reason: '该活动已由管理员下架，暂不对外展示。',
        hint: '如需了解活动情况，请联系活动组织者。',
        modalTitle: '活动暂不可查看',
        modalContent: '该活动已由管理员下架，暂不对外展示。'
      };
    }

    if (text.includes('私密活动已结束') || (text.includes('私密活动') && text.includes('已结束'))) {
      return {
        title: '活动已结束',
        icon: '/images/ui-icons-mini/refresh-v2/clock-gray.png',
        reason: '该私密活动已结束，仅活动相关人员可继续查看。',
        hint: '如你已参加该活动，请从「我的活动」进入查看。',
        modalTitle: '活动已结束',
        modalContent: '该私密活动已结束，仅活动相关人员可继续查看。'
      };
    }

    if (text.includes('分享链接无效')) {
      return {
        title: '链接不可用',
        icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
        reason: '当前分享链接无效，请联系活动组织者重新分享。',
        hint: '请确认你打开的是最新的活动分享链接。',
        modalTitle: '链接不可用',
        modalContent: '当前分享链接无效，请联系活动组织者重新分享。'
      };
    }

    if (text.includes('分享链接') && text.includes('失效')) {
      return {
        title: '链接已失效',
        icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
        reason: '该活动已结束，当前分享链接已失效。',
        hint: '如需查看活动记录，请联系活动组织者。',
        modalTitle: '链接已失效',
        modalContent: '该活动已结束，当前分享链接已失效。'
      };
    }

    if (text.includes('请先登录')) {
      return {
        title: '需要登录',
        icon: '/images/ui-icons-mini/refresh-v2/users-green.png',
        reason: '请先登录后查看该活动。',
        hint: '登录后可确认你的活动参与身份。',
        modalTitle: '需要登录',
        modalContent: '请先登录后查看该活动。',
        requireLogin: true
      };
    }

    if (text.includes('活动不存在') || text.includes('已被删除') || text.includes('已删除')) {
      return {
        title: '活动不存在',
        icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
        reason: '该活动可能已被删除或链接已失效。',
        hint: '可以返回后浏览其他活动。',
        modalTitle: '活动不存在',
        modalContent: '该活动可能已被删除或链接已失效。'
      };
    }

    if (text.includes('私密活动') || text.includes('无权访问') || text.includes('无权查看')) {
      return {
        title: '私密活动',
        icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
        reason: '该活动为私密活动，请通过组织者分享的有效入口查看。',
        hint: '如你已报名或参与管理，请登录对应账号后再查看。',
        modalTitle: '私密活动',
        modalContent: '该活动为私密活动，请通过组织者分享的有效入口查看。'
      };
    }

    return {
      title: '加载失败',
      icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
      reason: text || '活动详情加载失败，请稍后重试。',
      hint: '请检查网络后重试，或返回活动列表。',
      modalTitle: '加载失败',
      modalContent: text || '活动详情加载失败，请稍后重试。'
    };
  },

  showDetailError(errorState) {
    const state = errorState || this.buildDetailErrorState('加载失败');
    this.setData({
      hasPermission: false,
      permissionDeniedTitle: state.title,
      permissionDeniedIcon: state.icon,
      permissionDeniedReason: state.reason,
      permissionDeniedHint: state.hint,
      loading: false
    });

    wx.showModal({
      title: state.modalTitle,
      content: state.modalContent,
      showCancel: !!state.requireLogin,
      confirmText: state.requireLogin ? '去登录' : '我知道了',
      cancelText: '暂不',
      confirmColor: '#3b82f6',
      success: (res) => {
        if (state.requireLogin && res.confirm) {
          wx.navigateTo({ url: '/pages/auth/login' });
        }
      }
    });
  },

  onLoad(query) {
    // 确保ID是字符串类型，并去除可能的空格
    const id = String(query.id || 'a1').trim();
    const fromShare = query.from === 'share'; // 检查是否通过分享链接访问
    const shareToken = query.shareToken ? String(query.shareToken).trim() : '';

    console.log('详情页接收到的原始 query:', query);
    console.log('处理后的活动 ID:', id, '类型:', typeof id);
    console.log('是否通过分享访问:', fromShare);

    // 私密活动的分享需要 shareToken；未准备好时先隐藏分享入口
    try {
      wx.hideShareMenu();
    } catch (e) {}

    this.setData({ id, fromShare, shareToken, shareReady: false });
    markActivityRead(id);
    this.loadActivityDetail(id);
  },

  onShow() {
    if (this.data.id && this.data.hasLoadedOnce && !this.data.loading) {
      const currentUserId = app.checkLoginStatus() ? (app.globalData.currentUserId || '') : '';
      let preferredGroupId = this.data.currentGroupId;
      if (this._loadedUserId !== currentUserId) {
        clearRequestCache();
        this._sessionGeneration = (this._sessionGeneration || 0) + 1;
        preferredGroupId = null;
        this.setData({
          loading: true,
          hasLoadedOnce: false,
          hasPermission: true,
          detail: {},
          organizer: {},
          members: [],
          allRegistrations: [],
          isRegistered: false,
          isCheckedIn: false,
          canManage: false,
          managementRole: '',
          isFavorited: false,
          activityPhotos: [],
          activityPhotoCount: 0,
          canManagePhotos: false,
          isApproved: false
        });
      }
      this.loadActivityDetail(this.data.id, { preferredGroupId });
    }
  },

  // 加载活动详情
  async loadActivityDetail(id, options = {}) {
    const preferredGroupId = Object.prototype.hasOwnProperty.call(options, 'preferredGroupId')
      ? options.preferredGroupId
      : this.data.currentGroupId;
    const generation = (this._sessionGeneration || 0) + 1;
    this._sessionGeneration = generation;
    const requestToken = wx.getStorageSync('token') || '';
    const requestUserId = app.checkLoginStatus() ? (app.globalData.currentUserId || '') : '';
    try {
      wx.showLoading({ title: '加载中...' });

      // ========== 【关键】检查登录状态 ==========
      // 如果用户未登录，不应该使用默认的 'u1'，而应该使用 null
      const isLoggedIn = app.checkLoginStatus();
      let currentUserId = null;

      if (isLoggedIn) {
        // 已登录，获取当前用户ID
        currentUserId = app.globalData.currentUserId;

        // 【修复】如果 currentUserId 为空或为默认测试值，尝试从存储读取
        if (!currentUserId || currentUserId === 'u1') {
          console.warn('⚠️ app.globalData.currentUserId 无效，尝试从存储读取');
          try {
            const { getSecureStorage } = require('../../utils/security.js');
            currentUserId = getSecureStorage('currentUserId');
            console.log('✅ 从存储读取到 currentUserId:', currentUserId);
          } catch (err) {
            currentUserId = wx.getStorageSync('currentUserId');
            console.log('✅ 从普通存储读取到 currentUserId:', currentUserId);
          }

          // 更新全局数据
          if (currentUserId && currentUserId !== 'u1') {
            app.globalData.currentUserId = currentUserId;
          }
        }
      }

      console.log('用户登录状态:', isLoggedIn, '当前用户ID:', currentUserId);
      // ========== 登录状态检查结束 ==========

      // 分享进入：未登录先拦截（避免直接展示“加载失败”）
      if (this.data.fromShare && !isLoggedIn) {
        wx.hideLoading();
        this.setData({ loading: false });
        wx.showModal({
          title: '需要登录',
          content: '请先登录后查看该活动',
          confirmText: '去登录',
          cancelText: '暂不',
          confirmColor: '#3b82f6',
          success: (res) => {
            if (res.confirm) {
              wx.navigateTo({ url: '/pages/auth/login' });
            } else {
              this.goBack();
            }
          }
        });
        return;
      }

      const detailParams = {};
      if (this.data.fromShare) detailParams.from = 'share';
      if (this.data.shareToken) detailParams.shareToken = this.data.shareToken;

      // 并行请求活动详情和报名记录
      const [detailResult, registrationsResult] = await Promise.all([
        activityAPI.getDetail(id, detailParams),
        registrationAPI.getByActivity(id, { page: 0, size: 100 })
      ]);

      if (generation !== this._sessionGeneration) {
        wx.hideLoading();
        return;
      }
      if ((wx.getStorageSync('token') || '') !== requestToken || (app.checkLoginStatus() ? (app.globalData.currentUserId || '') : '') !== requestUserId) {
        this.setData({ loading: false, hasLoadedOnce: false, detail: {}, organizer: {}, members: [], allRegistrations: [], isRegistered: false, isCheckedIn: false, canManage: false, isFavorited: false });
        wx.hideLoading();
        return;
      }

      // 检查API响应
      if (detailResult.code !== 0) {
        throw new Error(detailResult.message || '获取活动详情失败');
      }

      const detail = detailResult.data;

      if (!detail) {
        wx.hideLoading();
        wx.showToast({ title: '活动不存在', icon: 'none' });
        return;
      }

      // 私密活动：确保 shareToken 就绪后再开放分享（避免分享出去的链接不带 token）
      await this.ensurePrivateShareTokenReady(detail, id, isLoggedIn);

      // 【调试】输出活动详细数据，帮助排查问题
      console.log('===== 活动详情数据 =====');
      console.log('活动标题:', detail.title);
      console.log('活动ID:', detail.id);
      console.log('total字段:', detail.total, '类型:', typeof detail.total);
      console.log('joined字段:', detail.joined, '类型:', typeof detail.joined);
      console.log('hasGroups:', detail.hasGroups);
      if (detail.groups) {
        console.log('分组数据:', JSON.stringify(detail.groups));
      }
      console.log('======================');

      console.log('成功加载活动详情:', detail.title);

      // ========== 权限检查 ==========
      // 获取当前用户的报名记录（从活动报名列表中筛选）
      const allRegistrations = registrationsResult.code === 0
        ? (registrationsResult.data.content || registrationsResult.data || [])
        : [];
      const currentUserRegistrations = allRegistrations.filter(r => r.userId === currentUserId);

      console.log('当前用户的报名记录:', currentUserRegistrations);

      // 检查用户是否有权查看此活动（私密活动等）
      const permissionCheck = checkActivityViewPermission(
        detail,
        currentUserId,
        currentUserRegistrations, // 传入当前用户的报名记录
        this.data.fromShare
      );

      console.log('权限检查结果:', permissionCheck);

      // 如果没有权限，显示无权限页面
      if (!permissionCheck.hasPermission) {
        wx.hideLoading();
        this.showDetailError(this.buildDetailErrorState(permissionCheck.reason));
        return;
      }
      // ========== 权限检查结束 ==========

      // 获取组织者信息
      let organizerInfo = {
        id: detail.organizerId,
        name: detail.organizerName || '组织者',
        avatar: fixImageUrl(detail.organizerAvatar || '')
      };

      // 尝试获取组织者详细信息
      try {
        const organizerResult = await userAPI.getUserInfo(detail.organizerId);
        if (organizerResult.code === 0 && organizerResult.data) {
          const organizerData = organizerResult.data;
          const organizerName = organizerData.nickname || organizerData.name || organizerInfo.name;
          const organizerAvatar = fixImageUrl(
            organizerData.avatar ||
            organizerData.avatarUrl ||
            organizerData.avatar_url ||
            organizerInfo.avatar ||
            ''
          );

          organizerInfo = {
            ...organizerInfo,
            ...organizerData,
            name: organizerName,
            avatar: organizerAvatar,
            initial: getNameInitial(organizerName),
            bgColor: getAvatarColor(organizerName)
          };
        }
      } catch (err) {
        console.warn('获取组织者信息失败，使用默认信息:', err);
        organizerInfo = {
          ...organizerInfo,
          initial: getNameInitial(organizerInfo.name),
          bgColor: getAvatarColor(organizerInfo.name)
        };
      }

      // 【修复】分离已审核报名记录（用于显示）和所有报名记录（用于判断isRegistered）
      // 显示用的报名记录：只显示已通过审核的
      const activityRegs = allRegistrations.filter(r => r.status === 'approved');
      // 判断用的报名记录：包含所有状态（approved, pending, rejected）
      const allStatusRegs = allRegistrations;

      // 首次进入默认显示第一个分组；页面从子页面返回刷新时尽量恢复原分组。
      const groups = detail.hasGroups && Array.isArray(detail.groups) ? detail.groups : [];
      const restoredGroupIndex = preferredGroupId === null || preferredGroupId === undefined
        ? -1
        : groups.findIndex(group => String(group.id) === String(preferredGroupId));
      const currentGroupIndex = restoredGroupIndex >= 0 ? restoredGroupIndex : 0;
      const currentGroupId = groups.length > 0 ? groups[currentGroupIndex].id : null;

      const filteredRegs = currentGroupId
        ? activityRegs.filter(r => r.groupId === currentGroupId)
        : activityRegs;

      const members = filteredRegs.map(reg => ({
        id: reg.userId,
        name: reg.name, // 使用报名时填写的昵称
        avatar: fixImageUrl(reg.userAvatar || ''), // 使用用户头像（如果后端返回）并修复URL
        initial: getNameInitial(reg.name), // 生成首字母用于头像显示
        bgColor: getAvatarColor(reg.name), // 生成背景色
        groupId: reg.groupId
      }));

      // 存储所有报名记录，用于分组切换时筛选
      const allApprovedRegs = activityRegs;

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

      // 动态计算活动状态（根据时间）
      const dynamicStatus = calculateActivityStatus(detail);
      const statusInfo = formatActivityStatus(dynamicStatus);

      // 判断是否可以报名
      // 【修复】不再使用parseDate处理截止时间，避免null值被错误处理为当前时间
      const now = new Date();

      // 检查报名截止时间
      let isBeforeDeadline = true;  // 默认允许报名
      if (detail.registerDeadline) {
        // 【修复】直接使用ISO格式，现代浏览器都支持
        // 不再使用 replace(/-/g, '/') 转换，避免破坏ISO格式
        let deadlineStr = detail.registerDeadline;

        // 如果缺少秒数，补充 :00
        if (deadlineStr.length === 16 && deadlineStr.includes('T')) {
          deadlineStr += ':00';
        }

        const deadline = new Date(deadlineStr);
        isBeforeDeadline = now < deadline;

        console.log('报名截止时间检查:', {
          registerDeadline: detail.registerDeadline,
          deadlineStr: deadlineStr,
          now: now.toISOString(),
          deadline: deadline.toISOString(),
          isBeforeDeadline,
          nowTime: now.getTime(),
          deadlineTime: deadline.getTime(),
          isValidDate: !isNaN(deadline.getTime())
        });
      } else {
        console.log('未设置报名截止时间，默认允许报名');
      }

      // 【修复】增加对total字段的有效性检查,防止因total为null/undefined/0导致误判
      // 如果 total 无效（null/undefined/0），视为没有人数限制，允许报名
      const hasValidTotal = detail.total && detail.total > 0;
      let hasCapacity = true;  // 默认允许报名

      if (hasValidTotal) {
        // 只有在 total 有效的情况下才检查容量
        hasCapacity = (detail.joined || 0) < detail.total;
      } else {
        // total 无效时，记录警告但仍允许报名（避免误判为满员）
        console.warn('活动人数上限配置异常:', {
          activityId: detail.id,
          title: detail.title,
          total: detail.total,
          joined: detail.joined
        });
      }

      const canRegister = isBeforeDeadline && hasCapacity;

      // 计算报名按钮文本（用于显示截止原因）
      let registerButtonText = '报名';
      if (!canRegister) {
        if (!isBeforeDeadline) {
          registerButtonText = '报名已截止';
        } else if (!hasCapacity) {
          registerButtonText = '活动已满员';
        }
      }

      console.log('canRegister计算:', {
        isBeforeDeadline,
        hasValidTotal,
        hasCapacity,
        canRegister
      });

      // 判断是否可以签到（活动开始前30分钟 至 活动结束时间）
      const needCheckin = detail.needCheckin !== false;
      const canCheckin = needCheckin && isInCheckinWindow(detail.startTime, 30, detail.endTime);

      // 【调试】输出签到相关的状态信息
      console.log('===== 签到状态调试 =====');
      console.log('活动标题:', detail.title);
      console.log('活动状态 (dynamicStatus):', dynamicStatus);
      console.log('开始时间 (startTime):', detail.startTime);
      console.log('结束时间 (endTime):', detail.endTime);
      console.log('当前时间:', new Date().toISOString());
      console.log('canCheckin (签到时间窗口):', canCheckin);
      console.log('isApproved (是否已审核通过):', isApproved);
      console.log('isRegistered (是否已报名):', isRegistered);
      console.log('是否显示签到按钮:', isApproved && dynamicStatus === '进行中');
      console.log('======================');

      // 【新增】生成签到时间提示
      let checkinTimeHint = '';
      if (needCheckin && !canCheckin && detail.startTime) {
        const now = new Date();
        const startTime = new Date(detail.startTime);
        const checkinStartTime = new Date(startTime.getTime() - 30 * 60 * 1000); // 开始前30分钟
        const endTime = detail.endTime ? new Date(detail.endTime) : null;

        if (now < checkinStartTime) {
          // 签到未开始
          const minutes = Math.ceil((checkinStartTime - now) / (60 * 1000));
          if (minutes > 60) {
            const hours = Math.floor(minutes / 60);
            checkinTimeHint = `签到将在活动开始前30分钟开放（约${hours}小时后）`;
          } else {
            checkinTimeHint = `签到将在活动开始前30分钟开放（约${minutes}分钟后）`;
          }
        } else if (endTime && now > endTime) {
          // 签到已结束
          checkinTimeHint = '签到时间已过';
        }
      }

      // ========== 【关键】检查当前用户是否已报名 ==========
      // 【修复】使用 allStatusRegs 而不是 activityRegs，确保能检测到 pending 状态的报名
      let isRegistered = false;
      let isApproved = false;  // 【新增】是否已审核通过
      let currentUserRegistration = null;  // 【新增】保存当前用户的报名记录
      if (currentUserId) {
        // 只有登录用户才检查是否已报名（包含所有状态）
        currentUserRegistration = allStatusRegs.find(r =>
          r.userId === currentUserId &&
          (r.status === 'approved' || r.status === 'pending')
        );
        isRegistered = !!currentUserRegistration;
        // 只有审核通过的用户才算真正"已批准"，可以签到
        isApproved = currentUserRegistration && currentUserRegistration.status === 'approved';
      }
      console.log('是否已报名:', isRegistered, '是否已审核通过:', isApproved, '(登录状态:', !!currentUserId, ')');
      if (currentUserRegistration) {
        console.log('当前用户的报名ID:', currentUserRegistration.id, '状态:', currentUserRegistration.status);
      }
      // ========== 报名状态检查结束 ==========

      let isCheckedIn = false;
      let checkinCheckedHint = '';
      if (currentUserRegistration) {
        const checkinStatus = currentUserRegistration.checkinStatus;
        const checkinTime = currentUserRegistration.checkinTime;
        isCheckedIn = needCheckin && (checkinStatus === 'checked' || checkinStatus === 'late' || !!checkinTime);
        if (isCheckedIn) {
          const shortTime = formatCheckinShortTime(checkinTime);
          checkinCheckedHint = shortTime ? `已于 ${shortTime} 签到` : '已完成签到';
        }
      }

      // 检查管理权限（只有登录用户才能管理）
      const managementPermission = currentUserId
        ? checkManagementPermission(detail, currentUserId)
        : { hasPermission: false, role: '' };

      // 判断是否可以查看联系方式
      // 规则：已报名且审核通过的用户、管理员、组织者都可以查看
      // 游客无法查看联系方式
      const isOrganizer = currentUserId && currentUserId === detail.organizerId;
      const isAdministrator = currentUserId && detail.administrators && detail.administrators.some(admin => (admin.id || admin.userId) === currentUserId);
      // 联系方式查看口径：仅审核通过(approved)的报名者 / 组织者 / 管理员可见（pending 不算）
      const canViewContact = currentUserId && (isApproved || isOrganizer || isAdministrator || managementPermission.hasPermission);

      // 检查是否已收藏（从后端API获取）
      let isFavorited = false;
      if (currentUserId) {
        try {
          const favoriteResult = await favoriteAPI.checkFavorited(id);
          if (favoriteResult.code === 0) {
            isFavorited = favoriteResult.data?.favorited || false;
          }
        } catch (err) {
          console.warn('检查收藏状态失败，使用默认值false:', err);
        }
      }

      // 组装 extra 额外信息对象
      const extra = {
        organizer: organizerInfo.name,
        organizerInitial: organizerInfo.initial,
        deadline: detail.registerDeadline || '活动开始前',
        addressDetail: detail.address || '详细地址待确定',
        feeInfo: feeInfo,
        activityId: detail.id
      };

      // 公开/私密标识（两种都显示；兼容布尔/字符串/数字；默认按“公开”处理，除非明确为 false）
      const normalizedIsPublic = !(detail.isPublic === false || detail.isPublic === 'false' || detail.isPublic === 0);
      const isHidden = detail.isHidden === true || detail.isHidden === 'true' || detail.isHidden === 1;
      const privacyText = isHidden ? '已下架' : (normalizedIsPublic ? '公开' : '私密');
      const privacyClass = isHidden ? 'hidden' : (normalizedIsPublic ? 'public' : 'private');

      // 设置活动详情（使用动态计算的状态）
      const enrichedDetail = {
        ...detail,
        status: dynamicStatus, // 使用动态计算的状态
        statusClass: getStatusClass(dynamicStatus), // 添加状态CSS类名
        imageUrl: getActivityImage(detail.image, detail.type), // 添加图片URL（自定义或默认）
        privacyText,
        privacyClass
      };

      const activityEndTime = detail.endTime ? parseDate(detail.endTime) : null;
      const activityEndedForEdit = dynamicStatus === '已结束'
        || (activityEndTime && Date.now() > activityEndTime.getTime());
      const canEditOwnRegistration = !!(
        isRegistered
        && currentUserRegistration
        && currentUserRegistration.id
        && !activityEndedForEdit
        && dynamicStatus !== '已取消'
      );
      const canSupplementByCode = !isRegistered && dynamicStatus === '进行中' && detail.status !== 'cancelled';

      this.setData({
        detail: enrichedDetail,
        organizer: organizerInfo,
        members,
        allRegistrations: allApprovedRegs, // 存储所有已审核通过的报名记录
        progress,
        feeInfo,
        extra,
        statusInfo,
        canRegister,
        registerButtonText, // 报名按钮文本
        canCheckin,
        checkinTimeHint, // 【新增】签到时间提示
        isRegistered,
        isApproved,  // 【新增】是否已审核通过（用于控制签到功能显示）
        isCheckedIn,
        checkinCheckedHint,
        currentUserRegistration,  // 【新增】保存当前用户的报名记录
        hasLoadedOnce: true,
        currentGroupIndex,
        currentGroupId,
        canManage: managementPermission.hasPermission,
        managementRole: managementPermission.role || '',
        canEditOwnRegistration,
        canSupplementByCode,
        canViewContact, // 是否可以查看联系方式
        activityPhotos: [],
        activityPhotoCount: 0,
        canManagePhotos: managementPermission.hasPermission,
        collapsedEndedInfo: dynamicStatus === '已结束',
        collapsedGroupRules: dynamicStatus === '已结束',
        collapsedActivityDescription: dynamicStatus === '已结束',
        isFavorited, // 是否已收藏
        loading: false
      });
      this._loadedUserId = requestUserId;

      wx.hideLoading();
      if (managementPermission.hasPermission || isApproved) {
        this.loadActivityPhotos(id);
      }
    } catch (err) {
      wx.hideLoading();
      if (generation !== this._sessionGeneration) return;
      if ((wx.getStorageSync('token') || '') !== requestToken || (app.checkLoginStatus() ? (app.globalData.currentUserId || '') : '') !== requestUserId) {
        this.setData({ loading: false, hasLoadedOnce: false, detail: {}, organizer: {}, members: [], allRegistrations: [], isRegistered: false, isCheckedIn: false, canManage: false, isFavorited: false });
        return;
      }
      console.error('加载活动详情失败:', err);

      const message = (err && err.message) ? String(err.message) : '加载失败';

      this.showDetailError(this.buildDetailErrorState(message));
    }
  },

  async loadActivityPhotos(activityId = this.data.id) {
    if (!activityId || (!this.data.canManagePhotos && !this.data.isApproved)) return;
    const requestUserId = app.globalData.currentUserId || '';
    const requestToken = wx.getStorageSync('token') || '';
    this.setData({ photoLoading: true, photoLoadFailed: false });
    try {
      const response = await activityPhotoAPI.list(activityId);
      if (requestUserId !== (app.globalData.currentUserId || '')
        || requestToken !== (wx.getStorageSync('token') || '')) return;
      if (!response || response.code !== 0 || !response.data) return;
      const photos = Array.isArray(response.data.photos) ? response.data.photos : [];
      const photosWithLocalImages = await Promise.all(photos.map(async (photo) => {
        try {
          const displayUrl = await activityPhotoAPI.downloadImage(photo.imageUrl);
          return { ...photo, displayUrl };
        } catch (error) {
          console.warn('加载活动记录图片失败:', photo.id, error);
          return { ...photo, displayUrl: '' };
        }
      }));
      if (requestUserId !== (app.globalData.currentUserId || '')
        || requestToken !== (wx.getStorageSync('token') || '')) return;
      this.setData({
        activityPhotos: photosWithLocalImages,
        activityPhotoCount: Number(response.data.count) || photos.length,
        activityPhotoLimit: Number(response.data.limit) || 10,
        canManagePhotos: response.data.canManage === true,
        photoLoading: false,
        photoLoadFailed: false
      });
    } catch (error) {
      console.warn('加载活动记录失败:', error);
      if (requestUserId === (app.globalData.currentUserId || '')
        && requestToken === (wx.getStorageSync('token') || '')) {
        this.setData({ photoLoading: false, photoLoadFailed: true });
      }
    }
  },

  retryLoadActivityPhotos() {
    this.loadActivityPhotos(this.data.id);
  },

  toggleEndedInfo() {
    if (this.data.detail.status !== '已结束') return;
    this.setData({ collapsedEndedInfo: !this.data.collapsedEndedInfo });
  },

  toggleGroupRules() {
    if (this.data.detail.status !== '已结束') return;
    this.setData({ collapsedGroupRules: !this.data.collapsedGroupRules });
  },

  toggleActivityDescription() {
    if (this.data.detail.status !== '已结束') return;
    this.setData({ collapsedActivityDescription: !this.data.collapsedActivityDescription });
  },

  async addActivityPhotos() {
    if (!this.data.canManagePhotos || this.data.photoUploading) return;
    const remaining = Math.max(0, this.data.activityPhotoLimit - this.data.activityPhotoCount);
    if (!remaining) {
      wx.showToast({ title: '活动记录已达10张上限', icon: 'none' });
      return;
    }
    wx.showActionSheet({
      itemList: ['拍照', '从相册选择'],
      success: (result) => this.chooseActivityPhotos(result.tapIndex === 0 ? 'camera' : 'album', remaining),
      fail: () => {}
    });
  },

  chooseActivityPhotos(sourceType, remaining) {
    wx.chooseMedia({
      count: Math.min(remaining, 9),
      mediaType: ['image'],
      sourceType: [sourceType],
      sizeType: ['compressed'],
      success: async (result) => {
        const files = Array.isArray(result.tempFiles) ? result.tempFiles : [];
        if (!files.length) return;
        await this.uploadActivityPhotoBatch(files.slice(0, remaining));
      },
      fail: (error) => {
        if (error && !String(error.errMsg || '').includes('cancel')) {
          wx.showToast({ title: '无法获取图片，请重试', icon: 'none' });
        }
      }
    });
  },

  async compressActivityPhoto(filePath) {
    const getFileSize = (path) => new Promise((resolve) => {
      wx.getFileInfo({ filePath: path, success: (result) => resolve(result.size || 0), fail: () => resolve(0) });
    });
    let compressedPath = filePath;
    let size = await getFileSize(compressedPath);
    for (const quality of [80, 65, 50, 35]) {
      if (size > 1024 * 1024 && typeof wx.compressImage === 'function') {
        try {
          const result = await new Promise((resolve, reject) => wx.compressImage({
            src: compressedPath, quality,
            success: resolve,
            fail: reject
          }));
          compressedPath = result.tempFilePath || compressedPath;
          size = await getFileSize(compressedPath);
        } catch (error) {
          break;
        }
      }
    }
    if (size > 1024 * 1024) throw new Error('图片压缩后仍超过1MB，请换一张图片或使用其他压缩方式');
    return compressedPath;
  },

  async uploadActivityPhotoBatch(files) {
    if (!this.data.canManagePhotos || this.data.photoUploading) return;
    this.setData({ photoUploading: true, photoUploadProgress: 0, photoUploadSummary: `准备上传 ${files.length} 张图片` });
    let succeeded = 0;
    const failures = [];
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        this.setData({
          photoUploadProgress: Math.round((index / files.length) * 100),
          photoUploadSummary: `正在上传第 ${index + 1}/${files.length} 张`
        });
        try {
          const compressedPath = await this.compressActivityPhoto(file.tempFilePath);
          await activityPhotoAPI.upload(this.data.id, compressedPath, (progress) => {
            const overall = Math.round(((index + progress / 100) / files.length) * 100);
            this.setData({ photoUploadProgress: overall });
          });
          succeeded += 1;
        } catch (error) {
          failures.push({ file, message: error.message || '上传失败' });
        }
      }
      await this.loadActivityPhotos(this.data.id);
      if (failures.length) {
        this._failedActivityPhotoFiles = failures.map((item) => item.file);
        this.setData({ photoUploadSummary: `已完成 ${succeeded} 张，${failures.length} 张失败`, failedPhotoCount: failures.length });
        wx.showModal({
          title: '部分图片未上传',
          content: `${succeeded} 张已保存，${failures.length} 张失败。您可以重新选择失败图片后再试。`,
          showCancel: false,
          confirmText: '知道了'
        });
      } else {
        this._failedActivityPhotoFiles = [];
        this.setData({ failedPhotoCount: 0 });
        this.setData({ photoUploadProgress: 100, photoUploadSummary: `已成功添加 ${succeeded} 张` });
        wx.showToast({ title: `已添加${succeeded}张图片`, icon: 'success' });
      }
    } finally {
      if (this.data.failedPhotoCount > 0) {
        this.setData({ photoUploading: false });
      } else {
        setTimeout(() => this.setData({ photoUploading: false, photoUploadSummary: '' }), 1200);
      }
    }
  },

  retryFailedActivityPhotos() {
    const files = this._failedActivityPhotoFiles || [];
    this._failedActivityPhotoFiles = [];
    this.setData({ failedPhotoCount: 0, photoUploadSummary: '' });
    if (files.length) this.uploadActivityPhotoBatch(files);
  },

  previewActivityPhoto(event) {
    const index = Number(event.currentTarget.dataset.index);
    const urls = this.data.activityPhotos.map((photo) => photo.displayUrl).filter(Boolean);
    const currentPhoto = this.data.activityPhotos[index];
    const current = currentPhoto && currentPhoto.displayUrl;
    if (!current) return;
    wx.previewImage({ current, urls });
  },

  deleteActivityPhoto(event) {
    if (!this.data.canManagePhotos) return;
    const photoId = String(event.currentTarget.dataset.id || '');
    const photo = this.data.activityPhotos.find((item) => item.id === photoId);
    if (!photoId || !photo) return;
    wx.showModal({
      title: '删除这张活动记录？',
      content: '删除后该图片将从活动记录中移除，其他活动成员也将无法查看。',
      confirmText: '删除',
      confirmColor: '#d64b45',
      success: async (result) => {
        if (!result.confirm) return;
        try {
          const response = await activityPhotoAPI.remove(this.data.id, photoId);
          if (!response || response.code !== 0) throw new Error(response?.message || '删除失败');
          this.setData({
            activityPhotos: this.data.activityPhotos.filter((item) => item.id !== photoId),
            activityPhotoCount: Math.max(0, this.data.activityPhotoCount - 1)
          });
          wx.showToast({ title: '已删除', icon: 'success' });
        } catch (error) {
          wx.showToast({ title: error.message || '删除失败，请重试', icon: 'none' });
        }
      }
    });
  },

  // 私密活动：拉取 shareToken 并控制分享入口
  async ensurePrivateShareTokenReady(detail, activityId, isLoggedIn) {
    // 公共活动：直接开放分享
    if (!detail || detail.isPublic !== false) {
      this.setData({ shareReady: true });
      try {
        wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
      } catch (e) {}
      return;
    }

    // 私密活动必须登录后才允许分享
    if (!isLoggedIn) {
      this.setData({ shareReady: false });
      try { wx.hideShareMenu(); } catch (e) {}
      return;
    }

    // 已有 token：直接开放
    if (this.data.shareToken && String(this.data.shareToken).trim().length > 0) {
      this.setData({ shareReady: true });
      try {
        wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
      } catch (e) {}
      return;
    }

    // 需要向后端获取 token
    try {
      const res = await activityAPI.getShareToken(activityId);
      if (res && res.code === 0 && res.data) {
        this.setData({ shareToken: String(res.data), shareReady: true });
        try {
          wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] });
        } catch (e) {}
        return;
      }
    } catch (e) {}

    // 获取失败：按方案A，禁用分享并提示
    this.setData({ shareReady: false });
    try { wx.hideShareMenu(); } catch (e) {}
    wx.showToast({ title: '分享链接生成失败，请稍后重试', icon: 'none', duration: 2500 });
  },

  // 切换分组
  switchGroup(e) {
    const index = e.currentTarget.dataset.index;
    const { detail } = this.data;
    const groupId = detail && detail.groups && detail.groups[index] ? detail.groups[index].id : null;
    this.setData({ currentGroupIndex: index, currentGroupId: groupId });

    // 更新参与成员列表，显示当前分组的成员
    this.updateMembersByGroup(index);
  },

  // 进入报名管理（按当前分组范围）
  goRegistrationManagement() {
    const { id, canManage, detail, currentGroupId } = this.data;

    if (!canManage) {
      wx.showToast({ title: '无管理权限', icon: 'none' });
      return;
    }

    let url = `/pages/management/registrations?id=${id}`;
    if (detail && detail.hasGroups && currentGroupId) {
      url += `&groupId=${encodeURIComponent(currentGroupId)}`;
    }

    wx.navigateTo({ url });
  },

  // 根据分组更新参与成员列表
  updateMembersByGroup(groupIndex) {
    const { detail, allRegistrations } = this.data;

    if (!detail.hasGroups || !detail.groups || detail.groups.length === 0) {
      return;
    }

    const currentGroup = detail.groups[groupIndex];
    if (!currentGroup) return;

    // 从已存储的所有报名记录中筛选该分组的参与者
    const filteredRegs = allRegistrations.filter(r => r.groupId === currentGroup.id);

    const members = filteredRegs.map(reg => ({
      id: reg.userId,
      name: reg.name, // 使用报名时填写的昵称
      avatar: fixImageUrl(reg.userAvatar || ''), // 使用用户头像（如果后端返回）并修复URL
      initial: getNameInitial(reg.name), // 生成首字母用于头像显示
      bgColor: getAvatarColor(reg.name), // 生成背景色
      groupId: reg.groupId
    }));

    console.log(`切换到分组: ${currentGroup.name}, 成员数: ${members.length}`);
    this.setData({ members });
  },

  // 跳转报名页
  goRegister() {
    const { id, canRegister, isRegistered, detail, shareToken, fromShare, shareReady } = this.data;

    // 【调试】输出报名前的状态检查
    console.log('===== 报名状态检查 =====');
    console.log('活动标题:', detail.title);
    console.log('活动ID:', id);
    console.log('canRegister:', canRegister);
    console.log('isRegistered:', isRegistered);
    console.log('total:', detail.total);
    console.log('joined:', detail.joined);
    console.log('registerDeadline:', detail.registerDeadline);
    console.log('======================');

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

    // 私密活动：若分享 token 未就绪，避免进入报名页后再“加载失败”
    if (detail && detail.isPublic === false && (!shareReady || !shareToken)) {
      wx.showToast({ title: '分享链接生成失败，请稍后重试', icon: 'none', duration: 2000 });
      return;
    }

    // 【优先级2】检查是否已报名
    if (isRegistered) {
      wx.showToast({ title: '您已报名', icon: 'none' });
      return;
    }

    // 【优先级3】检查是否满员（在截止时间检查之前）
    if (!canRegister) {
      const { total, joined } = detail;

      // 【优化】先检查是报名截止还是人数已满
      const deadlineCheck = isBeforeRegisterDeadline(detail.registerDeadline);

      if (!deadlineCheck.valid) {
        // 报名已截止
        wx.showToast({
          title: deadlineCheck.message,
          icon: 'none',
          duration: 2500
        });
        return;
      }

      // 检查total字段是否有效
      if (!total || total <= 0) {
        wx.showModal({
          title: '活动配置异常',
          content: `活动人数上限配置错误(total: ${total}),请联系活动组织者处理。`,
          showCancel: false,
          confirmText: '我知道了'
        });
        console.error('活动人数上限异常:', { activityId: id, total, joined });
        return;
      }

      // 确实已满员
      wx.showToast({ title: `活动已满员(${joined}/${total})`, icon: 'none', duration: 2000 });
      return;
    }

    let url = `/pkg-biz/registration/index?id=${id}`;
    if (detail && detail.isPublic === false) {
      if (shareToken) url += `&shareToken=${encodeURIComponent(shareToken)}`;
      // 报名页需要与详情页一致的分享标记（用于错误提示/策略）
      if (fromShare) url += `&from=share`;
    }
    wx.navigateTo({ url });
  },

  editOwnRegistration() {
    const { id, detail, currentUserRegistration, canEditOwnRegistration, shareToken, fromShare } = this.data;
    if (!app.checkLoginStatus()) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      return;
    }

    if (!canEditOwnRegistration || !currentUserRegistration || !currentUserRegistration.id) {
      wx.showToast({ title: '当前报名信息暂不可修改', icon: 'none' });
      return;
    }

    let url = `/pkg-biz/registration/index?id=${id}&mode=edit&registrationId=${encodeURIComponent(currentUserRegistration.id)}`;
    if (detail && detail.isPublic === false) {
      if (shareToken) url += `&shareToken=${encodeURIComponent(shareToken)}`;
      if (fromShare) url += `&from=share`;
    }
    wx.navigateTo({ url });
  },

  openSupplementCodeInput() {
    const { isRegistered } = this.data;
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '现场补录需要登录后才能操作，是否前往登录？',
        confirmText: '去登录',
        cancelText: '暂不',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: '/pages/auth/login' });
        }
      });
      return;
    }
    if (isRegistered) {
      wx.showToast({ title: '您已报名，无需补录', icon: 'none' });
      return;
    }

    this.setData({
      showSupplementCodeModal: true,
      supplementCodeInput: '',
      supplementCodeError: '',
      supplementCodeChecking: false
    });
  },

  closeSupplementCodeModal() {
    if (this.data.supplementCodeChecking) return;
    this.setData({
      showSupplementCodeModal: false,
      supplementCodeInput: '',
      supplementCodeError: ''
    });
  },

  onSupplementCodeInput(e) {
    const value = String(e.detail.value || '').replace(/\D/g, '').slice(0, 4);
    this.setData({
      supplementCodeInput: value,
      supplementCodeError: ''
    });
  },

  async verifySupplementCodeInput() {
    const { id, detail, shareToken, fromShare, supplementCodeInput, supplementCodeChecking } = this.data;
    if (supplementCodeChecking) return;

    const code = String(supplementCodeInput || '').trim();
    if (!/^\d{4}$/.test(code)) {
      this.setData({ supplementCodeError: '请输入4位数字补录码' });
      return;
    }

    this.setData({ supplementCodeChecking: true, supplementCodeError: '' });
    try {
      const result = await registrationAPI.verifySupplementCode(id, code);
      const data = result && result.data ? result.data : {};
      if (!result || result.code !== 0 || !data.valid) {
        this.setData({
          supplementCodeChecking: false,
          supplementCodeError: data.message || result?.message || '补录码无效，请确认后重试'
        });
        return;
      }

      this.setData({ showSupplementCodeModal: false, supplementCodeChecking: false });
      wx.showToast({ title: data.message || '校验通过', icon: 'success', duration: 800 });

      let url = `/pkg-biz/registration/index?id=${id}&mode=supplement&supplementCode=${encodeURIComponent(code)}`;
      if (detail && detail.isPublic === false) {
        if (shareToken) url += `&shareToken=${encodeURIComponent(shareToken)}`;
        if (fromShare) url += `&from=share`;
      }

      setTimeout(() => {
        wx.navigateTo({ url });
      }, 250);
    } catch (err) {
      this.setData({
        supplementCodeChecking: false,
        supplementCodeError: err.message || '补录码校验失败，请稍后重试'
      });
    }
  },

  cancelRegistration() {
    const { id, detail } = this.data;

    // 【优先级1】先检查登录状态
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '取消报名需要登录后才能操作，是否前往登录？',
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

    // 【优先级2】校验报名截止时间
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
            // 【修复】调用真正的后端API取消报名
            const { currentUserRegistration } = this.data;

            if (!currentUserRegistration || !currentUserRegistration.id) {
              wx.hideLoading();
              wx.showToast({ title: '未找到报名记录', icon: 'none' });
              return;
            }

            console.log('准备取消报名，报名ID:', currentUserRegistration.id);

            const result = await registrationAPI.cancel(currentUserRegistration.id);

            wx.hideLoading();

            if (result.code === 0) {
              wx.showToast({ title: '已取消报名', icon: 'success' });

              // 刷新页面数据
              setTimeout(() => {
                this.loadActivityDetail(id);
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

  // 跳转签到页
  goCheckin() {
    const { id, canCheckin, detail } = this.data;

    if (detail && detail.needCheckin === false) {
      wx.showToast({ title: '本活动无需签到', icon: 'none' });
      return;
    }

    // 【优先级1】先检查登录状态
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '签到功能需要登录后才能使用，是否前往登录？',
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

    // 【优先级2】检查是否在签到时间范围内
    if (!canCheckin) {
      wx.showToast({ title: '不在签到时间范围内', icon: 'none' });
      return;
    }

    wx.navigateTo({ url: `/pkg-biz/checkin/index?id=${id}` });
  },

  // 打开地图
  openMap() {
    const { detail } = this.data;
    if (!detail.latitude || !detail.longitude) {
      wx.showToast({ title: '位置信息不完整', icon: 'none' });
      return;
    }

    openMapNavigation(
      detail.latitude,
      detail.longitude,
      detail.place,
      detail.address
    );
  },

  // 查看所有参与者
  viewAllMembers() {
    const { id, detail, currentGroupIndex, members } = this.data;

    if (members.length === 0) {
      wx.showToast({ title: '暂无参与者', icon: 'none' });
      return;
    }

    // 构建跳转参数
    let url = `/pages/participants/index?activityId=${id}`;

    // 如果有分组，传递当前分组信息
    if (detail.hasGroups && detail.groups && detail.groups.length > 0) {
      const currentGroup = detail.groups[currentGroupIndex];
      url += `&groupId=${currentGroup.id}&groupName=${encodeURIComponent(currentGroup.name)}`;
    }

    url += `&activityTitle=${encodeURIComponent(detail.title)}`;

    wx.navigateTo({ url });
  },

  // 联系组织者
  contactOrganizer() {
    const { organizer } = this.data;
    wx.showModal({
      title: '联系组织者',
      content: `组织者：${organizer.name}`,
      confirmText: '发消息',
      success: (res) => {
        if (res.confirm) {
          wx.showToast({ title: '功能开发中', icon: 'none' });
        }
      }
    });
  },

  // 编辑活动（仅组织者）
  editActivity() {
    const { id } = this.data;
    wx.navigateTo({ url: `/pages/activities/edit?id=${id}` });
  },

  // 取消活动（仅组织者）
  cancelActivity() {
    const { id } = this.data;

    wx.showModal({
      title: '取消活动',
      content: '确定要取消这个活动吗？取消后无法恢复',
      confirmText: '确定取消',
      confirmColor: '#ef4444',
      success: async (res) => {
        if (res.confirm) {
          try {
            wx.showLoading({ title: '处理中...' });

            // 调用API取消活动
            const result = await activityAPI.cancel(id);

            wx.hideLoading();

            if (result.code === 0) {
              wx.showToast({
                title: '活动已取消',
                icon: 'success',
                duration: 2000
              });

              // 延迟返回，让用户看到提示
              setTimeout(() => {
                wx.navigateBack({ delta: 1 });
              }, 1500);
            } else {
              wx.showToast({
                title: result.message || '取消失败',
                icon: 'none',
                duration: 2000
              });
            }
          } catch (err) {
            wx.hideLoading();
            console.error('取消活动失败:', err);
            wx.showToast({
              title: '操作失败，请重试',
              icon: 'none',
              duration: 2000
            });
          }
        }
      }
    });
  },

  // 跳转到管理页面
  goManagement() {
    const { id, canManage } = this.data;

    if (!canManage) {
      wx.showToast({ title: '无管理权限', icon: 'none' });
      return;
    }

    wx.navigateTo({ url: `/pages/management/index?id=${id}` });
  },

  // 返回
  goBack() {
    const pages = getCurrentPages();

    if (pages.length > 1) {
      // 有上一页，返回上一页
      wx.navigateBack({ delta: 1 });
    } else {
      // 没有上一页（通过分享等方式直接进入），跳转到活动列表
      // 优先跳转活动列表（因为是活动详情页），如果用户想回首页可以点击TabBar
      wx.switchTab({ url: '/pages/activities/list' });
    }
  },

  // 分享给好友
  onShareAppMessage() {
    const { detail, id } = this.data;

    // 构建分享标题，包含关键信息，使分享更有吸引力
    let shareTitle = detail.title || '活动详情';

    // 添加活动类型和时间信息
    if (detail.type && detail.date) {
      shareTitle = `【${detail.type}】${detail.title} | ${detail.date}`;
    } else if (detail.date) {
      shareTitle = `${detail.title} | ${detail.date}`;
    } else if (detail.type) {
      shareTitle = `【${detail.type}】${detail.title}`;
    }

    console.log('分享活动给好友:', shareTitle);

    const token = this.data.shareToken ? encodeURIComponent(this.data.shareToken) : '';
    const tokenParam = token ? `&shareToken=${token}` : '';

    return {
      title: shareTitle,
      path: `/pages/activities/detail?id=${id}&from=share${tokenParam}`, // 私密活动携带shareToken
      imageUrl: detail.poster || '' // 如果有海报图片则使用
    };
  },

  // 分享到朋友圈
  onShareTimeline() {
    const { detail, id } = this.data;

    // 朋友圈分享标题（建议简洁）
    let shareTitle = detail.title || '活动详情';
    if (detail.type) {
      shareTitle = `【${detail.type}】${detail.title}`;
    }

    // 添加关键信息到标题
    if (detail.date) {
      shareTitle += ` | ${detail.date}`;
    }

    console.log('分享活动到朋友圈:', shareTitle);

    const token = this.data.shareToken ? encodeURIComponent(this.data.shareToken) : '';
    const tokenParam = token ? `&shareToken=${token}` : '';

    return {
      title: shareTitle,
      query: `id=${id}&from=share${tokenParam}`, // 私密活动携带shareToken
      imageUrl: detail.poster || ''
    };
  },

  // 拨打组织者电话
  callOrganizer() {
    const { detail } = this.data;
    const phone = detail.organizerPhone;

    if (!phone || phone.trim().length === 0) {
      wx.showToast({
        title: '组织者未提供电话',
        icon: 'none',
        duration: 2000
      });
      return;
    }

    // 去除脱敏符号，获取真实号码
    const realPhone = phone.replace(/\*/g, '');

    // 检查号码是否有效
    if (realPhone.length < 7) {
      wx.showToast({
        title: '电话号码无效',
        icon: 'none',
        duration: 2000
      });
      return;
    }

    wx.makePhoneCall({
      phoneNumber: realPhone,
      success: () => {
        console.log('拨打电话成功');
      },
      fail: (err) => {
        console.error('拨打电话失败:', err);
        wx.showToast({
          title: '拨打失败',
          icon: 'none'
        });
      }
    });
  },

  // 复制组织者微信号
  copyWechat() {
    const { detail } = this.data;
    const wechat = detail.organizerWechat;

    if (!wechat || wechat.trim().length === 0) {
      wx.showToast({
        title: '组织者未提供微信号',
        icon: 'none',
        duration: 2000
      });
      return;
    }

    // 去除脱敏符号，获取真实微信号
    const realWechat = wechat.replace(/\*/g, '');

    wx.setClipboardData({
      data: realWechat,
      success: () => {
        wx.showToast({
          title: '微信号已复制',
          icon: 'success',
          duration: 2000
        });
        // 可选：显示提示引导用户添加微信
        setTimeout(() => {
          wx.showModal({
            title: '添加微信',
            content: `微信号「${realWechat}」已复制到剪贴板，请前往微信添加好友`,
            showCancel: false,
            confirmText: '知道了'
          });
        }, 2000);
      },
      fail: (err) => {
        console.error('复制微信号失败:', err);
        wx.showToast({
          title: '复制失败',
          icon: 'none'
        });
      }
    });
  },

  // 切换收藏状态（使用后端API）
  async toggleFavorite() {
    // 【优先级1】先检查登录状态
    if (!app.checkLoginStatus()) {
      wx.showModal({
        title: '需要登录',
        content: '收藏功能需要登录后才能使用，是否前往登录？',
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

    const { id, isFavorited } = this.data;

    try {
      if (isFavorited) {
        // 取消收藏
        const result = await favoriteAPI.remove(id);
        if (result.code === 0) {
          this.setData({ isFavorited: false });
          wx.showToast({
            title: '已取消收藏',
            icon: 'success'
          });
        } else {
          wx.showToast({
            title: result.message || '取消收藏失败',
            icon: 'none'
          });
        }
      } else {
        // 添加收藏
        const result = await favoriteAPI.add(id);
        if (result.code === 0) {
          this.setData({ isFavorited: true });
          wx.showToast({
            title: '收藏成功',
            icon: 'success'
          });
        } else {
          wx.showToast({
            title: result.message || '收藏失败',
            icon: 'none'
          });
        }
      }
    } catch (err) {
      console.error('收藏操作失败:', err);
      wx.showToast({
        title: '操作失败，请重试',
        icon: 'none'
      });
    }
  }
});
