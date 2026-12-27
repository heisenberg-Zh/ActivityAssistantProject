// utils/api.js - API封装层
const { sanitizeInput, escapeHtml } = require('./security.js');
const { requestWithRetry, NetworkErrorType, requestCache } = require('./request-manager.js');
const { transformResponse, transformRequest } = require('./data-adapter.js');
const { activities, participants, registrations, checkinRecords } = require('./mock.js');

// 模拟网络延迟
const delay = (ms = 500) => new Promise(resolve => setTimeout(resolve, ms));

// 通用请求封装（支持超时、重试、缓存、401自动刷新）
const request = async (url, options = {}) => {
  // 从全局配置获取useMock设置
  const app = getApp();
  const globalUseMock = app?.globalData?.useMock !== undefined ? app.globalData.useMock : false;
  const requestToken = wx.getStorageSync('token') || '';
  const authGeneration = app?._authGeneration || 0;
  const isCurrentSession = () => (wx.getStorageSync('token') || '') === requestToken
    && (getApp()?._authGeneration || 0) === authGeneration;
  const sessionChangedError = () => ({ type: 'SESSION_CHANGED', message: '登录状态已变化' });

  const {
    method = 'GET',
    data = {},
    mock = globalUseMock,
    useCache = false,
    cacheMaxAge = 5 * 60 * 1000,
    timeout = 10000,
    retryCount = 2,
    showLoading = false,
    showError = true,
    _retry401 = true  // 内部参数：是否重试401错误
  } = options;

  // Mock模式
  if (mock) {
    await delay(300);
    if (!isCurrentSession()) throw sessionChangedError();
    return mockRequest(url, method, data);
  }

  // 真实API调用
  let cleanedData = data;
  if (method === 'GET' && data && typeof data === 'object') {
    cleanedData = Object.keys(data).reduce((acc, key) => {
      if (data[key] !== null && data[key] !== undefined) {
        acc[key] = data[key];
      }
      return acc;
    }, {});
  }

  // 缓存检查
  if (method === 'GET' && useCache) {
    const cacheKey = requestCache.generateKey(url, cleanedData);
    const cached = requestCache.get(cacheKey);
    if (cached) {
      return cached;
    }
  }

  // 创建请求函数
  const requestFn = () => {
    return new Promise((resolve, reject) => {
      if (!isCurrentSession()) {
        reject(sessionChangedError());
        return;
      }
      const app = getApp();
      const apiBase = app?.globalData?.apiBase || '';
      const transformedData = transformRequest(cleanedData, url, method);

      wx.request({
        url: `${apiBase}${url}`,
        method,
        data: transformedData,
        header: {
          'content-type': 'application/json',
          'Authorization': wx.getStorageSync('token') ? `Bearer ${wx.getStorageSync('token')}` : ''
        },
        timeout,
        success: (res) => {
          if (!isCurrentSession()) {
            reject(sessionChangedError());
            return;
          }
          if (res.statusCode === 200) {
            try {
              let result = res.data;

              if (result && result.data !== undefined) {
                result.data = transformResponse(result.data, url);
              } else {
                result = transformResponse(result, url);
              }

              if (method === 'GET' && useCache) {
                const cacheKey = requestCache.generateKey(url, cleanedData);
                requestCache.set(cacheKey, result);
              }

              resolve(result);
            } catch (err) {
              reject({
                type: NetworkErrorType.PARSE_ERROR,
                message: '数据解析失败',
                error: err
              });
            }
          } else if (res.statusCode === 401) {
            // 未授权 - 尝试静默刷新Token
            reject({
              type: 'AUTH_EXPIRED',
              message: '登录状态已过期',
              statusCode: 401,
              needRetry: true
            });
          } else if (res.statusCode >= 500) {
            // 服务器错误
            reject({
              type: NetworkErrorType.SERVER_ERROR,
              businessCode: res.data?.code,
              message: res.data?.message || '服务器错误',
              statusCode: res.statusCode
            });
          } else {
            // 其他错误
            reject({
              type: NetworkErrorType.REQUEST_FAIL,
              businessCode: res.data?.code,
              message: res.data?.message || '请求失败',
              statusCode: res.statusCode
            });
          }
        },
        fail: (err) => {
          if (!isCurrentSession()) {
            reject(sessionChangedError());
            return;
          }
          console.error('Request fail');
          reject({
            type: NetworkErrorType.REQUEST_FAIL,
            message: err.errMsg || '网络请求失败',
            error: err
          });
        }
      });
    });
  };

  // 使用带重试的请求，并处理401错误
  try {
    const result = await requestWithRetry(requestFn, {
      timeout,
      retryCount,
      showLoading,
      showError
    });
    return result;
  } catch (error) {
    if (!isCurrentSession()) throw sessionChangedError();
    // 处理401错误 - 尝试静默登录后重试
    if (error.type === 'AUTH_EXPIRED' && error.needRetry && _retry401) {
      console.log('🔄 检测到401错误，尝试静默登录后重试...');

      try {
        // 调用app的静默登录方法
        const app = getApp();
        if (app && app.performSilentLogin) {
          await app.performSilentLogin();

          // 检查登录是否成功
          const newToken = wx.getStorageSync('token');
          if (newToken) {
            console.log('✅ 静默登录成功，重新发起请求');

            // 重新发起请求（禁用401重试，避免死循环）
            return request(url, {
              ...options,
              _retry401: false
            });
          }
        }
      } catch (loginErr) {
        console.error('❌ 静默登录失败');
      }

      // 静默登录失败，提示用户手动登录
      wx.showModal({
        title: '登录已过期',
        content: '请重新登录后继续使用',
        showCancel: false,
        confirmText: '去登录',
        success: (res) => {
          if (res.confirm) {
            wx.navigateTo({ url: '/pages/auth/login' });
          }
        }
      });
    }

    // 抛出原始错误
    throw error;
  }
};

const downloadFileWithAuth = (url, params = {}) => {
  return new Promise((resolve, reject) => {
    const app = getApp();
    const apiBase = app?.globalData?.apiBase || '';
    const query = Object.keys(params || {})
      .filter(key => params[key] !== null && params[key] !== undefined && params[key] !== '')
      .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
      .join('&');

    wx.downloadFile({
      url: `${apiBase}${url}${query ? '?' + query : ''}`,
      header: {
        'Authorization': wx.getStorageSync('token') ? `Bearer ${wx.getStorageSync('token')}` : ''
      },
      success: (res) => {
        if (res.statusCode === 200 && res.tempFilePath) {
          resolve(res.tempFilePath);
          return;
        }
        if (url === '/api/activities/export' && (res.statusCode === 403 || res.statusCode === 409)) {
          reject(new Error('导出范围已变化，请重新确认'));
          return;
        }
        reject(new Error(`下载失败 (${res.statusCode})`));
      },
      fail: (err) => {
        reject(new Error(err.errMsg || '下载失败'));
      }
    });
  });
};

const ACTIVITY_LIST_DIRTY_KEY = 'activity_list_dirty';

const clearRequestCache = () => {
  requestCache.clear();
};

const clearActivityCaches = () => {
  clearRequestCache();
};

const invalidateActivityCaches = () => {
  clearActivityCaches();

  try {
    wx.setStorageSync(ACTIVITY_LIST_DIRTY_KEY, true);
  } catch (err) {
    console.warn('标记活动列表刷新失败');
  }
};

const consumeActivityListDirty = () => {
  try {
    const isDirty = !!wx.getStorageSync(ACTIVITY_LIST_DIRTY_KEY);
    if (isDirty) {
      wx.removeStorageSync(ACTIVITY_LIST_DIRTY_KEY);
      requestCache.clear();
    }
    return isDirty;
  } catch (err) {
    console.warn('读取活动列表刷新标记失败');
    return false;
  }
};

const requestActivityMutation = async (url, options = {}) => {
  const result = await request(url, options);
  if (result && result.code === 0) {
    invalidateActivityCaches();
  }
  return result;
};

const getMockUserProfile = () => {
  const stored = wx.getStorageSync('mockUserProfile') || {};
  return {
    id: stored.id || wx.getStorageSync('currentUserId') || 'mock-user',
    nickname: stored.nickname || stored.nickName || '体验用户',
    avatar: stored.avatar || stored.avatarUrl || '/images/system-avatars/avatar_001.jpg',
    avatarSource: stored.avatarSource || 'SYSTEM',
    avatarNoticePending: stored.avatarNoticePending === true,
    role: stored.role || 'user',
    phone: stored.phone || ''
  };
};

// Mock数据请求处理
const mockRequest = (url, method, data) => {

  // 活动相关接口
  if (url === '/api/activities' && method === 'GET') {
    return { code: 0, data: activities, message: 'success' };
  }

  if (url.startsWith('/api/activities/') && method === 'GET') {
    const id = url.split('/').pop();
    const activity = activities.find(a => a.id === id);
    return { code: 0, data: activity, message: 'success' };
  }

  if (url === '/api/activities' && method === 'POST') {
    // 安全清理：防止XSS注入
    const safeData = {
      ...data,
      title: sanitizeInput(data.title, { maxLength: 50 }),
      desc: data.desc ? sanitizeInput(data.desc, { maxLength: 500 }) : '',
      place: data.place ? sanitizeInput(data.place, { maxLength: 100 }) : '',
      address: data.address ? sanitizeInput(data.address, { maxLength: 200 }) : ''
    };

    // 根据定时发布设置确定活动状态
    let activityStatus = safeData.status || 'published';

    // 如果是定时发布（有 scheduledPublishTime 且时间在未来）
    if (safeData.scheduledPublishTime) {
      const scheduledTime = new Date(safeData.scheduledPublishTime);
      const now = new Date();

      if (scheduledTime > now) {
        activityStatus = '预发布';  // 定时发布待执行
      } else {
        activityStatus = 'published';  // 时间已过，立即发布
        safeData.actualPublishTime = now.toISOString();
      }
    } else {
      // 立即发布
      activityStatus = 'published';
      safeData.actualPublishTime = new Date().toISOString();
    }

    const newActivity = {
      id: 'a' + (activities.length + 1),
      ...safeData,
      status: activityStatus,
      joined: 0,
      createdAt: new Date().toISOString()
    };
    activities.push(newActivity);

    const message = activityStatus === '预发布' ? '定时发布设置成功' : '创建成功';
    return { code: 0, data: newActivity, message };
  }

  // 更新活动
  if (url.match(/^\/api\/activities\/[^/]+$/) && method === 'PUT') {
    const activityId = url.split('/')[3];
    const activityIndex = activities.findIndex(a => a.id === activityId);

    if (activityIndex === -1) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 安全清理：防止XSS注入
    const safeData = {
      ...data,
      title: data.title ? sanitizeInput(data.title, { maxLength: 50 }) : activities[activityIndex].title,
      desc: data.desc !== undefined ? sanitizeInput(data.desc, { maxLength: 500 }) : activities[activityIndex].desc,
      place: data.place !== undefined ? sanitizeInput(data.place, { maxLength: 100 }) : activities[activityIndex].place,
      address: data.address !== undefined ? sanitizeInput(data.address, { maxLength: 200 }) : activities[activityIndex].address
    };

    // 根据定时发布设置确定活动状态
    let activityStatus = safeData.status || activities[activityIndex].status;

    // 如果是定时发布（有 scheduledPublishTime 且时间在未来）
    if (safeData.scheduledPublishTime) {
      const scheduledTime = new Date(safeData.scheduledPublishTime);
      const now = new Date();

      if (scheduledTime > now) {
        activityStatus = '预发布';  // 定时发布待执行
      } else {
        activityStatus = 'published';  // 时间已过，立即发布
        safeData.actualPublishTime = safeData.actualPublishTime || now.toISOString();
      }
    } else if (safeData.scheduledPublishTime === null) {
      // 显式设置为 null，表示取消定时发布，立即发布
      activityStatus = 'published';
      safeData.actualPublishTime = safeData.actualPublishTime || new Date().toISOString();
    }

    // 更新活动数据
    const updatedActivity = {
      ...activities[activityIndex],
      ...safeData,
      status: activityStatus,
      updatedAt: new Date().toISOString()
    };

    activities[activityIndex] = updatedActivity;

    const message = activityStatus === '预发布' ? '定时发布设置成功' : '更新成功';
    return { code: 0, data: updatedActivity, message };
  }

  // 取消活动
  if (url.match(/^\/api\/activities\/[^/]+\/cancel$/) && method === 'POST') {
    const activityId = url.split('/')[3];
    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 更新活动状态为已取消
    activity.status = '已取消';
    activity.canceledAt = new Date().toISOString();

    return {
      code: 0,
      data: activity,
      message: '活动已取消'
    };
  }

  // 报名相关接口
  if (url === '/api/registrations' && method === 'POST') {
    // 安全清理：防止XSS注入
    const safeData = {
      ...data,
      name: data.name ? sanitizeInput(data.name, { maxLength: 20 }) : ''
      // 手机号在validator.js中已经验证，这里不需要额外清理
    };

    const newReg = {
      id: 'r' + (registrations.length + 1),
      ...safeData,
      status: data.needReview ? 'pending' : 'approved',
      registeredAt: new Date().toISOString()
    };
    registrations.push(newReg);
    return { code: 0, data: newReg, message: '报名成功' };
  }

  if (url.startsWith('/api/registrations/activity/')) {
    const activityId = url.split('/').pop();
    const regs = registrations.filter(r => r.activityId === activityId);
    return { code: 0, data: regs, message: 'success' };
  }

  // 审核报名（通过/拒绝）
  if (url.match(/^\/api\/registrations\/[^/]+\/approve$/) && method === 'PUT') {
    const registrationId = url.split('/')[3];
    const { status, note } = data;  // status: 'approved' 或 'rejected'

    const reg = registrations.find(r => r.id === registrationId);

    if (!reg) {
      return { code: -1, data: null, message: '报名记录不存在' };
    }

    // 更新状态
    reg.status = status;
    const now = new Date();
    const timestamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    if (status === 'approved') {
      reg.approvedAt = timestamp;
    } else if (status === 'rejected') {
      reg.rejectedAt = timestamp;
      reg.rejectNote = note || '';
    }

    return {
      code: 0,
      data: reg,
      message: status === 'approved' ? '已通过审核' : '已拒绝'
    };
  }

  // 删除/移除报名
  if (url.match(/^\/api\/registrations\/[^/]+$/) && method === 'DELETE') {
    const registrationId = url.split('/')[3];

    const index = registrations.findIndex(r => r.id === registrationId);

    if (index === -1) {
      return { code: -1, data: null, message: '报名记录不存在' };
    }

    // 移除报名记录
    registrations.splice(index, 1);

    return { code: 0, data: null, message: '已移除报名' };
  }

  // 签到相关接口
  if (url === '/api/checkins' && method === 'POST') {
    const currentUserId = getApp()?.globalData?.currentUserId || wx.getStorageSync('currentUserId');
    const registration = registrations.find(r => r.activityId === data.activityId && r.userId === currentUserId && r.status === 'approved');
    const newCheckin = {
      id: 'c' + (checkinRecords.length + 1),
      ...data,
      userId: currentUserId,
      registrationId: registration?.id || '',
      isLate: false,
      isValid: true,
      distance: 0,
      checkinTime: new Date().toISOString()
    };
    checkinRecords.push(newCheckin);
    return { code: 0, data: newCheckin, message: '签到成功' };
  }

  if (url.startsWith('/api/checkins/my/activity/')) {
    const activityId = url.split('/').pop();
    const currentUserId = getApp()?.globalData?.currentUserId || wx.getStorageSync('currentUserId');
    const registration = registrations.find(r => r.activityId === activityId && r.userId === currentUserId);
    const checkin = registration ? checkinRecords.find(c => c.registrationId === registration.id && c.isValid !== false) : null;
    return {
      code: 0,
      data: {
        activityId,
        registrationId: registration?.status === 'approved' ? registration.id : null,
        hasApprovedRegistration: registration?.status === 'approved',
        checked: Boolean(registration?.status === 'approved' && checkin),
        checkinTime: checkin?.checkinTime || null,
        isLate: checkin?.isLate ?? null,
        isValid: checkin?.isValid ?? null,
        distance: checkin?.distance ?? null
      },
      message: 'success'
    };
  }

  if (url.startsWith('/api/checkins/activity/') && url.endsWith('/overview')) {
    const activityId = url.split('/')[4];
    const activity = activities.find(item => item.id === activityId) || {};
    const approved = registrations.filter(item => item.activityId === activityId && item.status === 'approved');
    const rows = approved.map(registration => {
      const checkin = checkinRecords.find(item => item.registrationId === registration.id);
      const user = participants.find(item => item.id === registration.userId) || {};
      return { registration, checkin, user };
    });
    const checkedCount = rows.filter(row => row.checkin?.isValid === true).length;
    const uncheckedCount = rows.length - checkedCount;
    const lateCount = rows.filter(row => row.checkin?.isValid && row.checkin.isLate).length;
    const outOfRangeCount = rows.filter(row => row.checkin?.isValid === false).length;
    const filter = data.status || 'all';
    const filtered = rows.filter(row => {
      if (filter === 'pending') return false;
      if (filter === 'unchecked') return !row.checkin?.isValid;
      if (filter === 'late') return Boolean(row.checkin?.isValid && row.checkin.isLate);
      if (filter === 'out_of_range') return row.checkin?.isValid === false;
      return true;
    });
    const page = Number(data.page || 0);
    const size = Number(data.size || 20);
    const content = filtered.slice(page * size, (page + 1) * size).map(({ registration, checkin, user }) => ({
      registrationId: registration.id,
      userId: registration.userId,
      registrationName: registration.name,
      userNickname: user.nickname,
      userAvatar: user.avatar,
      checkinTime: checkin?.checkinTime || null,
      isLate: checkin?.isLate || false,
      isValid: checkin ? checkin.isValid : null,
      distance: checkin?.distance ?? null
    }));
    const totalPages = Math.ceil(filtered.length / size);
    return {
      code: 0,
      data: {
        activityId,
        activityTitle: activity.title || '',
        activityStatus: activity.status || '',
        startTime: activity.startTime || null,
        endTime: activity.endTime || null,
        needCheckin: activity.needCheckin !== false,
        locationVerificationConfigured: activity.latitude !== null && activity.latitude !== undefined && activity.longitude !== null && activity.longitude !== undefined,
        checkinRadius: activity.checkinRadius || 500,
        approvedCount: rows.length,
        checkedCount,
        uncheckedCount,
        lateCount,
        outOfRangeCount,
        participants: { content, number: page, size, totalElements: filtered.length, totalPages, hasNext: page + 1 < totalPages }
      },
      message: 'success'
    };
  }

  if (url.includes('/verifications')) {
    return method === 'GET' ? {code:0, data:{content:[], totalPages:0}} : {code:400, message:'模拟模式暂不支持核实操作'};
  }
  if (url.startsWith('/api/checkins/activity/')) {
    const activityId = url.split('/').pop();
    const records = checkinRecords.filter(c => c.activityId === activityId);
    return { code: 0, data: records, message: 'success' };
  }

  // 用户相关接口
  if (url === '/api/user/profile' && method === 'GET') {
    return { code: 0, data: getMockUserProfile(), message: 'success' };
  }

  if (url === '/api/user/profile' && method === 'PUT') {
    const user = { ...getMockUserProfile(), ...data };
    wx.setStorageSync('mockUserProfile', user);
    return { code: 0, data: user, message: '保存成功' };
  }

  if (url === '/api/user/profile/avatar-notice/acknowledge' && method === 'POST') {
    const user = { ...getMockUserProfile(), avatarNoticePending: false };
    wx.setStorageSync('mockUserProfile', user);
    return { code: 0, data: null, message: 'success' };
  }

  // 注意：收藏功能已改用真实后端API，不再使用Mock数据

  // 消息相关接口（使用本地存储持久化，兼容 notification.js）
  if (url === '/api/messages/unread-count' && method === 'GET') {
    return { code: 0, data: (wx.getStorageSync('notifications') || []).filter(m => !m.isRead).length };
  }
  if (url === '/api/messages/my' && method === 'GET') {
    // 获取我的消息列表（使用与 notification.js 相同的存储key）
    const messages = wx.getStorageSync('notifications') || [];

    // 按时间倒序排列
    messages.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return {
      code: 0,
      data: messages,
      message: 'success'
    };
  }

  if (url.startsWith('/api/messages/') && url.endsWith('/read') && method === 'PUT') {
    // 标记消息已读
    const messageId = url.split('/')[3];
    const messages = wx.getStorageSync('notifications') || [];
    const message = messages.find(m => m.id === messageId);

    if (message) {
      message.isRead = true;
      wx.setStorageSync('notifications', messages);
      return { code: 0, data: message, message: '标记成功' };
    }

    return { code: -1, data: null, message: '消息不存在' };
  }

  if (url.startsWith('/api/messages/') && method === 'DELETE') {
    // 删除消息
    const messageId = url.split('/')[3];
    let messages = wx.getStorageSync('notifications') || [];
    const originalLength = messages.length;

    messages = messages.filter(m => m.id !== messageId);
    wx.setStorageSync('notifications', messages);

    if (messages.length < originalLength) {
      return { code: 0, data: null, message: '删除成功' };
    }

    return { code: -1, data: null, message: '消息不存在' };
  }

  // 批量标记消息已读
  if (url === '/api/messages/mark-all-read' && method === 'PUT') {
    const messages = wx.getStorageSync('notifications') || [];
    messages.forEach(m => m.isRead = true);
    wx.setStorageSync('notifications', messages);
    return { code: 0, data: null, message: '全部已读' };
  }

  // 管理员管理相关接口（临时使用Mock模式）
  // 获取活动管理员列表
  if (url.match(/^\/api\/activities\/[^/]+\/administrators$/) && method === 'GET') {
    const activityId = url.split('/')[3];
    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 返回管理员列表（包含用户详情）
    const administrators = (activity.administrators || []).map(admin => {
      const user = participants.find(p => p.id === admin.userId);
      return {
        ...admin,
        userName: user?.name || '未知用户',
        userAvatar: user?.avatar || '',
        userPhone: user?.phone || ''
      };
    });

    return { code: 0, data: administrators, message: 'success' };
  }

  // 添加管理员
  if (url.match(/^\/api\/activities\/[^/]+\/administrators$/) && method === 'POST') {
    const activityId = url.split('/')[3];
    const { userId } = data;

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 检查用户是否存在
    const user = participants.find(p => p.id === userId);
    if (!user) {
      return { code: -1, data: null, message: '用户不存在' };
    }

    // 初始化管理员列表
    if (!activity.administrators) {
      activity.administrators = [];
    }

    // 检查是否已经是管理员
    const isAlreadyAdmin = activity.administrators.some(admin => admin.userId === userId);
    if (isAlreadyAdmin) {
      return { code: -1, data: null, message: '该用户已经是管理员' };
    }

    // 添加管理员
    const now = new Date();
    const addedAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    const newAdmin = {
      userId,
      addedAt,
      addedBy: 'u1'  // TODO: 应该从当前用户获取
    };

    activity.administrators.push(newAdmin);

    return {
      code: 0,
      data: {
        ...newAdmin,
        userName: user.name,
        userAvatar: user.avatar || '',
        userPhone: user.phone || ''
      },
      message: '添加成功'
    };
  }

  // 移除管理员
  if (url.match(/^\/api\/activities\/[^/]+\/administrators\/[^/]+$/) && method === 'DELETE') {
    const pathParts = url.split('/');
    const activityId = pathParts[3];
    const userId = pathParts[5];

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    if (!activity.administrators) {
      return { code: -1, data: null, message: '该用户不是管理员' };
    }

    // 移除管理员
    const index = activity.administrators.findIndex(admin => admin.userId === userId);
    if (index === -1) {
      return { code: -1, data: null, message: '该用户不是管理员' };
    }

    activity.administrators.splice(index, 1);

    return { code: 0, data: null, message: '移除成功' };
  }

  // 获取可添加为管理员的用户列表
  if (url === '/api/users/available-administrators' && method === 'GET') {
    const { activityId } = data;

    if (!activityId) {
      return { code: -1, data: null, message: '活动ID不能为空' };
    }

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 排除创建者和已有管理员
    const adminUserIds = (activity.administrators || []).map(admin => admin.userId);
    const availableUsers = participants.filter(p => {
      return p.id !== activity.organizerId && !adminUserIds.includes(p.id);
    });

    return {
      code: 0,
      data: availableUsers.map(user => ({
        id: user.id,
        name: user.name,
        avatar: user.avatar || '',
        phone: user.phone || ''
      })),
      message: 'success'
    };
  }

  // 白名单管理相关接口（临时使用Mock模式）
  // 获取活动白名单列表
  if (url.match(/^\/api\/activities\/[^/]+\/whitelist$/) && method === 'GET') {
    const activityId = url.split('/')[3];
    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 统一为 userId 维度：返回 { id, nickname, avatar, phone }
    const rawList = Array.isArray(activity.whitelist) ? activity.whitelist : [];
    const userIds = rawList
      .map(item => (typeof item === 'string' ? item : (item.userId || item.id)))
      .filter(Boolean);

    const whitelist = userIds.map(uid => {
      const user = participants.find(p => p.id === uid);
      return {
        id: uid,
        nickname: user?.name || '未知用户',
        avatar: user?.avatar || '',
        phone: user?.phone || user?.mobile || ''
      };
    });

    return { code: 0, data: whitelist, message: 'success' };
  }

  // 批量添加白名单
  if (url.match(/^\/api\/activities\/[^/]+\/whitelist$/) && method === 'POST') {
    const activityId = url.split('/')[3];
    const { phones, userIds } = data;  // 支持按手机号或用户ID批量添加

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 初始化白名单数组（存 userId 字符串）
    if (!Array.isArray(activity.whitelist)) {
      activity.whitelist = [];
    }
    // 若是旧格式对象数组，先迁移为 userId 字符串数组
    activity.whitelist = activity.whitelist
      .map(item => (typeof item === 'string' ? item : (item.userId || item.id)))
      .filter(Boolean);

    let addedCount = 0;
    const unresolvedPhones = [];

    // 按手机号添加（解析为 userId，手机号需绑定账号）
    if (phones && Array.isArray(phones)) {
      phones.forEach(phone => {
        const p = String(phone || '').trim();
        if (!p) return;
        const user = participants.find(u => u.phone === p || u.mobile === p);
        if (!user) {
          unresolvedPhones.push(p);
          return;
        }
        if (!activity.whitelist.includes(user.id)) {
          activity.whitelist.push(user.id);
          addedCount++;
        }
      });
    }

    // 按用户ID添加
    if (userIds && Array.isArray(userIds)) {
      userIds.forEach(uid => {
        const id = String(uid || '').trim();
        if (!id) return;
        if (!activity.whitelist.includes(id)) {
          activity.whitelist.push(id);
          addedCount++;
        }
      });
    }

    return {
      code: 0,
      data: { addedCount, unresolvedPhones },
      message: unresolvedPhones.length > 0
        ? `添加白名单成功，新增${addedCount}人，${unresolvedPhones.length}个手机号未绑定账号已跳过`
        : `添加白名单成功，新增${addedCount}人`
    };
  }

  // 移除白名单
  if (url.match(/^\/api\/activities\/[^/]+\/whitelist\/[^/]+$/) && method === 'DELETE') {
    const pathParts = url.split('/');
    const activityId = pathParts[3];
    const key = decodeURIComponent(pathParts[5]);  // userId或手机号

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    if (!Array.isArray(activity.whitelist)) {
      return { code: -1, data: null, message: '该条目不存在' };
    }

    // 兼容：手机号 -> userId
    let userId = key;
    if (/^1[3-9]\d{9}$/.test(key)) {
      const user = participants.find(u => u.phone === key || u.mobile === key);
      userId = user?.id || key;
    }

    const index = activity.whitelist.findIndex(u => u === userId);
    if (index < 0) {
      return { code: -1, data: null, message: '该条目不存在' };
    }

    activity.whitelist.splice(index, 1);

    return { code: 0, data: null, message: '移除成功' };
  }

  // 获取活动已报名用户列表（用于白名单选择）
  if (url.match(/^\/api\/activities\/[^/]+\/registered-users$/) && method === 'GET') {
    const activityId = url.split('/')[3];

    // 获取活动的 pending + approved 报名记录
    const activityRegs = registrations.filter(r =>
      r.activityId === activityId && (r.status === 'approved' || r.status === 'pending')
    );

    const registeredUsers = activityRegs.map(reg => {
      const user = participants.find(p => p.id === reg.userId);
      return {
        userId: reg.userId,
        nickname: user?.name || reg.name || '未知用户',
        avatar: user?.avatar || '',
        phone: user?.phone || reg.mobile || reg.phone || '',
        registrationStatus: reg.status,
        registrationId: reg.id,
        registeredAt: reg.registeredAt || reg.createdAt || ''
      };
    });

    return { code: 0, data: registeredUsers, message: 'success' };
  }

  // 黑名单管理相关接口（临时使用Mock模式）
  // 获取活动黑名单列表
  if (url.match(/^\/api\/activities\/[^/]+\/blacklist$/) && method === 'GET') {
    const activityId = url.split('/')[3];
    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    // 返回黑名单列表（userId维度）
    const rawList = Array.isArray(activity.blacklist) ? activity.blacklist : [];
    const blacklist = rawList.map(item => {
      const entry = item || {};
      const uid = typeof entry === 'string' ? entry : (entry.userId || entry.id || '');
      const user = participants.find(p => p.id === uid) ||
                   participants.find(p => entry.phone && (p.phone === entry.phone || p.mobile === entry.phone));

      return {
        userId: user?.id || uid || null,
        nickname: user?.name || '未知用户',
        avatar: user?.avatar || '',
        phone: user?.phone || user?.mobile || entry.phone || '',
        reason: entry.reason || '',
        isActive: entry.isActive !== false,
        expiresAt: entry.expiresAt || entry.expiryTime || null,
        addedAt: entry.addedAt || ''
      };
    });

    return { code: 0, data: blacklist, message: 'success' };
  }

  // 批量添加黑名单
  if (url.match(/^\/api\/activities\/[^/]+\/blacklist$/) && method === 'POST') {
    const activityId = url.split('/')[3];
    const { userIds, phones, reason, expiryDays } = data;  // userIds/phones 二选一或混用，最终落库为 userId

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    if (!Array.isArray(activity.blacklist)) {
      activity.blacklist = [];
    }

    const now = new Date();
    const addedAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const addedBy = 'u1';  // TODO: 应该从当前用户获取

    let addedCount = 0;

    // 计算过期时间
    let expiresAt = null;
    if (expiryDays && expiryDays > 0) {
      const expiryDate = new Date(now);
      expiryDate.setDate(expiryDate.getDate() + parseInt(expiryDays));
      expiresAt = expiryDate.toISOString();
    }

    const existingUserIdSet = new Set(
      activity.blacklist
        .map(item => (typeof item === 'string' ? item : (item.userId || item.id)))
        .filter(Boolean)
    );

    const targetUserIds = [];
    const unresolvedPhones = [];

    if (userIds && Array.isArray(userIds)) {
      userIds.forEach(uid => {
        const id = String(uid || '').trim();
        if (id) targetUserIds.push(id);
      });
    }

    if (phones && Array.isArray(phones)) {
      phones.forEach(phone => {
        const p = String(phone || '').trim();
        if (!p) return;
        const user = participants.find(u => u.phone === p || u.mobile === p);
        if (!user) {
          unresolvedPhones.push(p);
          return;
        }
        targetUserIds.push(user.id);
      });
    }

    targetUserIds.forEach(uid => {
      if (existingUserIdSet.has(uid)) return;
      activity.blacklist.push({
        userId: uid,
        reason: reason || '',
        isActive: true,
        expiresAt,
        addedAt,
        addedBy
      });
      existingUserIdSet.add(uid);
      addedCount++;
    });

    return {
      code: 0,
      data: { addedCount, unresolvedPhones },
      message: unresolvedPhones.length > 0
        ? `添加黑名单成功，新增${addedCount}人，${unresolvedPhones.length}个手机号未绑定账号已跳过`
        : `添加黑名单成功，新增${addedCount}人`
    };
  }

  // 移除黑名单
  if (url.match(/^\/api\/activities\/[^/]+\/blacklist\/[^/]+$/) && method === 'DELETE') {
    const pathParts = url.split('/');
    const activityId = pathParts[3];
    const key = decodeURIComponent(pathParts[5]); // userId 或手机号

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    if (!Array.isArray(activity.blacklist)) {
      return { code: -1, data: null, message: '该条目不存在' };
    }

    let userId = key;
    if (/^1[3-9]\d{9}$/.test(key)) {
      const user = participants.find(u => u.phone === key || u.mobile === key);
      userId = user?.id || key;
    }

    const index = activity.blacklist.findIndex(b => (b.userId || b.id) === userId);
    if (index === -1) {
      return { code: -1, data: null, message: '该条目不存在' };
    }

    activity.blacklist.splice(index, 1);

    return { code: 0, data: null, message: '移除成功' };
  }

  // 切换黑名单启用/禁用状态
  if (url.match(/^\/api\/activities\/[^/]+\/blacklist\/[^/]+\/toggle$/) && method === 'PUT') {
    const pathParts = url.split('/');
    const activityId = pathParts[3];
    const key = decodeURIComponent(pathParts[5]); // userId 或手机号

    const activity = activities.find(a => a.id === activityId);

    if (!activity) {
      return { code: -1, data: null, message: '活动不存在' };
    }

    if (!Array.isArray(activity.blacklist)) {
      return { code: -1, data: null, message: '该条目不存在' };
    }

    let userId = key;
    if (/^1[3-9]\d{9}$/.test(key)) {
      const user = participants.find(u => u.phone === key || u.mobile === key);
      userId = user?.id || key;
    }

    const item = activity.blacklist.find(b => (b.userId || b.id) === userId);
    if (!item) {
      return { code: -1, data: null, message: '该条目不存在' };
    }

    // 切换状态
    item.isActive = !item.isActive;

    return {
      code: 0,
      data: { isActive: item.isActive },
      message: item.isActive ? '已启用' : '已禁用'
    };
  }

  // 用户反馈API（临时使用Mock模式）
  // 提交用户反馈
  if (url === '/api/feedback' && method === 'POST') {
    const { content, contactInfo } = data;

    // 验证反馈内容
    if (!content || !content.trim()) {
      return { code: -1, data: null, message: '反馈内容不能为空' };
    }

    if (content.trim().length < 5) {
      return { code: -1, data: null, message: '反馈内容至少5个字' };
    }

    if (content.trim().length > 500) {
      return { code: -1, data: null, message: '反馈内容不能超过500字' };
    }

    // 创建反馈记录
    const feedback = {
      id: 'fb' + Date.now(),
      userId: 'u1',  // TODO: 应从当前用户获取
      content: content.trim(),
      contactInfo: contactInfo ? contactInfo.trim() : '',
      status: 'pending',  // pending, processing, resolved
      createdAt: new Date().toISOString()
    };

    // 实际应该保存到数据库，这里只是模拟

    return {
      code: 0,
      data: feedback,
      message: '提交成功，感谢您的反馈！'
    };
  }

  // 系统管理员身份检查（Mock模式下默认非管理员）
  // 应用配置（Mock模式下默认关闭开关）
  if (url === '/api/app-config/create-activity' && method === 'GET') {
    return { code: 0, data: { createActivityAdminOnly: false }, message: 'success' };
  }

  if (url === '/api/admin/me' && method === 'GET') {
    return { code: 0, data: { systemAdmin: false }, message: 'success' };
  }

  return { code: -1, data: null, message: '接口未实现' };
};

// 活动API
const activityAPI = {
  clearActivityCaches,
  consumeActivityListDirty,

  // 活动列表包含当前账号的报名摘要及实时余位，跨账号与报名操作后均需重新获取。
  getList: (params = {}) => request('/api/activities', {
    method: 'GET',
    data: params,  // 支持 type, status, keyword, page, size, sort 等参数
    useCache: false,
    showLoading: false
  }),

  // 获取活动详情（启用缓存）
  getDetail: (id, params = {}, options = {}) => request(`/api/activities/${id}`, {
    method: 'GET',
    data: params,
    useCache: false, // 活动详情可能包含按当前用户权限计算的字段，不跨会话复用
    showError: options.showError !== false,
    showLoading: false
  }),

  // 获取私密活动分享token（仅相关人可获取）
  getShareToken: (id) => request(`/api/activities/${id}/share-token`, {
    method: 'GET',
    useCache: false,
    showLoading: false
  }),

  // 当前账号发起、管理、待审或已通过报名的私密活动
  getRelatedPrivateActivities: (params = {}) => request('/api/activities/related-private', {
    method: 'GET',
    data: params,
    useCache: false,
    showLoading: false
  }),

  // 获取我创建的活动列表
  getMyActivities: (params = {}, options = {}) => request('/api/activities/my-activities', {
    showError: options.showError !== false,
    method: 'GET',
    data: params,  // 支持分页参数
    useCache: false,
    showLoading: false
  }),

  // 获取我管理的活动列表（管理员）
  getManagedActivities: (params = {}, options = {}) => request('/api/activities/managed-activities', {
    showError: options.showError !== false,
    method: 'GET',
    data: params,
    useCache: false,
    showLoading: false
  }),

  getExportSummary: (params = {}) => request('/api/activities/export/summary', {
    method: 'GET',
    data: params,
    useCache: false,
    showLoading: false
  }),

  getExportHistory: (params = {}) => request('/api/activities/export/history', {
    method: 'GET',
    data: params,
    useCache: false,
    showLoading: false
  }),

  exportActivities: (params = {}) => downloadFileWithAuth('/api/activities/export', params),

  // 创建活动（显示loading，增加超时时间）
  create: (data) => requestActivityMutation('/api/activities', {
    method: 'POST',
    data,
    timeout: 15000,
    showLoading: true,
    loadingText: '创建中...',
    retryCount: 1
  }),

  // 更新活动
  update: (id, data) => requestActivityMutation(`/api/activities/${id}`, {
    method: 'PUT',
    data,
    showLoading: true,
    loadingText: '保存中...'
  }),

  // 删除活动
  delete: (id) => requestActivityMutation(`/api/activities/${id}`, {
    method: 'DELETE',
    showLoading: true,
    loadingText: '删除中...'
  }),

  // 发布活动
  publish: (id) => requestActivityMutation(`/api/activities/${id}/publish`, {
    method: 'POST',
    showLoading: true,
    loadingText: '发布中...'
  }),

  // 取消活动
  cancel: (id) => requestActivityMutation(`/api/activities/${id}/cancel`, {
    method: 'POST',
    showLoading: true,
    loadingText: '取消中...'
  })
};

// 报名API
const registrationAPI = {
  // 创建报名（显示loading）
  create: (data) => requestActivityMutation('/api/registrations', {
    method: 'POST',
    data,
    timeout: 10000,
    showLoading: true,
    loadingText: '提交中...',
    retryCount: 0
  }),

  // 取消报名（用户自己取消）
  cancel: (id) => requestActivityMutation(`/api/registrations/${id}`, {
    method: 'DELETE',
    showLoading: true,
    loadingText: '取消中...'
  }),

  // 移除报名（管理员移除）
  remove: (id) => requestActivityMutation(`/api/registrations/${id}`, {
    method: 'DELETE',
    showLoading: false  // 管理员操作不显示全局loading
  }),

  // 获取报名详情
  update: (id, data) => requestActivityMutation(`/api/registrations/${id}`, {
    method: 'PUT',
    data,
    showLoading: true,
    loadingText: '保存中...'
  }),

  getSupplementCode: (activityId) => request(`/api/registrations/activity/${activityId}/supplement-code`, {
    method: 'GET',
    useCache: false
  }),

  verifySupplementCode: (activityId, code) => request(`/api/registrations/activity/${activityId}/supplement-code/verify`, {
    method: 'GET',
    data: { code },
    useCache: false,
    showLoading: true,
    loadingText: '校验中...'
  }),

  createManualSupplement: (activityId, data) => requestActivityMutation(`/api/registrations/activity/${activityId}/supplement/manual`, {
    retryCount: 0, _retry401: false, showError: false,
    method: 'POST',
    data,
    showLoading: true,
    loadingText: '补录中...'
  }),
  // 与普通补录分开，旧版服务不能忽略到场要求而只写报名。
  createManualSupplementWithArrival: (activityId, registration, arrivalTime) =>
    requestActivityMutation(`/api/registrations/activity/${activityId}/supplement/manual-arrival`, {
      method:'POST', data:{ registration, arrivalTime },
      retryCount:0, _retry401:false, showError:false, showLoading:true, loadingText:'正在确认到场'
    }),


  createCodeSupplement: (activityId, data) => requestActivityMutation(`/api/registrations/activity/${activityId}/supplement/code`, {
    retryCount: 0,
    method: 'POST',
    data,
    showLoading: true,
    loadingText: '提交中...'
  }),

  getDetail: (id) => request(`/api/registrations/${id}`, {
    method: 'GET',
    useCache: false
  }),

  // 获取我的报名列表
  getMyRegistrations: (params = {}, options = {}) => request('/api/registrations/my', {
    showError: options.showError !== false,
    method: 'GET',
    data: params,  // 支持分页参数
    useCache: false // 报名数据实时性要求高，不缓存
  }),

  // 获取活动报名列表
  getByActivity: (activityId, params = {}) => request(`/api/registrations/activity/${activityId}`, {
    method: 'GET',
    data: params,  // 支持分页参数
    useCache: false // 报名数据实时性要求高，不缓存
  }),

  // 获取参与成员名单；后端仅为有权限的查看者返回已开放字段
  getParticipants: (activityId, params = {}, { silent = false } = {}) => request(`/api/registrations/activity/${activityId}/participants`, {
    method: 'GET',
    data: params,
    useCache: false,
    showError: !silent,
    retryCount: silent ? 0 : 2
  }),

  // 获取当前用户在同系列活动中的最近一次报名
  getLatestBySeries: (seriesId) => request(`/api/registrations/series/${seriesId}/latest`, {
    method: 'GET',
    useCache: false
  }),

  // 审核报名
  approve: (id, data) => requestActivityMutation(`/api/registrations/${id}/approve`, {
    method: 'PUT',
    data, retryCount: 0,  // 服务端只接受待审记录，避免重复提交
    showLoading: true,
    loadingText: '处理中...'
  })
};

// 签到API
const checkinAPI = {
  // 创建签到（显示loading）
  create: (data) => request('/api/checkins', {
    method: 'POST',
    data,
    timeout: 8000,
    showLoading: true,
    loadingText: '签到中...',
    retryCount: 0
  }),

  apply: (id, data) => request(`/api/checkins/activity/${id}/verifications`, {
    method: 'POST', data, retryCount: 0
  }),
  decide: (id, verificationId, data) => request(`/api/checkins/activity/${id}/verifications/${verificationId}`, {
    method: 'PUT', data, retryCount: 0
  }),
  history: (id, data) => request(`/api/checkins/activity/${id}/verifications`, { data, useCache: false }),

  // 获取签到详情
  getDetail: (id) => request(`/api/checkins/${id}`, {
    method: 'GET',
    useCache: false
  }),

  // 获取我的签到列表
  getMyCheckins: (params = {}) => request('/api/checkins/my', {
    method: 'GET',
    data: params,  // 支持分页参数
    useCache: false
  }),

  // 获取活动签到列表
  getByActivity: (activityId, params = {}) => request(`/api/checkins/activity/${activityId}`, {
    method: 'GET',
    data: params,  // 支持分页参数
    useCache: false // 活动签到名单按权限返回，不跨用户缓存
  }),

  // 只获取当前登录用户本人在指定活动中的状态
  getMyActivityStatus: (activityId) => request(`/api/checkins/my/activity/${activityId}`, {
    method: 'GET',
    useCache: false
  }),

  // 活动发起人/管理员的签到管理概览与分页名单
  getManagementOverview: (activityId, params = {}) => request(`/api/checkins/activity/${activityId}/overview`, {
    method: 'GET',
    data: params,
    useCache: false
  })
};

// 用户API
const userAPI = {
  // 获取当前用户资料（始终读取服务端最新头像与个人信息）
  getProfile: () => request('/api/user/profile', {
    method: 'GET',
    useCache: false // 个人资料含头像等可变信息，避免显示旧数据或跨账号复用缓存
  }),

  // 获取指定用户信息
  getUserInfo: (userId) => request(`/api/user/${userId}`, {
    method: 'GET',
    useCache: true,
    cacheMaxAge: 10 * 60 * 1000
  }),

  // 更新用户信息
  updateProfile: (data) => request('/api/user/profile', {
    method: 'PUT',
    data,
    showLoading: true,
    loadingText: '保存中...'
  }),

  acknowledgeAvatarNotice: async () => {
    const result = await request('/api/user/profile/avatar-notice/acknowledge', {
      method: 'POST',
      useCache: false
    });
    try {
      requestCache.clear(requestCache.generateKey('/api/user/profile', {}));
    } catch (e) {
      // 缓存清理失败不影响服务端已记录的提示状态
    }
    return result;
  },

  // 微信登录
  login: (code) => request('/api/auth/login', {
    method: 'POST',
    data: { code },
    timeout: 15000,
    showLoading: true,
    loadingText: '登录中...',
    retryCount: 1
  })
};

// 统计API
const statisticsAPI = {
  // 获取活动统计
  getActivityStatistics: (activityId) => request(`/api/statistics/activities/${activityId}`, {
    method: 'GET',
    useCache: false // 活动统计可能受私密活动权限影响，不跨账号复用
  }),

  // 获取用户统计
  getUserStatistics: (userId) => request(`/api/statistics/users/${userId}`, {
    method: 'GET',
    useCache: false
  }),

  // 获取我的统计
  getMyStatistics: (period = 'all', options = {}) => {
    // Keep the legacy getMyStatistics(options) form used by the profile page.
    if (period && typeof period === 'object') {
      options = period;
      period = 'all';
    }
    return request('/api/statistics/my', {
      method: 'GET',
      data: { period },
      ...options,
      useCache: false
    });
  }
};

// 评价API
const reviewAPI = {
  // 创建或更新评价（显示loading）
  createOrUpdate: (data) => request('/api/reviews', {
    method: 'POST',
    data,  // { activityId, rating, content }
    showLoading: true,
    loadingText: '提交中...',
    retryCount: 1
  }),

  // 更新评价
  update: (reviewId, data) => request(`/api/reviews/${reviewId}`, {
    method: 'PUT',
    data,  // { rating, content }
    showLoading: true,
    loadingText: '更新中...'
  }),

  // 删除评价
  delete: (reviewId) => request(`/api/reviews/${reviewId}`, {
    method: 'DELETE',
    showLoading: true,
    loadingText: '删除中...'
  }),

  // 获取我的评价
  getMyReview: (activityId) => request('/api/reviews/my', {
    method: 'GET',
    data: { activityId },
    useCache: false  // 评价数据实时性要求高，不缓存
  }),

  // 检查是否已评价
  checkReviewed: (activityId) => request('/api/reviews/check', {
    method: 'GET',
    data: { activityId },
    useCache: false
  }),

  // 获取活动评价列表（管理员）
  getActivityReviews: (activityId, params = {}) => request(`/api/reviews/activity/${activityId}`, {
    method: 'GET',
    data: params,  // 支持 rating, sortBy, page, size 参数
    useCache: false
  }),

  // 获取评价统计
  getStatistics: (activityId) => request(`/api/reviews/activity/${activityId}/statistics`, {
    method: 'GET',
    useCache: true,
    cacheMaxAge: 2 * 60 * 1000  // 缓存2分钟
  }),

  // 管理员删除评价
  deleteByAdmin: (reviewId, deleteReason) => request(`/api/reviews/${reviewId}/admin`, {
    method: 'DELETE',
    data: { deleteReason },
    showLoading: true,
    loadingText: '删除中...'
  })
};

// 收藏API（使用后端数据库）
const favoriteAPI = {
  // 添加收藏
  add: (activityId) => request('/api/favorites', {
    method: 'POST',
    data: { activityId },
    showLoading: false,
    showError: true
  }),

  // 取消收藏
  remove: (activityId) => request(`/api/favorites/${activityId}`, {
    method: 'DELETE',
    showLoading: false,
    showError: true
  }),

  // 获取我的收藏列表（支持分页）
  getMyFavorites: (params = {}) => request('/api/favorites/my', {
    method: 'GET',
    data: params,  // 支持 page, size 参数
    useCache: false,  // 收藏数据实时性要求高，不缓存
    showLoading: false
  }),

  // 检查是否已收藏
  checkFavorited: (activityId) => request('/api/favorites/check', {
    method: 'GET',
    data: { activityId },
    useCache: false,
    showLoading: false
  })
};

// 消息API
const messageAPI = {
  getUnreadCount: () => request('/api/messages/unread-count', {
    method: 'GET', useCache: false, showLoading: false, showError: false, retryCount: 0
  }),

  // 获取我的消息列表（减少重试次数，避免大量错误日志）
  getMyMessages: (params = {}, options = {}) => request('/api/messages/my', {
    method: 'GET',
    data: params,  // 支持 page, size, category 参数
    useCache: false,  // 消息数据实时性要求高，不缓存
    showLoading: false,
    showError: false,
    retryCount: 0,  // 消息接口失败不重试，直接显示空列表或降级
    ...options
  }),

  // 标记消息已读
  markAsRead: (messageId) => request(`/api/messages/${messageId}/read`, {
    method: 'PUT',
    showLoading: false,
    retryCount: 1  // 只重试1次
  }),

  // 标记所有消息已读
  markAllAsRead: () => request('/api/messages/mark-all-read', {
    method: 'PUT',
    showLoading: false,
    retryCount: 1  // 只重试1次
  }),

  // 删除消息
  delete: (messageId) => request(`/api/messages/${messageId}`, {
    method: 'DELETE',
    showLoading: false,
    retryCount: 1  // 只重试1次
  })
};

// 管理员管理API
const administratorAPI = {
  getAccess: (id, administratorId) => request(`/api/activities/${encodeURIComponent(id)}/management-access`, {
    method: 'GET', data: { administratorId }, showLoading: false, showError: false, useCache: false, retryCount: 0
  }),
  saveGrants: (id, target, changes) => requestActivityMutation(
    `/api/activities/${encodeURIComponent(id)}/administrators/${encodeURIComponent(target)}/grants`,
    { method: 'PUT', data: changes, retryCount: 0, showLoading: false }
  ),
  // 获取活动管理员列表
  getAdministrators: (activityId) => request(`/api/activities/${activityId}/administrators`, {
    method: 'GET',
    useCache: false,
    showLoading: false
  }),

  // 添加管理员
  addAdministrator: (activityId, userId) => request(`/api/activities/${activityId}/administrators`, {
    method: 'POST',
    data: { userId },
    showLoading: true,
    loadingText: '添加中...'
  }),

  // 添加管理员（静默：不显示loading，用于批量复制等场景）
  addAdministratorSilent: (activityId, userId) => request(`/api/activities/${activityId}/administrators`, {
    method: 'POST',
    data: { userId },
    showLoading: false
  }),

  // 移除管理员
  removeAdministrator: (activityId, userId) => request(`/api/activities/${activityId}/administrators/${userId}`, {
    method: 'DELETE',
    showLoading: true,
    loadingText: '移除中...'
  }),

  // 获取可添加为管理员的用户列表
  getAvailableUsers: (activityId) => request('/api/users/available-administrators', {
    method: 'GET',
    data: { activityId },
    useCache: false,
    showLoading: false
  })
};

// 白名单管理API
const whitelistAPI = {
  // 获取活动白名单列表
  getWhitelist: (activityId) => request(`/api/activities/${activityId}/whitelist`, {
    method: 'GET',
    useCache: false,
    showLoading: false
  }),

  // 批量添加白名单（支持手机号或用户ID）
  addBatch: (activityId, data) => request(`/api/activities/${activityId}/whitelist`, {
    method: 'POST',
    data,  // { phones: [...] } 或 { userIds: [...] }
    showLoading: true,
    loadingText: '添加中...'
  }),

  // 移除白名单
  remove: (activityId, phone) => request(`/api/activities/${activityId}/whitelist/${encodeURIComponent(phone)}`, {
    method: 'DELETE',
    showLoading: true,
    loadingText: '移除中...'
  }),

  // 获取活动已报名用户列表（用于选择添加）
  getRegisteredUsers: (activityId) => request(`/api/activities/${activityId}/registered-users`, {
    method: 'GET',
    useCache: false,
    showLoading: false
  })
};

// 黑名单管理API
const blacklistAPI = {
  // 获取活动黑名单列表
  getBlacklist: (activityId) => request(`/api/activities/${activityId}/blacklist`, {
    method: 'GET',
    useCache: false,
    showLoading: false
  }),

  // 批量添加黑名单
  addBatch: (activityId, data) => request(`/api/activities/${activityId}/blacklist`, {
    method: 'POST',
    data,  // { phones: [...], reason: '...', expiryDays: 30 }
    showLoading: true,
    loadingText: '添加中...'
  }),

  // 移除黑名单
  remove: (activityId, phone) => request(`/api/activities/${activityId}/blacklist/${encodeURIComponent(phone)}`, {
    method: 'DELETE',
    showLoading: true,
    loadingText: '移除中...'
  }),

  // 切换黑名单启用/禁用状态
  toggleActive: (activityId, phone) => request(`/api/activities/${activityId}/blacklist/${encodeURIComponent(phone)}/toggle`, {
    method: 'PUT',
    showLoading: true,
    loadingText: '处理中...'
  }),

  // 获取活动已报名用户列表（用于选择添加到黑名单）
  getRegisteredUsers: (activityId) => request(`/api/activities/${activityId}/registered-users`, {
    method: 'GET',
    useCache: false,
    showLoading: false
  })
};

// 用户反馈API
const feedbackAPI = {
  // 提交用户反馈
  submit: (data) => request('/api/feedback', {
    method: 'POST',
    data,  // { content: '反馈内容', contactInfo: '联系方式（可选）' }
    showLoading: true,
    loadingText: '提交中...'
  })
};

// 系统管理员API
// 应用配置API（需要登录，前端用于开关控制）
const appConfigAPI = {
  // 获取“创建活动仅管理员可创建”开关
  getCreateActivityConfig: (options = {}) => request('/api/app-config/create-activity', {
    method: 'GET',
    useCache: false,
    showLoading: false,
    showError: false,
    retryCount: 0,
    ...options
  })
};

const adminAPI = {
  // 查询当前用户是否系统管理员
  me: (options = {}) => request('/api/admin/me', {
    method: 'GET',
    useCache: false,
    showLoading: false,
    showError: false,
    retryCount: 0,
    ...options
  }),

  // 系统管理员：查询活动列表（不含草稿/待发布）
  listActivities: (params = {}) => request('/api/admin/activities', {
    method: 'GET',
    data: params, // { page, size, sortBy, sortDirection, type, keyword }
    useCache: false,
    showLoading: false
  }),

  // 系统管理员：下架/恢复上架活动
  updateActivityHidden: (id, hidden) => requestActivityMutation(`/api/admin/activities/${id}/hidden`, {
    method: 'PUT',
    data: { hidden: !!hidden },
    useCache: false,
    showLoading: true,
    loadingText: hidden ? '下架中...' : '恢复中...'
  }),

  // 系统管理员：物理删除活动及关联数据
  physicalDeleteActivity: (id, confirmTitle) => requestActivityMutation(`/api/admin/activities/${id}/physical`, {
    method: 'DELETE',
    data: { confirmTitle },
    useCache: false,
    showLoading: true,
    loadingText: '彻底删除中...'
  }),

  // 系统管理员：更新“创建活动开关”（开启后仅系统管理员可创建活动）
  updateCreateActivityAdminOnly: (adminOnly) => request('/api/admin/system-settings/create-activity-admin-only', {
    method: 'PUT',
    data: { adminOnly: !!adminOnly },
    useCache: false,
    showLoading: true,
    loadingText: '保存中..'
  }),

  // 查询反馈列表（系统管理员）
  listFeedback: (params = {}) => request('/api/admin/feedback', {
    method: 'GET',
    data: params, // { page, size, status, type, keyword }
    useCache: false,
    showLoading: false
  }),

  // 查询反馈详情（系统管理员）
  getFeedbackDetail: (id) => request(`/api/admin/feedback/${id}`, {
    method: 'GET',
    useCache: false,
    showLoading: false
  }),

  // 更新反馈（状态/备注）
  updateFeedback: (id, data) => request(`/api/admin/feedback/${id}`, {
    method: 'PUT',
    data, // { status, note }
    useCache: false,
    showLoading: true,
    loadingText: '保存中...'
  })
};

// 文件上传API
const uploadAPI = {
  /**
   * 上传头像
   * @param {String} filePath - 微信临时文件路径
   * @returns {Promise} - 返回头像访问URL
   */
  uploadAvatar: (filePath) => {
    const app = getApp();
    if (app?.globalData?.useMock) {
      return Promise.resolve({ code: 0, data: { url: filePath }, message: '头像已选择' });
    }
    return new Promise((resolve, reject) => {
      const { API_CONFIG } = require('./config.js');
      const token = wx.getStorageSync('token');


      wx.uploadFile({
        url: `${API_CONFIG.baseUrl}/api/upload/avatar`,
        filePath: filePath,
        name: 'file',
        header: {
          'Authorization': token ? `Bearer ${token}` : ''
        },
        success: (res) => {

          if (res.statusCode === 200) {
            try {
              const result = JSON.parse(res.data);
              if (result.code === 0) {
                // 返回完整的URL
                const avatarUrl = result.data.url;
                resolve({ code: 0, data: { url: avatarUrl } });
              } else {
                console.error('上传失败，错误码', Number(result?.code) || 0);
                reject(new Error(result.message || '上传失败'));
              }
            } catch (e) {
              console.error('解析响应失败');
              reject(new Error('解析响应失败'));
            }
          } else {
            console.error('上传失败，状态码:', res.statusCode);
            reject(new Error(`上传失败 (${res.statusCode})`));
          }
        },
        fail: (err) => {
          console.error('上传请求失败');
          reject(new Error(err.errMsg || '上传失败'));
        }
      });
    });
  },

  /**
   * 上传图片
   * @param {String} filePath - 微信临时文件路径
   * @returns {Promise} - 返回图片访问URL
   */
  uploadImage: (filePath) => {
    return new Promise((resolve, reject) => {
      const { API_CONFIG } = require('./config.js');
      const token = wx.getStorageSync('token');

      wx.uploadFile({
        url: `${API_CONFIG.baseUrl}/api/upload/image`,
        filePath: filePath,
        name: 'file',
        header: {
          'Authorization': token ? `Bearer ${token}` : ''
        },
        success: (res) => {
          if (res.statusCode === 200) {
            try {
              const result = JSON.parse(res.data);
              if (result.code === 0) {
                resolve({ code: 0, data: { url: result.data.url } });
              } else {
                reject(new Error(result.message || '上传失败'));
              }
            } catch (e) {
              reject(new Error('解析响应失败'));
            }
          } else {
            reject(new Error(`上传失败 (${res.statusCode})`));
          }
        },
        fail: (err) => {
          reject(new Error(err.errMsg || '上传失败'));
        }
      });
    });
  }
};

// 活动记录图片：独立于活动封面及头像上传，服务端按活动校验权限和10张上限。
const activityPhotoAPI = {
  list: (activityId) => request(`/api/activities/${activityId}/photos`, {
    method: 'GET', useCache: false, showLoading: false
  }),
  upload: (activityId, filePath, onProgress) => new Promise((resolve, reject) => {
    const { API_CONFIG } = require('./config.js');
    const token = wx.getStorageSync('token');
    const task = wx.uploadFile({
      url: `${API_CONFIG.baseUrl}/api/activities/${activityId}/photos`,
      filePath,
      name: 'file',
      header: { Authorization: token ? `Bearer ${token}` : '' },
      success: (response) => {
        if (response.statusCode !== 200) {
          reject(new Error(`上传失败（${response.statusCode}）`));
          return;
        }
        try {
          const result = JSON.parse(response.data);
          if (result.code === 0) resolve(result);
          else reject(new Error(result.message || '上传失败，请重试'));
        } catch (error) {
          reject(new Error('服务器响应异常，请稍后重试'));
        }
      },
      fail: (error) => reject(new Error(error.errMsg || '网络异常，图片未能上传'))
    });
    if (task && typeof task.onProgressUpdate === 'function' && typeof onProgress === 'function') {
      task.onProgressUpdate((event) => onProgress(Math.max(0, Math.min(100, event.progress || 0))));
    }
  }),
  downloadImage: (imageUrl) => downloadFileWithAuth(imageUrl),
  remove: (activityId, photoId) => request(`/api/activities/${activityId}/photos/${photoId}`, {
    method: 'DELETE', useCache: false, showLoading: false
  })
};

// 活动回顾：仅引用活动记录照片，阅读/点赞/图片接口均由服务端验证登录和分享token。
const activityRecapAPI = {
  getManage: (activityId) => request(`/api/activities/${activityId}/recap/manage`, { method: 'GET', useCache: false, showLoading: false }),
  save: (activityId, data) => request(`/api/activities/${activityId}/recap/manage`, { method: 'PUT', data, useCache: false, showLoading: true, loadingText: '保存中...' }),
  publish: (activityId) => request(`/api/activities/${activityId}/recap/manage/publish`, { method: 'POST', useCache: false, showLoading: true, loadingText: '发布中...' }),
  stop: (activityId) => request(`/api/activities/${activityId}/recap/manage/stop`, { method: 'POST', useCache: false, showLoading: true, loadingText: '停止分享中...' }),
  view: (token) => request(`/api/activity-recaps/${encodeURIComponent(token)}`, { method: 'GET', useCache: false, showLoading: false }),
  setLiked: (token, liked) => request(`/api/activity-recaps/${encodeURIComponent(token)}/like`, { method: 'PUT', data: { liked: !!liked }, useCache: false, showLoading: false, retryCount: 0 }),
  downloadImage: (imageUrl) => downloadFileWithAuth(imageUrl)
};

module.exports = {
  request,
  clearRequestCache,
  activityAPI,
  registrationAPI,
  checkinAPI,
  userAPI,
  statisticsAPI,
  reviewAPI,
  favoriteAPI,
  messageAPI,
  administratorAPI,
  whitelistAPI,
  blacklistAPI,
  feedbackAPI,
  appConfigAPI,
  adminAPI,
  uploadAPI,
  activityPhotoAPI,
  activityRecapAPI
};
