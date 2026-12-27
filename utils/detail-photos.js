// 详情页的临时照片只在同一活动、同一登录会话中复用。
const PREVIEW_LIMIT = 6;

function initialPhotoState() {
  return {
    activityPhotos: [], activityPhotoCount: 0, activityPhotoLimit: 10,
    photoPreviewLimit: PREVIEW_LIMIT, photosExpanded: false, managingPhotos: false,
    photoLoading: false, photoLoadFailed: false, photoUploading: false, photoDeleting: false,
    photoUploadSummary: '', photoUploadProgress: 0, failedPhotoCount: 0
  };
}

function photoActions(api, wx, app) {
  const current = (page, scope) => !!scope && page._photos === scope &&
    scope.token === (wx.getStorageSync('token') || '') && scope.user === app.globalData.currentUserId &&
    scope.id === page.data.id && page.data.hasPermission && (page.data.isApproved || page.data.canManagePhotos);
  const canEdit = (page, scope) => current(page, scope) && page.data.canManagePhotos &&
    !page.data.photoLoading && !page.data.photoLoadFailed && !page.data.photoUploading && !page.data.photoDeleting;

  // 按照片 ID 复用请求，删除、换场、换号后丢弃迟到的结果。
  function download(page, photo, retry = false) {
    const scope = page._photos;
    if (!current(page, scope) || photo.displayUrl || (photo.failed && !retry)) return;
    if (scope.pending.has(photo.id)) return scope.pending.get(photo.id);
    const task = Promise.resolve().then(async () => {
      if (!current(page, scope)) return;
      let url = '';
      try {
        url = await api.downloadImage(photo.imageUrl);
      } catch (_) { /* 单张失败不阻塞其余图片 */ }
      scope.pending.delete(photo.id);
      if (!current(page, scope)) return;
      const index = page.data.activityPhotos.findIndex(p => p.id === photo.id && p.imageUrl === photo.imageUrl);
      if (index < 0) return;
      page.setData({ ['activityPhotos[' + index + ']']: { ...photo, displayUrl: url || '', failed: !url } });
    });
    scope.pending.set(photo.id, task);
    return task;
  }

  function loadVisible(page, all = false) {
    const { activityPhotos, managingPhotos, photosExpanded } = page.data;
    const rows = all || managingPhotos || photosExpanded ? activityPhotos : activityPhotos.slice(0, PREVIEW_LIMIT);
    return Promise.all(rows.map(photo => download(page, photo)));
  }

  return {
    resetPhotos() {
      this._photos = null;
      this.setData(initialPhotoState());
    },

    async loadActivityPhotos(activityId = this.data.id) {
      if (!activityId || (!this.data.canManagePhotos && !this.data.isApproved)) return;
      if (!current(this, this._photos)) {
        if (this._photos) this.resetPhotos();
        this._photos = { id: activityId, user: app.globalData.currentUserId, token: wx.getStorageSync('token') || '',
          pending: new Map(), failures: [], revision: 0 };
      }
      const scope = this._photos;
      const revision = ++scope.revision;
      const active = () => current(this, scope) && revision === scope.revision;
      this.setData({ photoLoading: true, photoLoadFailed: false });
      try {
        const result = await api.list(activityId);
        if (!active()) return;
        if (result?.code !== 0 || !Array.isArray(result.data?.photos)) throw new Error('照片暂时无法加载');
        const cache = new Map(this.data.activityPhotos.map(p => [p.id, p]));
        const photos = result.data.photos.map(({ id, imageUrl }) => {
          const old = cache.get(id);
          return { id, imageUrl, displayUrl: old && old.imageUrl === imageUrl ? old.displayUrl : '', failed: false };
        });
        const canManagePhotos = this.data.canManage && result.data.canManage === true;
        const mayView = canManagePhotos || this.data.isApproved;
        if (!mayView) {
          this.resetPhotos();
          this.setData({ canManagePhotos: false });
          return;
        }
        this.setData({
          activityPhotos: photos, activityPhotoCount: photos.length,
          activityPhotoLimit: Number(result.data.limit) || 10,
          canManagePhotos, managingPhotos: !!(canManagePhotos && photos.length && this.data.managingPhotos),
          photoLoading: false, photoLoadFailed: false
        });
        await loadVisible(this);
      } catch (_) {
        if (active()) this.setData({ activityPhotos: [], activityPhotoCount: 0, managingPhotos: false,
          photoLoading: false, photoLoadFailed: true });
      }
    },

    retryLoadActivityPhotos() {
      return this.loadActivityPhotos();
    },

    togglePhotos() {
      this.setData({ photosExpanded: !this.data.photosExpanded });
      if (this.data.photosExpanded) return loadVisible(this);
    },

    togglePhotoManagement() {
      if (!canEdit(this, this._photos)) return;
      this.setData({ managingPhotos: !this.data.managingPhotos });
      if (this.data.managingPhotos) return loadVisible(this);
    },

    activityPhotoFailed(event) {
      const index = this.data.activityPhotos.findIndex(p => p.id === event.currentTarget.dataset.id);
      if (index < 0) return;
      const row = this.data.activityPhotos[index];
      this.setData({ ['activityPhotos[' + index + ']']: { ...row, failed: true, displayUrl: '' } });
    },

    async previewActivityPhoto(event) {
      const scope = this._photos;
      if (!current(this, scope) || scope.previewing) return;
      const id = event.currentTarget.dataset.id;
      const photo = this.data.activityPhotos.find(p => p.id === id);
      if (!photo) return;
      if (photo.failed) {
        this.setData({ ['activityPhotos[' + this.data.activityPhotos.indexOf(photo) + '].failed']: false });
        return download(this, photo, true);
      }
      scope.previewing = true;
      const loading = this.data.activityPhotos.some(p => !p.displayUrl && !p.failed);
      if (loading) wx.showLoading({ title: '加载照片…', mask: true });
      try {
        await loadVisible(this, true);
        if (!current(this, scope)) return;
        const selected = this.data.activityPhotos.find(p => p.id === id);
        if (!selected?.displayUrl) return;
        const urls = this.data.activityPhotos.map(p => p.displayUrl).filter(Boolean);
        wx.previewImage({ current: selected.displayUrl, urls });
      } finally {
        scope.previewing = false;
        if (loading) wx.hideLoading();
      }
    },

    async addActivityPhotos() {
      const scope = this._photos;
      if (!canEdit(this, scope) || scope.picking) return;
      const remaining = Math.max(0, this.data.activityPhotoLimit - this.data.activityPhotoCount);
      if (!remaining) {
        wx.showToast({ title: '照片已达上限', icon: 'none' });
        return;
      }
      wx.showActionSheet({
        itemList: ['拍照', '从相册选择'],
        success: (result) => current(this, scope) && this.chooseActivityPhotos(result.tapIndex === 0 ? 'camera' : 'album', remaining),
        fail: () => {}
      });
    },

    chooseActivityPhotos(sourceType, remaining) {
      const scope = this._photos;
      scope.picking = true;
      wx.chooseMedia({
        complete: () => { scope.picking = false; },
        count: Math.min(remaining, 9),
        mediaType: ['image'],
        sourceType: [sourceType],
        sizeType: ['compressed'],
        success: async (result) => {
          const files = Array.isArray(result.tempFiles) ? result.tempFiles : [];
          if (!files.length || !current(this, scope)) return;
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
      const scope = this._photos;
      if (!canEdit(this, scope) || !files.length) return;
      const room = Math.max(0, this.data.activityPhotoLimit - this.data.activityPhotoCount);
      if (!room) return wx.showToast({ title: '照片已达上限', icon: 'none' });
      const batch = files.slice(0, room);
      const failures = files.slice(room);
      this.setData({ photoUploading: true, photoUploadProgress: 0, photoUploadSummary: '准备上传照片', failedPhotoCount: 0 });
      let succeeded = 0;
      try {
        for (let index = 0; index < batch.length; index++) {
          if (!current(this, scope) || !this.data.canManagePhotos) return;
          const file = batch[index];
          this.setData({ photoUploadProgress: Math.round(index * 100 / batch.length),
            photoUploadSummary: '正在上传第 ' + (index + 1) + '/' + batch.length + ' 张' });
          try {
            const path = await this.compressActivityPhoto(file.tempFilePath);
            if (!current(this, scope) || !this.data.canManagePhotos) return;
            await api.upload(scope.id, path, progress => {
              if (current(this, scope)) this.setData({ photoUploadProgress: Math.round((index * 100 + progress) / batch.length) });
            });
            succeeded++;
          } catch (_) {
            failures.push(file);
          }
        }
        if (!current(this, scope)) return;
        if (succeeded) this.setData({ photosExpanded: true });
        await this.loadActivityPhotos(scope.id);
        if (!current(this, scope)) return;
        scope.failures = failures;
        if (failures.length) {
          this.setData({ failedPhotoCount: failures.length,
            photoUploadSummary: '已保存 ' + succeeded + ' 张，' + failures.length + ' 张未上传' });
        } else {
          this.setData({ photoUploadProgress: 100, photoUploadSummary: '' });
          wx.showToast({ title: '已添加' + succeeded + '张照片', icon: 'success' });
        }
      } finally {
        if (current(this, scope)) this.setData({ photoUploading: false });
      }
    },

    retryFailedActivityPhotos() {
      if (canEdit(this, this._photos)) return this.uploadActivityPhotoBatch(this._photos.failures);
    },

    deleteActivityPhoto(event) {
      const scope = this._photos;
      const id = event.currentTarget.dataset.id;
      if (!canEdit(this, scope) || !this.data.managingPhotos || !this.data.activityPhotos.some(p => p.id === id)) return;
      wx.showModal({
        title: '删除这张照片？',
        content: '所有成员将无法再查看这张照片。如活动回顾引用了它，回顾中也会移除。若它是已发布回顾的最后一张照片，回顾将停止发布，原链接失效。',
        cancelText: '保留', confirmText: '确认删除', confirmColor: '#b1312e',
        success: async result => {
          if (!result.confirm || !canEdit(this, scope) || !this.data.managingPhotos) return;
          this.setData({ photoDeleting: true });
          try {
            const response = await api.remove(scope.id, id);
            if (!current(this, scope)) return;
            if (response?.code !== 0) throw new Error(response?.message || '删除失败');
            const photos = this.data.activityPhotos.filter(item => item.id !== id);
            this.setData({ activityPhotos: photos, activityPhotoCount: photos.length,
              managingPhotos: photos.length > 0 });
            wx.showToast({ title: '已删除', icon: 'success' });
          } catch (error) {
            if (current(this, scope)) wx.showToast({ title: error.message || '删除失败，请重试', icon: 'none' });
          } finally {
            if (current(this, scope)) this.setData({ photoDeleting: false });
          }
        }
      });
    }
  };
}

module.exports = { initialPhotoState, photoActions };
