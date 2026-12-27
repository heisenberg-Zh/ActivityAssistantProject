// 旧版无归属的 activity_drafts 只检测是否存在，不展示内容，也不自动认领。
function owner(app) {
  const id = app.globalData.currentUserId;
  const profileId = app.globalData.userInfo?.id;
  if (!app.checkLoginStatus() || !id || (id === 'u1' && !profileId)) return '';
  if (profileId && String(profileId) !== String(id)) return '';
  return String(id);
}
function forAccount(app, storage, expected = owner(app)) {
  const key = 'activity_drafts:v2:' + expected;
  const active = () => !!expected && owner(app) === expected;
  function read() {
    if (!active()) return [];
    const drafts = storage.getStorageSync(key);
    return Array.isArray(drafts) ? drafts.filter(d => d && d.draftId && d.form) : [];
  }
  function save(drafts) {
    if (!active()) throw new Error('登录已变化，请重新进入');
    storage.setStorageSync(key, drafts.slice(0, 10));
  }
  function remove(id) {
    save(read().filter(d => d.draftId !== id));
  }
  return { active, read, save, remove };
}
module.exports = { owner, forAccount };
