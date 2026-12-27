const { supplementWindow, validateArrival, attendanceSummary } = require('./supplement-time.js');
const { stamp } = require('../../utils/attendance.js');
const { activityAPI, registrationAPI, blacklistAPI, administratorAPI } = require('../../utils/api.js');
const { activityTiming, activityTimeLabel } = require('../../utils/activity-display.js');
const { readPages } = require('../../utils/page-data.js');
const { checkManagementPermission } = require('../../utils/activity-management-helper.js');
const { fixImageUrl, getNameInitial, formatCheckinStatus } = require('../../utils/formatter.js');
const app = getApp();

const safeJsonParse = (value, fallback) => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return fallback;
  try {
    return JSON.parse(value);
  } catch (e) {
    return fallback;
  }
};

const normalizeCustomFields = (value) => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    const parsed = safeJsonParse(value, []);
    return Array.isArray(parsed) ? parsed : [];
  }
  return [];
};

function isPresent(row) {
  return row.status === 'approved' && ['checked','late'].includes(row.checkinStatus) && row.checkinValid !== false;
}

function getSupplementCodeAvailability(activity) {
  const available = !activity.isHidden && activityTiming(activity).status === '进行中';
  return { canGetSupplementCode:available, supplementCodeDisabledReason:available ? '' : '补录码仅活动进行中可用。' };
}

function countSeats(activity, rows) {
  const scope = (id, name, total) => ({ id, name, total:Number(total) || 0, approved:0, pending:0 });
  const whole = scope('', '整场', activity.total);
  const groups = (activity.groups || []).map(group => scope(String(group.id), group.name, group.total));
  const byId = new Map(groups.map(group => [group.id,group]));
  for (const row of rows) {
    if (!['approved','pending'].includes(row.status)) continue;
    whole[row.status]++;
    const group = byId.get(String(row.groupId));
    if (group) group[row.status]++;
  }
  whole.remaining = Math.max(0,whole.total - whole.approved);
  for (const group of groups) {
    group.remaining = Math.max(0, Math.min(whole.remaining, group.total - group.approved));
  }
  const closed = activity.isHidden || ['已结束','已取消','草稿','待发布'].includes(activityTiming(activity).status);
  for (const row of rows) {
    const group = byId.get(String(row.groupId));
    row.blocked = closed ? '活动不可审核通过' : !whole.remaining ? '整场已满' :
      groups.length && !group ? '分组已变更' : group && !group.remaining ? '本组已满' : '';
  }
  return [whole].concat(groups);
}

Page({
  data: {
    activityId: '',
    groupId: '', // 可选：分组ID（多分组活动时按分组查看）
    groupName: '', // 分组名称（用于展示）
    activity: null,
    allRegistrations: [],
    displayRegistrations: [],
    statusFilter: '', scopes: [], busy:false, loading:false, error:'',

    // 报名详情弹层
    showDetailDialog: false,
    detailTarget: null,
    detailFields: [],
    detailGroupName: '',

    // 移除报名弹层
    showRemoveDialog: false,
    removeTarget: null,
    addToBlacklist: false,
    removeReason: '',
    showSupplementDialog: false,
    arrivalSelected:false, arrivalTime:'', arrivalError:'', arrivalWindow:null,
    supplementReview:null, supplementReceipt:null,
    supplementForm: { groupId: '', groupName: '', name: '', mobile: '' },
    supplementFields: [],
    supplementCustomData: {},
    supplementCode: '',
    supplementCodeValid: false,
    supplementCodeMessage: '',
    canGetSupplementCode: false,
    supplementCodeDisabledReason: '补录码仅活动进行中可获取',
    showSupplementCodeDialog: false,

  },

  onLoad(query) {
    const token = wx.getStorageSync('token');
    if (!token || token.trim().length === 0) {
      wx.showModal({
        title: '需要登录',
        content: '报名管理需要登录，请先登录后再试。',
        confirmText: '去登录',
        cancelText: '返回',
        confirmColor: '#3b82f6',
        success: (res) => {
          if (res.confirm) {
            wx.navigateTo({ url: '/pages/auth/login' });
          } else {
            wx.navigateBack();
          }
        }
      });
      return;
    }


    const activityId = String(query.id || '').trim();
    if (!activityId) {
      wx.showToast({ title: '活动ID不能为空', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 1500);
      return;
    }

    const groupId = String(query.groupId || '').trim();
    this.setData({ activityId, groupId });
    this._owner = app.globalData.currentUserId;
  },

  onShow() {
    if (!this.data.activityId) return;
    if (!this.isCurrent()) {
      this.clearRoster();
      wx.navigateBack();
      return;
    }
    if (this.data.busy || this.data.supplementReceipt) return;
    if (this.data.showSupplementDialog) return this.watchSupplementWindow();
    this.loadData();
  },

  isCurrent() {
    return !!this._owner && app.checkLoginStatus() && app.globalData.currentUserId === this._owner;
  },

  clearRoster() {
    this._rows = [];
    this.resetSupplementDialog();
    this.closeDetailDialog();
    this.closeRemoveDialog();
    this.setData({ activity:null, allRegistrations:[], displayRegistrations:[], decision:null,
      showSupplementCodeDialog:false, supplementCode:'', scopes:[], loading:false });
  },

  onHide() { this.stopSupplementClock(); },
  onUnload() {
    this.stopSupplementClock();
    this._generation = -1;
    this._owner = null;
  },

  onRegistrationAvatarError(e) {
    const registrationId = String(e.currentTarget.dataset.id || '');
    if (!registrationId) return;
    const clearFailedAvatar = items => items.map(item => item.id === registrationId ? { ...item, userAvatar:'' } : item);
    this.data.allRegistrations = clearFailedAvatar(this.data.allRegistrations);
    this._rows = clearFailedAvatar(this._rows || []);
    const detailTarget = this.data.detailTarget && this.data.detailTarget.id === registrationId
      ? { ...this.data.detailTarget, userAvatar: '' }
      : this.data.detailTarget;
    this.setData({
      displayRegistrations: clearFailedAvatar(this.data.displayRegistrations),
      detailTarget
    });
  },

  async loadData() {
    const generation = this._generation = (this._generation || 0) + 1;
    const active = () => generation === this._generation && this.isCurrent();
    if (!active()) return;
    this.setData({ loading:true, error:'' });
    try {
      const { activityId, groupId } = this.data;
      const currentUserId = this._owner;
      const detailResult = await activityAPI.getDetail(activityId);
      if (!active()) return;
      if (detailResult.code !== 0) throw new Error(detailResult.message || '获取活动详情失败');
      const activity = detailResult.data;

      if (!activity) {
        this.clearRoster();
        return this.setData({ error:'活动不存在' });
      }

      const permission = checkManagementPermission(activity, currentUserId);
      if (!permission.hasPermission) {
        this.clearRoster();
        wx.showModal({
          title: '无权限',
          content: '您不是此活动的创建者或管理员。',
          showCancel: false,
          success: () => wx.navigateBack()
        });
        return;
      }

      const activityRegs = await readPages(page => registrationAPI.getByActivity(activityId, page),active);
      if (!active()) return;
      const access = permission.role === 'admin' && administratorAPI?.getAccess ?
        await administratorAPI.getAccess(activityId).catch(() => null) : null;
      if (!active()) return;

      const groups = Array.isArray(activity.groups) ? activity.groups : [];
      const groupNameById = groups.reduce((acc, g) => {
        if (g && g.id) acc[g.id] = g.name || '';
        return acc;
      }, {});

      const pickNicknameFieldId = (customFieldsValue) => {
        const fields = normalizeCustomFields(customFieldsValue);
        const found = fields.find(f => f && String(f.label || '').trim() === '昵称');
        return found && found.id ? String(found.id) : '';
      };

      const activityNicknameFieldId = pickNicknameFieldId(activity.customFields);
      const groupNicknameFieldIdById = groups.reduce((acc, g) => {
        if (!g || !g.id) return acc;
        const nickId = pickNicknameFieldId(g.customFields);
        if (nickId) acc[g.id] = nickId;
        return acc;
      }, {});

      const allRegistrations = activityRegs.map((reg) => {
        const userNickname = reg.userNickname || reg.user_name || '';
        const userAvatar = fixImageUrl(reg.userAvatar || reg.avatar || '');

        const customData = safeJsonParse(reg.customData, {});
        const nicknameFieldId = reg.groupId ? (groupNicknameFieldIdById[reg.groupId] || '') : activityNicknameFieldId;
        let nicknameFromForm = '';
        if (customData && typeof customData === 'object') {
          nicknameFromForm = (nicknameFieldId && customData[nicknameFieldId]) || customData['昵称'] || '';
        }
        if (nicknameFromForm !== null && nicknameFromForm !== undefined) {
          nicknameFromForm = String(nicknameFromForm).trim();
        } else {
          nicknameFromForm = '';
        }

        const displayName = nicknameFromForm || userNickname || reg.name || '报名用户';
        const groupName = reg.groupId ? (groupNameById[reg.groupId] || '') : '';
        const avatarInitial = getNameInitial(displayName || 'U');
        const checkinStatus = reg.checkinStatus || 'pending';
        const checkinDisplay = formatCheckinStatus(checkinStatus);
        const isCheckedIn = checkinStatus === 'checked' || checkinStatus === 'late';
        const isOutOfRange = reg.checkinValid === false;
        const checkinColor = isCheckedIn
          ? (isOutOfRange ? 'danger' : (checkinStatus === 'late' ? 'warning' : 'success'))
          : 'default';

        return {
          ...reg,
          displayName,
          userNickname,
          userAvatar,
          avatarInitial,
          groupName,
          statusText: this.getStatusText(reg.status),
          statusColor: this.getStatusColor(reg.status),
          registeredAt: String(reg.registeredAt || reg.createdAt || '未知时间').replace('T',' '),
          checkinStatus,
          checkinText: isCheckedIn ? '已签到' : '未签到',
          checkinColor,
          checkinDisplay
        };
      });

      const scopes = countSeats(activity, allRegistrations);
      this.data.allRegistrations = allRegistrations;
      this.setData({
        activity, scopes, loading:false,
        canBlacklist: permission.role === 'creator' || (access?.code === 0 && (!access.data.scoped || access.data.lists)),
        timeRange:activityTimeLabel(activity), activityStatus:activityTiming(activity).status,
        ...getSupplementCodeAvailability(activity)
      });
      this.showScope(groupId, this.data.statusFilter);
    } catch (err) {
      if (!active()) return;
      this.clearRoster();
      this.setData({ error:err.message || '报名数据加载失败，请重试' });
    }
  },

  getStatusText(status) {
    const statusMap = {
      pending: '待审核',
      approved: '已通过',
      rejected: '已拒绝',
      cancelled: '已取消',
      removed: '已移除'
    };
    return statusMap[status] || '未知';
  },

  getStatusColor(status) {
    const colorMap = {
      pending: 'warning',
      approved: 'success',
      rejected: 'danger',
      cancelled: 'default',
      removed: 'default'
    };
    return colorMap[status] || 'default';
  },

  changeGroup(e) {
    this.showScope(e.currentTarget.dataset.id, this.data.statusFilter);
  },

  switchFilter(e) {
    this.showScope(this.data.groupId, e.currentTarget.dataset.filter);
  },

  showScope(id, filter) {
    const { scopes, allRegistrations } = this.data;
    const scope = scopes.find(s => s.id === id) || scopes[0];
    const statusFilter = filter || (scope.pending ? 'pending' : 'all');
    const summary = scope.id ? '整场已通过 ' + scopes[0].approved + ' / ' + scopes[0].total :
      scopes.slice(1).map(s => s.name + ' ' + s.approved + ' / ' + s.total).join('　·　');
    this._rows = allRegistrations.filter(r => (!scope.id || String(r.groupId) === scope.id) &&
      (statusFilter === 'all' || r.status === statusFilter));
    this.setData({ groupId:scope.id, groupName:scope.id ? scope.name : '', scope, statusFilter, summary,
      displayRegistrations:this._rows.slice(0,30) });
  },

  onReachBottom() {
    if (this._rows) this.setData({ displayRegistrations:this._rows.slice(0,this.data.displayRegistrations.length+30) });
  },

  showAll() { this.showScope('', 'all'); },

  openRegistrationDetail(e) {
    const { id } = e.currentTarget.dataset;
    const { allRegistrations, activity } = this.data;
    const reg = allRegistrations.find(r => r.id === id);
    if (!reg) return;

    const groups = Array.isArray(activity?.groups) ? activity.groups : [];
    const group = reg.groupId ? groups.find(g => g && String(g.id) === String(reg.groupId)) : null;
    const groupName = group ? (group.name || '') : '';

    const customData = safeJsonParse(reg.customData, {});
    const customFields = normalizeCustomFields(group?.customFields || activity?.customFields);
    const detailFields = this.buildDetailFields(reg, customFields, customData);

    this.setData({
      showDetailDialog: true,
      detailTarget: reg,
      detailFields,
      detailGroupName: groupName
    });
  },

  closeDetailDialog() {
    this.setData({
      showDetailDialog: false,
      detailTarget: null,
      detailFields: [],
      detailGroupName: ''
    });
  },

  openSupplementDialog() {
    if (this.data.busy || this.data.loading || !this.isCurrent()) return;
    const firstGroup = Array.isArray(this.data.activity?.groups) && this.data.activity.groups.length === 1
      ? this.data.activity.groups[0]
      : null;
    const groupId = this.data.groupId || (firstGroup ? firstGroup.id : '');
    const { userInfo, currentUser } = app.globalData;
    const profile = [userInfo, currentUser].find(user => user && String(user.id) === String(this._owner) &&
      (user.nickName || user.name));
    const actor = profile?.nickName || profile?.name;
    const role = String(this.data.activity.organizerId) === String(this._owner) ? '组织者' : '本场管理员';
    this.setData({
      supplementActor:actor ? actor + ' · ' + role : role,
      arrivalSelected:false, arrivalTime:'', arrivalError:'', supplementReview:null,
      showSupplementDialog: true,
      supplementForm: {
        groupId,
        groupName: this.data.groupName || (firstGroup ? firstGroup.name : ''),
        name: '',
        mobile: ''
      },
      supplementFields: this.buildSupplementFields(groupId),
      supplementCustomData: {}
    });
    this.watchSupplementWindow();
  },

  stopSupplementClock() {
    if (this._arrivalClock) clearInterval(this._arrivalClock);
    this._arrivalClock = null;
  },

  watchSupplementWindow() {
    this.stopSupplementClock();
    const refresh = () => {
      if (!this.isCurrent()) return this.clearRoster();
      if (this.data.busy || !this.data.showSupplementDialog) return;
      const window = supplementWindow(this.data.activity);
      if (this.data.arrivalSelected && !window.available) {
        this.resetArrival('签到窗口已关闭，本次未保存。请重新核对是否仅补报名。');
      } else if (window.available !== this.data.arrivalWindow?.available ||
                 window.clock !== this.data.arrivalWindow?.clock || window.hint !== this.data.arrivalWindow?.hint) {
        this.setData({ arrivalWindow:window, activityStatus:activityTiming(this.data.activity).status });
      }
    };
    refresh();
    if (this.data.showSupplementDialog && typeof setInterval === 'function') this._arrivalClock = setInterval(refresh, 1000);
  },

  resetArrival(message) {
    this.setData({ arrivalSelected:false, arrivalTime:'', arrivalDay:'', arrivalClock:'', arrivalDisplay:'',
      arrivalWindow:supplementWindow(this.data.activity), activityStatus:activityTiming(this.data.activity).status,
      arrivalError:message, supplementReview:null });
  },

  toggleArrival(e) {
    const window = supplementWindow(this.data.activity);
    const checked = window.available && e.detail.value.includes('confirmed');
    this.setData({ arrivalSelected:checked, arrivalWindow:window, arrivalError:'',
      arrivalTime:checked ? window.current : '', arrivalDay:window.today,
      arrivalClock:window.clock, arrivalDisplay:window.current.slice(11) });
  },

  changeArrival(e) {
    if (!this.data.arrivalSelected || !this.data.arrivalTime) return;
    const current = this.data.arrivalTime;
    const selected = e.currentTarget.dataset.part === 'day'
      ? e.detail.value + current.slice(10)
      : current.slice(0,11) + e.detail.value + ':00';
    this.setData({ arrivalTime:selected, arrivalDay:selected.slice(0,10),
      arrivalClock:selected.slice(11,16), arrivalDisplay:selected.slice(11),
      arrivalError:validateArrival(supplementWindow(this.data.activity),selected) });
  },

  checkArrival(value) {
    if (!value) return true;
    const window = supplementWindow(this.data.activity);
    const error = validateArrival(window, value);
    if (!error) return true;
    if (!window.available) this.resetArrival(error + ' 本次未保存，请重新核对。');
    else this.setData({ arrivalError:error, supplementReview:null });
    return false;
  },

  editSupplement() {
    if (this.data.busy) return;
    this.setData({ supplementReview:null });
  },

  finishSupplement() {
    this.setData({ supplementReceipt:null });
  },

  closeSupplementDialog() {
    if (this.data.busy) return;
    if (this.hasSupplementDraft()) {
      wx.showModal({
        title: '确认关闭？',
        content: '已填写的补录信息尚未保存，关闭后将清空。',
        confirmText: '确认关闭',
        cancelText: '继续填写',
        confirmColor: '#ef4444',
        success: (res) => {
          if (res.confirm) {
            this.resetSupplementDialog();
          }
        }
      });
      return;
    }

    this.resetSupplementDialog();
  },

  resetSupplementDialog() {
    this.stopSupplementClock();
    this.setData({
      arrivalSelected:false, arrivalTime:'', arrivalDay:'', arrivalClock:'', arrivalDisplay:'',
      arrivalWindow:null, arrivalError:'',
      supplementReview:null, supplementReceipt:null, supplementActor:'',
      showSupplementDialog: false,
      supplementForm: { groupId: '', groupName: '', name: '', mobile: '' },
      supplementFields: [],
      supplementCustomData: {}
    });
  },

  hasSupplementDraft() {
    const form = this.data.supplementForm || {};
    const customData = this.data.supplementCustomData || {};
    if (this.data.arrivalSelected || String(form.name || '').trim() || String(form.mobile || '').trim()) {
      return true;
    }
    return Object.keys(customData).some(key => String(customData[key] || '').trim());
  },

  onSupplementInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({
      [`supplementForm.${field}`]: e.detail.value
    });
  },

  onSupplementGroupChange(e) {
    const groups = Array.isArray(this.data.activity?.groups) ? this.data.activity.groups : [];
    const index = Number(e.detail.value);
    const group = groups[index];
    this.setData({
      'supplementForm.groupId': group ? group.id : '',
      'supplementForm.groupName': group ? group.name : '',
      supplementFields: this.buildSupplementFields(group ? group.id : ''),
      supplementCustomData: {}
    });
  },

  buildSupplementFields(groupId) {
    const activity = this.data.activity || {};
    const groups = Array.isArray(activity.groups) ? activity.groups : [];
    const group = groupId ? groups.find(g => g && String(g.id) === String(groupId)) : null;
    return normalizeCustomFields(group?.customFields || activity.customFields)
      .filter(field => field && field.id && field.id !== 'name' && field.id !== 'mobile');
  },

  onSupplementCustomInput(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({
      [`supplementCustomData.${field}`]: e.detail.value
    });
  },

  async getSupplementCode() {
    if (!this.isCurrent()) return;
    this.setData(getSupplementCodeAvailability(this.data.activity));
    if (!this.data.canGetSupplementCode) {
      wx.showToast({
        title: this.data.supplementCodeDisabledReason || '补录码仅活动进行中可获取',
        icon: 'none',
        duration: 2600
      });
      return;
    }

    try {
      const result = await registrationAPI.getSupplementCode(this.data.activityId);
      if (!this.isCurrent()) return;
      if (result.code !== 0 || !result.data) {
        wx.showToast({ title: result.message || '获取补录码失败', icon: 'none' });
        return;
      }
      if (!result.data.valid) {
        wx.showToast({
          title: result.data.message || result.message || '补录码仅活动进行中可获取',
          icon: 'none',
          duration: 2600
        });
        return;
      }
      this.setData({
        supplementCode: result.data.code || '',
        supplementCodeValid: !!result.data.valid,
        supplementCodeMessage: result.data.message || '请告知现场需要补报的未报名人员',
        showSupplementCodeDialog: true
      });
    } catch (err) {
      wx.showToast({ title: err.message || '获取补录码失败', icon: 'none' });
    }
  },

  closeSupplementCodeDialog() {
    this.setData({ showSupplementCodeDialog: false });
  },

  submitManualSupplement() {
    if (this.data.busy || !this.data.showSupplementDialog || !this.isCurrent()) return;
    const form = { ...this.data.supplementForm };
    if (this.data.scopes.length > 1 && !form.groupId) return wx.showToast({ title:'请选择分组', icon:'none' });
    const customData = this.data.supplementCustomData || {};
    if (!form.name || !String(form.name).trim()) {
      wx.showToast({ title: '请输入姓名', icon: 'none' });
      return;
    }
    if (form.mobile && !/^1[3-9]\d{9}$/.test(form.mobile)) {
      wx.showToast({ title: '手机号格式不正确', icon: 'none' });
      return;
    }
    const missingField = (this.data.supplementFields || []).find(field => field.required && !String(customData[field.id] || '').trim());
    if (missingField) {
      wx.showToast({ title: `请填写${missingField.label || '必填字段'}`, icon: 'none' });
      return;
    }

    const duplicate = this.findDuplicateSupplementRegistration(form);
    const whole = this.data.scopes[0];
    const group = this.data.scopes.find(s => s.id && s.id === String(form.groupId));
    const change = s => s.name + ' ' + s.approved + ' → ' + (s.approved+1) + ' / ' + s.total + ' 人';
    const arrivalTime = this.data.arrivalSelected ? this.data.arrivalTime : '';
    if (this.data.arrivalSelected && (!arrivalTime || !this.checkArrival(arrivalTime))) return;
    const warnings = [];
    if (!whole.remaining || group?.remaining === 0) warnings.push('补录后将超出人数上限。');
    if (duplicate) warnings.push('已有' + duplicate.reason + '记录（' + duplicate.name + '），请核对是否重复。');
    const hasCheckin = this.data.activity.needCheckin === true;
    const late = arrivalTime && stamp(arrivalTime) > this.data.arrivalWindow.start + 600000;
    const checked = this.data.allRegistrations.filter(isPresent).length;
    const summary = hasCheckin ? attendanceSummary(whole.approved + 1, checked + (arrivalTime ? 1 : 0)) : null;
    this.setData({ supplementReview:{
      registration:{ groupId:form.groupId || null, name:String(form.name).trim(), mobile:form.mobile || '',
        customData:Object.keys(customData).length ? JSON.stringify(customData) : null },
      groupName:group?.name || '', groupChange:group ? change(group) : '', wholeChange:change(whole),
      warnings, summary, before:attendanceSummary(whole.approved, checked),
      arrivalTime, arrivalLabel:arrivalTime.replace('T',' '),
      status:!hasCheckin ? '无需签到' : arrivalTime ? '人工确认 · ' + (late ? '迟到' : '准时') : '未签到',
      actor:this.data.supplementActor
    }, arrivalError:'' });
  },

  findDuplicateSupplementRegistration(form) {
    const name = String(form.name || '').trim();
    const mobile = String(form.mobile || '').trim();
    const registrations = Array.isArray(this.data.allRegistrations) ? this.data.allRegistrations : [];
    if (mobile) {
      const foundByMobile = registrations.find(item => String(item.mobile || '').trim() === mobile);
      if (foundByMobile) {
        return { reason: '相同手机号', name: foundByMobile.displayName || foundByMobile.name || mobile };
      }
    }
    if (name) {
      const foundByName = registrations.find(item => [item.name,item.displayName].some(v => String(v || '').trim() === name));
      if (foundByName) {
        return { reason: '相同姓名', name: foundByName.displayName || foundByName.name || name };
      }
    }
    return null;
  },

  async doSubmitManualSupplement() {
    const { supplementReview:review, activityId, busy, showSupplementDialog } = this.data;
    if (!review || busy || !showSupplementDialog || !this.isCurrent()) return;
    const { registration, arrivalTime } = review;
    if (!this.checkArrival(arrivalTime)) return;
    this.setData({ busy:true });
    try {
      const result = arrivalTime
        ? await registrationAPI.createManualSupplementWithArrival(activityId, registration, arrivalTime)
        : await registrationAPI.createManualSupplement(activityId, registration);
      if (!this.isCurrent()) return;
      if (result.code !== 0) throw result;
      const saved = result.data;
      if (arrivalTime && (!saved?.registrationId || !saved.arrivalTime || !saved.reviewedAt ||
          !Number.isInteger(saved.approvedCount) || !Number.isInteger(saved.checkedCount))) {
        throw new Error('补录结果不完整');
      }
      this.resetSupplementDialog();
      await this.loadData();
      if (!this.isCurrent() || !this.data.activity) {
        if (this.isCurrent()) wx.showToast({ title:'补录已保存，请刷新名单', icon:'none' });
        return;
      }
      const approved = this.data.allRegistrations.filter(row => row.status === 'approved');
      const checked = approved.filter(isPresent);
      this.setData({ supplementReceipt:{
        name:registration.name, groupName:review.groupName, before:review.before, actor:review.actor,
        summary:arrivalTime ? attendanceSummary(saved.approvedCount,saved.checkedCount,true)
          : review.summary ? attendanceSummary(approved.length,checked.length) : null,
        status:arrivalTime ? '人工确认 · ' + (saved.late ? '迟到' : '准时') : review.status,
        arrivalLabel:arrivalTime ? saved.arrivalTime.replace('T',' ') : '',
        reviewedAt:arrivalTime ? saved.reviewedAt.replace('T',' ') : ''
      } });
    } catch (err) {
      if (!this.isCurrent()) return;
      const cause = err.originalError || err;
      const code = cause.businessCode || err.code;
      if (arrivalTime && Number(code) === 4003) {
        this.resetArrival('当前无法确认到场，本次未保存。请重新核对是否仅补报名。');
      } else if (cause.statusCode === 404 || err.type === 'AUTH_EXPIRED' || err.type === 'no_network' ||
                 (code > 0 && code !== 500)) {
        this.setData({ supplementReview:null, arrivalError:cause.statusCode === 404
          ? '服务暂不可用，本次未保存。请检查服务版本和活动状态。' : err.message || '补录失败，请重新核对。' });
      } else {
        // 请求可能已提交。先刷新名单，避免一键重试产生第二个线下身份。
        this.resetSupplementDialog();
        await this.loadData();
        if (this.isCurrent()) wx.showModal({ title:'请先核对报名名单',
          content:'暂时无法确认补录结果。请在全部报名中核对姓名和签到状态，避免重复补录。', showCancel:false });
      }
    } finally {
      this.setData({ busy:false });
    }
  },

  editRegistrationInfo() {
    const reg = this.data.detailTarget;
    if (!reg || !reg.id) {
      wx.showToast({ title: '未找到报名记录', icon: 'none' });
      return;
    }

    this.closeDetailDialog();
    wx.navigateTo({
      url: `/pkg-biz/registration/index?id=${this.data.activityId}&mode=edit&registrationId=${reg.id}`
    });
  },

  buildDetailFields(reg, customFields, customData) {
    const fields = [];
    const usedKeys = new Set();

    const pushField = (label, value, extra = {}) => {
      const v = value === null || value === undefined ? '' : String(value).trim();
      if (!v) return;
      fields.push({ label, value: v, ...extra });
    };

    const sourceMap = {
      manual: '手动补录',
      code: '现场补录码'
    };
    pushField('报名来源', sourceMap[customData?._supplementSource] || '正常报名');
    usedKeys.add('_supplementSource');
    usedKeys.add('_supplementOperatorId');
    usedKeys.add('_supplementedAt');

    // 签到信息（产品要求：展示“是否已打卡”）
    pushField('是否已打卡', reg.checkinText || ((reg.checkinStatus === 'checked' || reg.checkinStatus === 'late') ? '已打卡' : '未打卡'));

    // 打卡范围（用户实际打卡地点距离活动地点的距离；未打卡/无坐标则“无”；超出范围仅标红）
    const isCheckedIn = reg.checkinStatus === 'checked' || reg.checkinStatus === 'late';
    if (!isCheckedIn) {
      pushField('打卡范围', '无');
    } else {
      const distanceValue = reg.checkinDistance;
      const hasDistance = distanceValue === 0
        || distanceValue === '0'
        || (distanceValue !== null && distanceValue !== undefined && String(distanceValue).trim() !== '');

      if (!hasDistance) {
        pushField('打卡范围', '无');
      } else {
        pushField('打卡范围', `${String(distanceValue).trim()}米`, { danger: reg.checkinValid === false });
      }
    }

    // 标准字段（优先按定义顺序展示）
    const defined = Array.isArray(customFields) ? customFields : [];
    defined.forEach((f) => {
      if (!f) return;
      const id = f.id;
      const label = f.label || id || '字段';

      let value;
      if (id === 'name') value = reg.name;
      else if (id === 'mobile') value = reg.mobile;
      else value = customData?.[id] ?? customData?.[label];

      pushField(label, value);
      if (id) usedKeys.add(id);
      if (label) usedKeys.add(label);
    });

    // 补齐 name/mobile（若未在定义中出现）
    if (!usedKeys.has('name')) {
      pushField('报名姓名', reg.name);
      usedKeys.add('name');
    }
    if (!usedKeys.has('mobile')) {
      pushField('手机号', reg.mobile);
      usedKeys.add('mobile');
    }

    // 兜底：customData 中未匹配到定义的字段
    if (customData && typeof customData === 'object') {
      Object.keys(customData).forEach((k) => {
        if (k && k.startsWith('_')) return;
        if (usedKeys.has(k)) return;
        pushField(k, customData[k]);
      });
    }

    return fields;
  },

  // 显示移除对话框
  showRemoveDialog(e) {
    const { id, userId, name, mobile } = e.currentTarget.dataset;
    this.closeDetailDialog();
    this.setData({
      showRemoveDialog: true,
      removeTarget: { id, userId, name, mobile },
      addToBlacklist: false,
      removeReason: ''
    });
  },

  closeRemoveDialog() {
    this.setData({
      showRemoveDialog: false,
      removeTarget: null,
      addToBlacklist: false,
      removeReason: ''
    });
  },

  toggleBlacklist(e) {
    this.setData({ addToBlacklist: e.detail.value });
  },

  onReasonInput(e) {
    this.setData({ removeReason: e.detail.value });
  },

  async confirmRemove() {
    const { removeTarget, addToBlacklist, removeReason, activityId } = this.data;
    if (!removeTarget || this.data.busy || !this.isCurrent()) return;
    if (addToBlacklist && (!removeTarget.mobile || !this.data.canBlacklist)) {
      return wx.showToast({ title:'无法加入黑名单', icon:'none' });
    }

    if (addToBlacklist) {
      if (!removeReason.trim()) {
        wx.showToast({ title: '请输入移除原因', icon: 'none' });
        return;
      }
      if (removeReason.trim().length < 2) {
        wx.showToast({ title: '原因至少2个字', icon: 'none' });
        return;
      }
    }

    this.setData({ busy:true });
    let removed = false;
    try {
      wx.showLoading({ title: '处理中...' });

      const removeResult = await registrationAPI.remove(removeTarget.id);
      if (removeResult.code !== 0) {
        throw new Error(removeResult.message || '移除报名失败');
      }
      removed = true;
      if (!this.isCurrent()) return wx.hideLoading();
      if (addToBlacklist && removeTarget.mobile) {
        const blacklistResult = await blacklistAPI.addBatch(activityId, {
          phones: [removeTarget.mobile],
          reason: removeReason.trim() || '从报名管理移除',
          expiryDays: null
        });

        if (blacklistResult.code !== 0) {
          throw new Error(blacklistResult.message || '加入黑名单失败');
        }
      }

      wx.hideLoading();
      wx.showToast({ title: addToBlacklist ? '已移除并加入黑名单' : '已移除报名', icon: 'success', duration: 2000 });

    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title:removed ? '已移除，加入黑名单失败' : (err.message || '操作失败'), icon:'none' });
    } finally {
      if (removed && this.isCurrent()) {
        this.closeRemoveDialog();
        await this.loadData();
      }
      this.setData({ busy:false });
    }
  },

  openDecision(e) {
    if (this.data.busy || this.data.loading || !this.isCurrent()) return;
    const { id, action } = e.currentTarget.dataset;
    const row = this.data.allRegistrations.find(r => r.id === id && r.status === 'pending');
    const approved = action === 'approve';
    if (!row || (approved && row.blocked)) return;
    const scope = this.data.scopes.find(s => s.id === String(row.groupId)) || this.data.scopes[0];
    this.setData({ decision:{ id, approved, name:row.displayName, scope, note:'' } });
  },

  closeDecision() {
    if (!this.data.busy) this.setData({ decision:null });
  },

  onDecisionInput(e) {
    this.setData({ 'decision.note':e.detail.value });
  },

  async submitDecision() {
    const { decision, busy, loading } = this.data;
    if (!decision || busy || loading || !this.isCurrent()) return;
    const { id, approved, note } = decision;
    this.setData({ busy:true });
    let error = '';
    try {
      const result = await registrationAPI.approve(id, { approved, note:approved ? '' : note.trim() });
      if (result.code !== 0) throw new Error(result.message || '审核未完成');
    } catch (err) {
      error = err.message || '无法确认审核结果，请核对最新记录';
    } finally {
      this.setData({ decision:null });
      await this.loadData();
      this.setData({ busy:false });
    }
    if (!this.isCurrent()) return;
    if (error) wx.showModal({ title:'请核对审核结果', content:error, showCancel:false });
    else wx.showToast({ title:approved ? '已通过报名' : '已拒绝报名', icon:'success' });
  },

  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.switchTab({ url: '/pages/activities/list' });
    }
  }
});
