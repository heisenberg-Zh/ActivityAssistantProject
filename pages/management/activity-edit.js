const { activityAPI, administratorAPI } = require('../../utils/api.js');
const { validPoint } = require('../../utils/activity-location.js');
const times = ['startTime', 'endTime', 'registerDeadline'];
const labels = ['开始时间', '结束时间', '报名截止'];
const notes = ['desc', 'requirements', 'description'];
const labelsForNotes = ['活动描述', '报名要求', '注意事项'];
function clockRows(activity) {
  return times.map((key, i) => {
    const [date, time] = (activity[key] || '').split('T');
    return { key, label: labels[i], date, time: time?.slice(0, 5) || '' };
  });
}

Page({
  data: { schedule: false, ready: false, saving: false, texts: [], fields: [], clocks: [] },
  async onLoad({ id, type }) {
    this.id = id;
    this.session = wx.getStorageSync('token');
    const schedule = type === 'schedule';
    try {
      const rights = await administratorAPI.getAccess(id);
      if (rights.code !== 0 || !rights.data?.scoped || !rights.data[schedule ? 'schedule' : 'editNotes']) {
        throw new Error('当前没有这项编辑权限');
      }
      const res = await activityAPI.getDetail(id);
      if (res.code !== 0 || !res.data) throw new Error(res.message);
      if (this.session !== wx.getStorageSync('token')) return;
      const a = res.data;
      this.original = a;
      this.setData({ schedule, ready: true, title: a.title, clocks: clockRows(a),
        texts: notes.map((key, i) => ({ key, label: labelsForNotes[i], value: a[key] || '' })),
        latitude:null, longitude:null,
        fields: (a.descriptionFields || []).map(field => ({ ...field })), place: a.place || '', address: a.address || '',
        notify: !!a.notifyUsers, grouped: !!a.hasGroups });
    } catch (err) {
      wx.showModal({ title: '暂时无法编辑', content: err.message || '请返回后重试',
        showCancel: false, success: () => wx.navigateBack() });
    }
  },
  onShow() {
    if (this.session !== wx.getStorageSync('token')) {
      this.setData({ ready: false, fields: [], texts: [] });
      wx.navigateBack();
    }
  },
  input(e) {
    const { field, index, key } = e.currentTarget.dataset;
    const value = e.detail.value;
    if (field === 'place' || field === 'address') this.setData({ [field]: value });
    else this.setData({ [`${field}[${index}].${key}`]: value });
  },
  addField() {
    this.setData({ fields: this.data.fields.concat({ id: 'desc_' + Date.now(), label: '', value: '', isCustom: true }) });
  },
  removeField(e) {
    this.setData({ fields: this.data.fields.filter((_, i) => i !== Number(e.currentTarget.dataset.index)) });
  },
  chooseLocation() {
    wx.chooseLocation({
      success: point => {
        if (this.session !== wx.getStorageSync('token')) return;
        const address = point.address?.trim();
        if (!address || !validPoint(point)) {
          wx.showToast({ title:'请从地图重新选择地点', icon:'none' });
          return;
        }
        this.setData({ place:point.name?.trim() || address, address, selectedAddress:address,
          latitude:point.latitude, longitude:point.longitude });
      },
      fail: err => {
        if (!err.errMsg?.includes('cancel')) wx.showToast({ title: '暂时无法打开地图，请检查定位权限', icon: 'none' });
      }
    });
  },
  changes() {
    const a = this.original, data = this.data, patch = {};
    if (data.schedule) {
      const values = {};
      for (const clock of data.clocks) {
        const { key, date, time } = clock;
        if (!date && !time && key === 'registerDeadline') continue;
        if (!date || !time) throw new Error('请补全' + clock.label);
        values[key] = date + 'T' + time;
        if (values[key] !== a[key]) patch[key] = values[key];
      }
      if (values.endTime <= values.startTime) throw new Error('结束时间须晚于开始时间');
      if (values.registerDeadline && values.registerDeadline >= values.startTime) throw new Error('报名截止须早于开始时间');
      if (!data.place.trim()) throw new Error('请填写活动地点');
      for (const key of ['place', 'address']) {
        if (data[key] !== (a[key] || '')) patch[key] = data[key].trim();
      }
      if (validPoint(data)) {
        if (data.address.trim() !== data.selectedAddress) throw new Error('请从地图选址，同步更新签到位置');
        patch.latitude = data.latitude;
        patch.longitude = data.longitude;
      } else if (patch.address !== undefined && (a.needCheckin || validPoint(a))) {
        throw new Error('请从地图选址，同步更新签到位置');
      }
    } else {
      for (const { key, value } of data.texts) if (value !== (a[key] || '')) patch[key] = value.trim();
      if (JSON.stringify(data.fields) !== JSON.stringify(a.descriptionFields || [])) {
        if (data.fields.some(f => !f.label?.trim() || !f.value?.trim())) throw new Error('请补全说明的标题和内容');
        patch.descriptionFields = data.fields;
      }
    }
    return patch;
  },
  async save() {
    if (this.data.saving || !this.data.ready || this.session !== wx.getStorageSync('token')) return;
    this.setData({ saving: true });
    try {
      const patch = this.changes();
      if (!Object.keys(patch).length) throw new Error('内容未变化');
      const res = await activityAPI.update(this.id, patch);
      if (res.code !== 0) throw new Error(res.message || '保存失败');
      wx.navigateBack({ success: () => wx.showToast({ title: '已保存', icon: 'success' }) });
    } catch (err) {
      wx.showToast({ title: err.message || '请检查后重试', icon: 'none' });
    } finally { this.setData({ saving: false }); }
  }
});
