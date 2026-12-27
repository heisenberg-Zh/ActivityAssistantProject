const { activityAPI } = require('../../utils/api.js');
const { forAccount } = require('../../utils/activity-drafts.js');
const { readPages } = require('../../utils/page-data.js');
const { card } = require('../../utils/activity-card.js');
const app = getApp();

Page({
  data: { sources: [], drafts: [], keyword:'', selectedId:'', loading:true, error:'' },

  onShow() {
    this.loadActivities();
  },

  async loadActivities() {
    const store = this._store = forAccount(app,wx);
    this._items = [];
    this._sources = [];
    this.setData({ selectedId:'', sources:[], total:0, drafts:[], error:'', loading:true, legacy:false });
    if (!store.active()) {
      this.setData({ error:'登录信息已变化，请返回重新登录', loading:false });
      return;
    }
    const active = () => store === this._store && store.active();
    try {
      this._items = store.read().map(({form,draftId,updatedAt}) => ({
        id:draftId, title:form.title, date:form.startDate, draft:true,
        updated: Number.isFinite(Date.parse(updatedAt)) ? new Date(Date.parse(updatedAt)+28800000).toISOString().slice(0,16).replace('T',' ') : ''
      }));
      this.setData({ legacy: !!wx.getStorageSync('activity_drafts')?.length });
      this.filterSources();
      const rows = await readPages(page => activityAPI.getMyActivities(page),active);
      if (!active()) return;
      const sources = rows.map(a => ({ ...card(a), date:a.startTime?.slice(0,10) || '' }));
      sources.sort((a,b) => b.date.localeCompare(a.date));
      this._items = this._items.concat(sources);
    } catch (err) {
      if (active()) this.setData({ error:'来源加载失败，请重试' });
    } finally {
      if (active()) {
        this.setData({ loading:false });
        this.filterSources();
      }
    }
  },

  selectActivity(e) {
    this.setData({ selectedId:e.currentTarget.dataset.id });
  },

  onFilterInput(e) {
    this.setData({ keyword:e.detail.value });
    this.filterSources();
  },

  clearFilter() {
    this.setData({ keyword:'' });
    this.filterSources();
  },

  filterSources() {
    const key = this.data.keyword.trim().toLowerCase().replace(/^#/,'');
    const items = this._items.filter(a => [a.title,a.displayId,a.id,a.date,a.timeRange]
      .some(value => String(value || '').toLowerCase().includes(key)));
    this._sources = items.filter(a => !a.draft);
    this.setData({
      sources:this._sources.slice(0,30), total:this._sources.length,
      drafts:items.filter(a => a.draft),
      selectedId:items.some(a => a.id === this.data.selectedId) ? this.data.selectedId : ''
    });
  },

  onReachBottom() {
    if (this._sources) this.setData({ sources:this._sources.slice(0,this.data.sources.length+30) });
  },

  confirmCopy(e) {
    if (!this._store.active()) return this.loadActivities();
    const id = e.currentTarget.dataset.id || this.data.selectedId;
    if (!id || !this.data.sources.concat(this.data.drafts).some(a => a.id === id)) return;
    const pages = getCurrentPages();
    const previous = pages[pages.length-2];
    if (previous?.loadCopiedActivity) {
      wx.navigateBack({ success: () => previous.loadCopiedActivity(id) });
    }
  }
});
