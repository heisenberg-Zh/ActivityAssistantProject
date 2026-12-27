// pages/activities/detail.js
const { activityAPI, registrationAPI, userAPI, favoriteAPI, activityPhotoAPI } = require('../../utils/api.js');
const { activityTiming, activityTimeLabel, groupOptions, signupNotes } = require('../../utils/activity-display.js');
const {
  getNameInitial,
  getAvatarColor,
  fixImageUrl
} = require('../../utils/formatter.js');
const { isBeforeRegisterDeadline } = require('../../utils/datetime.js');
const { openMapNavigation } = require('../../utils/location.js');
const { checkActivityViewPermission } = require('../../utils/activity-helper.js');
const { checkManagementPermission } = require('../../utils/activity-management-helper.js');
const { getActivityImage } = require('../../utils/default-images.js');
const { markActivityRead } = require('../../utils/activity-read.js');
const { clearRequestCache } = require('../../utils/api.js');
const { hasRegistrationSummary, legacyRegistrations } = require('../../utils/registration-state.js');
const { detailState, nextBoundary, hasLocation } = require('../../utils/detail-state.js');
const { initialPhotoState, photoActions } = require('../../utils/detail-photos.js');
const app = getApp();
const MAX_MEMBER_FACES = 8;

function memberFace(reg, avatar) {
  return {
    id: reg.id || reg.userId,
    avatar: fixImageUrl(avatar || ''),
    initial: getNameInitial(reg.name),
    bgColor: getAvatarColor(reg.name)
  };
}

function groupPreview(selected, byGroup) {
  const faces = byGroup?.get(selected?.id) || [];
  const groupMembers = faces.slice(0, Number(selected?.joined) || 0);
  return { groupMembers, groupFaceLimit: groupMembers.length };
}

function selectedGroupState(detail, options, index, byGroup) {
  const group = options[index] ? detail.groups[index] : null;
  const selected = options[index];
  return {
    currentGroupIndex: index,
    currentGroupId: selected ? selected.id : null,
    selectedGroup: selected || null,
    ...groupPreview(selected, byGroup),
    notes: signupNotes(detail, group),
    groupScrollTarget: selected ? 'group-' + index : ''
  };
}

Page({
  ...photoActions(activityPhotoAPI, wx, app),
  data: {
    id: '',
    detail: {},
    organizer: {},
    members: [],
    faceLimit: 0,
    groupMembers: [],
    groupFaceLimit: 0,
    progress: 0,
    notes: {},
    groupOptions: [],
    selectedGroup: null,
    canRegister: false,
    registerButtonText: '立即报名',
    canCheckin: false,
    isRegistered: false,
    isCheckedIn: false,
    personalLabel: '', checkinAction: '', finalStatus: false,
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
    ...initialPhotoState(),
    canManagePhotos: false,
    descriptionExpanded: false,
    longDescription: false,
    collapsedRules: false,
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
    const { index: rawIndex, groupId: rawGroupId, id } = e.currentTarget.dataset;
    const groupId = String(rawGroupId ?? '');
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0) return;
    const grouped = !!groupId;
    if (grouped && groupId !== this.data.currentGroupId) return;
    const key = grouped ? 'groupMembers' : 'members';
    const member = this.data[key][index];
    if (!member || (id != null && member.id !== id)) return;
    this.setData({ [key + '[' + index + '].avatar']: '' });
    if (grouped) {
      const cached = this._groupFaces?.get(groupId)?.[index];
      if (cached && cached.id === member.id) cached.avatar = '';
    }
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
        reason: '当前活动入口已失效。',
        hint: '请联系活动组织者确认最新入口。',
        modalTitle: '链接不可用',
        modalContent: '当前活动入口已失效，请联系活动组织者。'
      };
    }

    if (text.includes('分享链接') && text.includes('失效')) {
      return {
        title: '链接已失效',
        icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
        reason: '该活动已结束，当前入口已失效。',
        hint: '如需查看活动记录，请联系活动组织者。',
        modalTitle: '链接已失效',
        modalContent: '该活动已结束，当前入口已失效。'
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
        reason: '这是私密活动，请联系组织者确认访问权限。',
        hint: '如你已报名或参与管理，请登录对应账号后再查看。',
        modalTitle: '私密活动',
        modalContent: '这是私密活动，请联系组织者确认访问权限。'
      };
    }

    return {
      title: '加载失败',
      icon: '/images/ui-icons-mini/refresh-v2/alert-gold.png',
      reason: '活动详情加载失败，请稍后重试。',
      hint: '请检查网络后重试，或返回活动列表。',
      modalTitle: '加载失败',
      modalContent: '活动详情加载失败，请稍后重试。'
    };
  },

  showDetailError(errorState) {
    this.resetPhotos();
    this.clearBoundaryTimer();
    this._groupFaces = null;
    const state = errorState || this.buildDetailErrorState('加载失败');
    if (!state.requireLogin) {
      this.setData({ shareToken: '', shareReady: false, detail: {}, faceLimit: 0, members: [],
        activityPhotos: [], currentUserRegistration: null, canViewContact: false });
      try { wx.hideShareMenu(); } catch (_) {}
    }
    this.setData({
      groupMembers: [], groupFaceLimit: 0,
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
          this._returningFromLogin = true;
          wx.navigateTo({ url: '/pages/auth/login' });
        }
      }
    });
  },

  onLoad(query) {
    // 确保ID是字符串类型，并去除可能的空格
    const id = String(query.id || '').trim();
    if (!id) {
      this.showDetailError(this.buildDetailErrorState('活动不存在'));
      return;
    }
    const fromShare = query.from === 'share'; // 检查是否通过分享链接访问
    const shareToken = query.shareToken ? String(query.shareToken).trim() : '';

    // 私密活动的分享需要 shareToken；未准备好时先隐藏分享入口
    try {
      wx.hideShareMenu();
    } catch (e) {}

    this.setData({ id, fromShare, shareToken, shareReady: false });
    markActivityRead(id);
    this.loadActivityDetail(id);
  },

  onShow() {
    this._hidden = false;
    if (this._returningFromLogin) {
      this._returningFromLogin = false;
      if (app.checkLoginStatus()) this.loadActivityDetail(this.data.id);
      else this.goBack();
      return;
    }
    if (this.data.id && this.data.hasLoadedOnce && !this.data.loading) {
      const currentUserId = app.checkLoginStatus() ? (app.globalData.currentUserId || '') : '';
      let preferredGroupId = this.data.currentGroupId;
      if (this._loadedUserId !== currentUserId) {
        this.resetPhotos();
        clearRequestCache();
        this._returnTop = null;
        this._scrollTop = 0;
        this._sessionGeneration = (this._sessionGeneration || 0) + 1;
        preferredGroupId = null;
        this.setData({
          loading: true,
          hasLoadedOnce: false,
          currentGroupId: null,
          selectedGroup: null,
          groupOptions: [],
          notes: {},
          currentUserRegistration: null,
          canViewContact: false,
          shareReady: false,
          shareToken: '',
          fromShare: false,
          hasPermission: true,
          detail: {},
          organizer: {},
          members: [],
          groupMembers: [], groupFaceLimit: 0,
          faceLimit: 0,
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
      // 系统相册返回时可能正处于上传或删除过程，避免覆盖正在进行的操作。
      if (this._photos && this._photos.token !== (wx.getStorageSync('token') || '')) this.resetPhotos();
      if (this._photos?.picking || this.data.photoUploading || this.data.photoDeleting) {
        this.refreshTimeState();
        return;
      }
      this.loadActivityDetail(this.data.id, { preferredGroupId });
    }
  },

  clearBoundaryTimer() {
    if (this._boundaryTimer != null) clearTimeout(this._boundaryTimer);
    this._boundaryTimer = null;
  },

  scheduleBoundary() {
    this.clearBoundaryTimer();
    if (this._hidden || this.data.finalStatus || !this.data.hasPermission ||
        !this.data.hasLoadedOnce || typeof clearTimeout !== 'function') return;
    const delay = nextBoundary(this.data.detail);
    if (!delay) return;
    this._boundaryTimer = setTimeout(() => this.refreshTimeState(), delay);
  },

  refreshTimeState() {
    if (this._hidden || !this.data.hasLoadedOnce || !this.data.hasPermission) return;
    const { detail, currentUserRegistration, groupOptions } = this.data;
    const { status, ...state } = detailState(detail, currentUserRegistration, groupOptions);
    this.setData({ ...state, 'detail.status': status });
    this.scheduleBoundary();
  },

  measureDescription() {
    if (this.data.finalStatus || !this.data.notes.introduction) return;
    const query = wx.createSelectorQuery();
    if (!query?.select) return;
    const introduction = this.data.notes.introduction;
    query.select('.description-measure').boundingClientRect();
    query.select('.description-line').boundingClientRect();
    query.exec(([body, line]) => {
      if (this.data.notes.introduction !== introduction || !body?.height || !line?.height) return;
      this.setData({ longDescription: body.height > 4 * line.height + 2 });
    });
  },

  toggleDescriptionText() {
    this.setData({ descriptionExpanded: !this.data.descriptionExpanded });
  },

  onPageScroll(event) {
    this._scrollTop = event.scrollTop;
  },

  onHide() {
    this._returnTop = this._scrollTop;
    this._hidden = true;
    this.clearBoundaryTimer();
  },

  onUnload() {
    this.onHide();
    this._photos = null;
    this._sessionGeneration = (this._sessionGeneration || 0) + 1;
    this._groupFaces = null;
  },

  // 加载活动详情
  async loadActivityDetail(id, options = {}) {
    const initialGroupId = this.data.currentGroupId;
    const preferredGroupId = Object.prototype.hasOwnProperty.call(options, 'preferredGroupId')
      ? options.preferredGroupId
      : this.data.currentGroupId;
    const generation = (this._sessionGeneration || 0) + 1;
    this._sessionGeneration = generation;
    this._groupFaces = null;
    const requestToken = wx.getStorageSync('token') || '';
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
          } catch (err) {
            currentUserId = wx.getStorageSync('currentUserId');
          }

          // 更新全局数据
          if (currentUserId && currentUserId !== 'u1') {
            app.globalData.currentUserId = currentUserId;
          }
        }
      }

      const requestUserId = currentUserId || '';
      const sessionChanged = () => (wx.getStorageSync('token') || '') !== requestToken
        || (app.checkLoginStatus() ? (app.globalData.currentUserId || '') : '') !== requestUserId;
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
                this._returningFromLogin = true;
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

      const [detailResult, registrationsResult] = await Promise.all([
        activityAPI.getDetail(id, detailParams),
        registrationAPI.getByActivity(id, { page: 0, size: MAX_MEMBER_FACES, status: 'approved',
          shareToken: detailParams.shareToken }).catch(() => null)
      ]);

      if (generation !== this._sessionGeneration) return;
      if (sessionChanged()) {
        this.setData({ loading: false, hasLoadedOnce: false });
        wx.hideLoading();
        return;
      }

      // 检查API响应
      if (detailResult.code !== 0) {
        throw new Error(detailResult.message || '获取活动详情失败');
      }

      const detail = detailResult.data;

      if (!detail) {
        throw new Error('活动不存在');
      }

      const entries = result => {
        const rows = result?.code === 0 && (result.data?.content || result.data);
        return Array.isArray(rows) ? rows : [];
      };
      const allRegistrations = entries(registrationsResult);
      // 普通名单只有已通过成员。按场返回的本人状态还包含尚未审核的申请。
      let ownRegistration = detail.myRegistration;
      if (currentUserId && !hasRegistrationSummary(detail)) {
        const legacy = await legacyRegistrations(registrationAPI, [detail]);
        ownRegistration = legacy.get(String(id)) || allRegistrations.find(r => String(r.userId) === String(currentUserId));
        if (ownRegistration?.userId != null && String(ownRegistration.userId) !== String(currentUserId)) {
          ownRegistration = null;
        }
      }
      if (generation !== this._sessionGeneration || sessionChanged()) {
        if (generation === this._sessionGeneration) wx.hideLoading();
        return;
      }
      const currentUserRegistrations = currentUserId && ownRegistration ? [ownRegistration] : [];

      // 检查用户是否有权查看此活动（私密活动等）
      const permissionCheck = checkActivityViewPermission(
        detail,
        currentUserId,
        currentUserRegistrations, // 传入当前用户的报名记录
        this.data.fromShare && !!this.data.shareToken
      );


      // 如果没有权限，显示无权限页面
      if (!permissionCheck.hasPermission) {
        wx.hideLoading();
        this.showDetailError(this.buildDetailErrorState(permissionCheck.reason));
        return;
      }
      // 通过访问校验后再准备私密活动的原生菜单。
      await this.ensurePrivateShareTokenReady(detail, id, isLoggedIn);
      if (generation !== this._sessionGeneration) return;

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
        console.warn('获取组织者信息失败，使用默认信息');
        organizerInfo = {
          ...organizerInfo,
          initial: getNameInitial(organizerInfo.name),
          bgColor: getAvatarColor(organizerInfo.name)
        };
      }

      const activityRegs = allRegistrations.filter(r => r.status === 'approved');
      const currentUserRegistration = currentUserRegistrations.find(r =>
        r.status === 'approved' || r.status === 'pending') || null;
      const isRegistered = !!currentUserRegistration;
      const isApproved = isRegistered && currentUserRegistration.status === 'approved';

      const optionsList = groupOptions(detail).map(group => ({
        ...group,
        mine: group.id && group.id === String(currentUserRegistration?.groupId ?? '')
          ? (isApproved ? '我的分组' : '申请中') : ''
      }));
      // 顶部进度和头像都代表整场，切换报名分组不改变名单。
      const members = activityRegs.slice(0, Math.min(Number(detail.joined) || 0, MAX_MEMBER_FACES))
        .map(reg => memberFace(reg, reg.userAvatar));

      // 检查管理权限（只有登录用户才能管理）
      const managementPermission = currentUserId
        ? checkManagementPermission(detail, currentUserId)
        : { hasPermission: false, role: '' };

      // 判断是否可以查看联系方式
      // 规则：已报名且审核通过的用户、管理员、组织者都可以查看
      // 游客无法查看联系方式
      const canViewContact = !!currentUserId && (isApproved || managementPermission.hasPermission);

      // 检查是否已收藏（从后端API获取）
      let isFavorited = false;
      if (currentUserId) {
        try {
          const favoriteResult = await favoriteAPI.checkFavorited(id);
          if (favoriteResult.code === 0) {
            isFavorited = favoriteResult.data?.favorited || false;
          }
        } catch (err) {
          console.warn('检查收藏状态失败，使用默认值false');
        }
      }

      // 组装 extra 额外信息对象
      const extra = {
        organizer: organizerInfo.name,
        organizerInitial: organizerInfo.initial,
        hasLocation: hasLocation(detail),
        addressDetail: detail.address?.trim() && detail.address.trim() !== detail.place?.trim() ? detail.address.trim() : ''
      };

      // 公开/私密标识（两种都显示；兼容布尔/字符串/数字；默认按“公开”处理，除非明确为 false）
      const normalizedIsPublic = !(detail.isPublic === false || detail.isPublic === 'false' || detail.isPublic === 0);
      const isHidden = detail.isHidden === true || detail.isHidden === 'true' || detail.isHidden === 1;
      const privacyText = isHidden ? '已下架' : (normalizedIsPublic ? '公开' : '私密');
      const privacyClass = isHidden ? 'hidden' : (normalizedIsPublic ? 'public' : 'private');

      const { status: dynamicStatus, ...state } = detailState(detail, currentUserRegistration, optionsList);
      const enrichedDetail = {
        ...detail,
        status: dynamicStatus, // 使用动态计算的状态
        timeRange: activityTimeLabel(detail, { showOtherYears: true }),
        imageUrl: getActivityImage(detail.image, detail.type), // 添加图片URL（自定义或默认）
        privacyText,
        privacyClass
      };

      if (generation !== this._sessionGeneration) return;
      if (sessionChanged()) {
        this.setData({ loading: false, hasLoadedOnce: false });
        wx.hideLoading();
        return;
      }
      // 刷新期间手动切换的组优先，首次进入则优先定位本人报名的组。
      const targetGroup = this.data.currentGroupId !== initialGroupId
        ? this.data.currentGroupId : preferredGroupId ?? currentUserRegistration?.groupId;
      const restoredGroupIndex = optionsList.findIndex(group => group.id === String(targetGroup));
      const groupState = selectedGroupState(detail, optionsList, Math.max(0, restoredGroupIndex));
      const returning = this.data.hasLoadedOnce && this._loadedUserId === requestUserId &&
        String(this.data.detail.id) === String(id);
      const restoreTop = returning && this._returnTop > 0 && !this._scrollTop ? this._returnTop : 0;
      this._returnTop = null;
      const keepPanels = returning && this.data.finalStatus === state.finalStatus;
      const canSeePhotos = managementPermission.hasPermission || isApproved;
      if (!canSeePhotos || !returning || this._photos?.token !== requestToken) this.resetPhotos();
      this.setData({
        hasPermission: true,
        detail: enrichedDetail,
        organizer: organizerInfo,
        members,
        faceLimit: members.length,
        ...state,
        isRegistered,
        isApproved,  // 【新增】是否已审核通过（用于控制签到功能显示）
        currentUserRegistration,  // 【新增】保存当前用户的报名记录
        hasLoadedOnce: true,
        groupOptions: optionsList,
        ...groupState,
        canManage: managementPermission.hasPermission,
        managementRole: managementPermission.role || '',
        canViewContact, // 是否可以查看联系方式
        canManagePhotos: managementPermission.hasPermission,
        photoLoading: canSeePhotos,
        managingPhotos: false,
        collapsedRules: keepPanels ? this.data.collapsedRules : state.finalStatus,
        collapsedActivityDescription: keepPanels ? this.data.collapsedActivityDescription : state.finalStatus,
        descriptionExpanded: returning && this.data.descriptionExpanded,
        longDescription: returning && this.data.notes.introduction === groupState.notes.introduction && this.data.longDescription,
        isFavorited, // 是否已收藏
        loading: false
      }, () => {
        this.fitMemberFaces();
        this.measureDescription();
        if (restoreTop && !this._scrollTop && !this._hidden && generation === this._sessionGeneration) {
          wx.pageScrollTo({ scrollTop: restoreTop, duration: 0 });
        }
      });
      this.scheduleBoundary();
      this._loadedUserId = requestUserId;

      wx.hideLoading();
      this.loadGroupFaces(id, generation, sessionChanged);
      if (managementPermission.hasPermission || isApproved) {
        this.loadActivityPhotos(id);
      }
    } catch (err) {
      if (generation !== this._sessionGeneration) return;
      wx.hideLoading();
      if ((wx.getStorageSync('token') || '') !== requestToken) {
        this.setData({ loading: false, hasLoadedOnce: false });
        return;
      }
      console.error('加载活动详情失败');

      const message = (err && err.message) ? String(err.message) : '加载失败';

      this.showDetailError(this.buildDetailErrorState(message));
    }
  },

  openActivityRecap() {
    if (!this.data.canManage || !this.data.canManagePhotos || this.data.detail.status !== '已结束' || this.data.detail.isHidden) return;
    wx.navigateTo({ url: `/pkg-biz/activity-recap/manage/index?activityId=${encodeURIComponent(this.data.id)}` });
  },

  scrollToRules() {
    const scroll = () => wx.pageScrollTo({ selector: '#signup-rules', duration: 240 });
    if (this.data.collapsedRules) {
      this.setData({ collapsedRules: false }, scroll);
    } else {
      scroll();
    }
  },

  toggleRules() {
    if (this.data.finalStatus) {
      this.setData({ collapsedRules: !this.data.collapsedRules });
    }
  },

  toggleActivityDescription() {
    if (!this.data.finalStatus) return;
    this.setData({ collapsedActivityDescription: !this.data.collapsedActivityDescription });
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
    wx.showToast({ title: '暂时无法验证活动入口，请稍后重试', icon: 'none' });
  },

  async loadGroupFaces(id, generation, sessionChanged) {
    const { groupOptions, detail, shareToken } = this.data;
    if (groupOptions.length < 2 || !groupOptions.some(group => group.joined > 0)) return;
    const params = detail.isPublic === false && shareToken ? { shareToken } : {};
    try {
      const result = await registrationAPI.getParticipants(id, params, { silent: true });
      if (generation !== this._sessionGeneration || sessionChanged() || !this.data.hasPermission) return;
      if (result?.code !== 0 || !Array.isArray(result.data)) return;
      // 成员接口仅返回已通过的报名。每组只暂存一行头像，不保存报名资料。
      const byGroup = new Map();
      for (const group of groupOptions) {
        if (group.id && group.joined > 0) byGroup.set(group.id, []);
      }
      for (const row of result.data) {
        if (row?.groupId == null || (row.status && row.status !== 'approved')) continue;
        const faces = byGroup.get(String(row.groupId));
        if (faces && faces.length < MAX_MEMBER_FACES) faces.push(memberFace(row, row.avatar));
      }
      this._groupFaces = byGroup;
      this.setData(groupPreview(this.data.selectedGroup, byGroup), () => this.fitMemberFaces(true));
    } catch (_) {
      // 预览不可用时仍允许进入成员页，不影响报名。
    }
  },

  viewGroupMembers() {
    const { id, detail, selectedGroup, groupOptions } = this.data;
    if (groupOptions.length < 2 || !selectedGroup?.id || !(selectedGroup.joined > 0)) return;
    wx.navigateTo({
      url: '/pages/participants/index?activityId=' + encodeURIComponent(id) +
        '&activityTitle=' + encodeURIComponent(detail.title || '活动') +
        '&groupId=' + encodeURIComponent(selectedGroup.id) +
        '&groupName=' + encodeURIComponent(selectedGroup.name || '当前分组')
    });
  },

  // 切换分组
  switchGroup(e) {
    const index = Number(e.currentTarget.dataset.index);
    const { detail, groupOptions: optionsList } = this.data;
    if (!optionsList[index]) return;
    this.setData(selectedGroupState(detail, optionsList, index, this._groupFaces), () => {
      this.fitMemberFaces(true);
      this.measureDescription();
    });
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

  // 跳转报名页
  goRegister() {
    const { id, isRegistered, detail, shareToken, fromShare, shareReady, selectedGroup } = this.data;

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
      wx.showToast({ title: '暂时无法验证活动入口，请稍后重试', icon: 'none' });
      return;
    }

    // 【优先级2】检查是否已报名
    if (isRegistered) {
      wx.showToast({ title: '您已报名', icon: 'none' });
      return;
    }

    const timing = activityTiming(detail);
    if (!timing.canRegister || selectedGroup?.full) {
      wx.showToast({ title: timing.canRegister ? '该分组已满，请选择其他组' : timing.registerButtonText, icon: 'none' });
      return;
    }

    let url = `/pkg-biz/registration/index?id=${encodeURIComponent(id)}`;
    if (selectedGroup) url += `&groupId=${encodeURIComponent(selectedGroup.id)}`;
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
            console.error('取消报名失败');
            wx.showToast({ title: '取消失败，请重试', icon: 'none' });
          }
        }
      }
    });
  },

  // 跳转签到页
  goCheckin() {
    const { id, detail } = this.data;
    const { canCheckin } = activityTiming(detail);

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
    if (!canCheckin && !this.data.verificationStatus) {
      wx.showToast({ title: '不在签到时间范围内', icon: 'none' });
      return;
    }

    wx.navigateTo({ url: `/pkg-biz/checkin/index?id=${id}` });
  },

  // 打开地图
  openMap() {
    const { detail } = this.data;
    if (!hasLocation(detail)) return;

    openMapNavigation(
      Number(detail.latitude),
      Number(detail.longitude),
      detail.place,
      detail.address
    );
  },

  // 分别测量两行头像的可用宽度，组名较长时为剩余人数留出空间。
  fitMemberFaces(grouped = false) {
    const members = grouped ? this.data.groupMembers : this.data.members;
    const scope = grouped ? this.data.selectedGroup : this.data.detail;
    if (!scope || !members.length) return;
    const selector = grouped ? '.group-member-line' : '.member-line';
    const limitKey = grouped ? 'groupFaceLimit' : 'faceLimit';
    const query = wx.createSelectorQuery();
    if (!query?.select) return;
    query.select(selector + ' .mini-faces').boundingClientRect();
    query.select(selector + ' .mini-face').boundingClientRect();
    query.exec(([row, face]) => {
      if (!row?.width || !face?.width || scope !== (grouped ? this.data.selectedGroup : this.data.detail)) return;
      const width = row.width * 48 / face.width;
      let limit = members.length;
      while (limit > 1) {
        const more = scope.joined - limit;
        const badgeWidth = more > 0 ? 28 + String(more).length * 14 : 0;
        if (16 + limit * 32 + badgeWidth <= width) break;
        limit--;
      }
      if (limit !== this.data[limitKey]) this.setData({ [limitKey]: limit });
    });
  },

  onResize() {
    this.measureDescription();
    this.fitMemberFaces();
    this.fitMemberFaces(true);
  },

  viewAllMembers() {
    const { id, detail } = this.data;
    if (!(detail.joined > 0)) return;
    wx.navigateTo({
      url: '/pages/participants/index?activityId=' + encodeURIComponent(id) +
        '&activityTitle=' + encodeURIComponent(detail.title || '活动')
    });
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
    if (this.data.managementRole !== 'creator') return;
    wx.navigateTo({ url: `/pkg-biz/create/index?id=${encodeURIComponent(id)}&mode=edit` });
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
            console.error('取消活动失败');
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
    if (!this.data.canViewContact) return;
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
        console.error('拨打电话失败');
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
        console.error('复制微信号失败');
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
      console.error('收藏操作失败');
      wx.showToast({
        title: '操作失败，请重试',
        icon: 'none'
      });
    }
  }
});
