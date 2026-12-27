// 用同一份模拟本地存储运行登录页、冷启动和唤醒逻辑。全程离线。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function setup() {
  const store = {};
  const calls = [];
  const messages = [];
  const record = (...args) => messages.push(args);
  let app, page;
  const wx = {
    getStorageSync: key => store[key],
    setStorageSync: (key, value) => { store[key] = structuredClone(value); },
    removeStorageSync: key => { delete store[key]; },
    checkSession: opts => { calls.push('check'); opts.success(); }
  };
  const env = {
    wx, getApp: () => app, App: obj => { app = obj; }, Page: obj => { page = obj; },
    console: { log:record, warn:record, error:record }, setTimeout() {},
    require: name => name.endsWith('/privacy-consent.js')
      ? require(path.join(root, 'utils/privacy-consent.js'))
      : { API_CONFIG:{}, WX_CONFIG:{}, clearRequestCache() {}, cleanCorruptedStorage: () => 0,
          getSecureStorage: wx.getStorageSync }
  };
  vm.runInNewContext(read('app.js'), { ...env });
  vm.runInNewContext(read('pages/auth/login.js'), { ...env });
  page.setData = data => Object.assign(page.data, data);
  for (const name of ['getSystemInfo','checkForUpdate','checkScheduledTasks']) app[name] = () => {};
  app.performSilentLogin = async () => { calls.push('login'); };
  const session = () => Object.assign(store, {
    isLoggedIn:true, token:'example', userInfo:{id:'owner'}, currentUserId:'owner',
    currentUser:{id:'owner'}
  });
  return { app, page, wx, store, calls, session, messages };
}

test('当前同意记录与协议正文版本一致，冷启动保留有效登录态', () => {
  const { app, page, store, session, calls } = setup();
  page.togglePrivacyConsent();
  const date = file => read(file).match(/更新日期[：:](\d{4})年(\d+)月(\d+)日/).slice(1)
    .map(v => v.padStart(2, '0')).join('-');
  assert.equal(store.privacyConsent.agreementVersion, date('pages/agreement/index.wxml'));
  assert.equal(store.privacyConsent.policyVersion, date('pages/policy/index.wxml'));
  session();
  app.onLaunch();
  assert.equal(app.checkLoginStatus(), true);
  assert.equal(store.token, 'example');
  assert.deepEqual(calls, ['check']);
  store.privacyConsent = JSON.stringify(store.privacyConsent);
  page.onLoad({});
  assert.equal(page.data.privacyConsent, true);
  assert.equal(app.hasCurrentPrivacyConsent(), true);
});

test('缺失、损坏、旧版及未同意记录不能自动续期，也不自动升级同意版本', () => {
  for (const invalid of [undefined, '{', {policyVersion:'2026-12-13'}, {policyVersion:'2026-12-16'}, {agreementVersion:'old'}, {accepted:false}]) {
    const { app, page, store, session, calls } = setup();
    page.togglePrivacyConsent();
    store.privacyConsent = invalid && typeof invalid === 'object'
      ? { ...store.privacyConsent, ...invalid } : invalid;
    session();
    app.onLaunch();
    app.onShow();
    assert.equal(app.checkLoginStatus(), false);
    assert.equal(store.token, undefined);
    assert.equal(app.hasCurrentPrivacyConsent(), false);
    page.onLoad({});
    assert.equal(page.data.privacyConsent, false);
    assert.deepEqual(calls, []);
  }
});

test('用户取消勾选后不再自动登录，已同意但主动退出也不会自动续期', () => {
  for (const manual of [false, true]) {
    const { app, page, store, calls } = setup();
    page.togglePrivacyConsent();
    if (manual) app.clearUserInfo({manual:true});
    else page.togglePrivacyConsent();
    app.onLaunch();
    app.onShow();
    assert.equal(app.hasCurrentPrivacyConsent(), manual);
    assert.equal(app.checkLoginStatus(), false);
    assert.equal(store.token, undefined);
    assert.deepEqual(calls, []);
  }
});

test('登录与冷启动日志不输出登录凭证、令牌、账号、昵称或头像地址', async () => {
  const { app, page, wx, messages, store } = setup();
  const profile = { id:'user-private', nickname:'name-private', avatar:'avatar-private' };
  wx.login = opts => opts.success({code:'code-private'});
  wx.request = opts => opts.success({statusCode:200, data:{code:0,
    data:{token:'token-private',userInfo:profile}}});
  wx.showLoading = wx.hideLoading = wx.showToast = () => {};
  page.togglePrivacyConsent();
  await page.handleLogin();
  assert.equal(store.token, 'token-private');
  assert.equal(app.globalData.currentUserId, 'user-private');
  app.onLaunch();
  assert.equal(app.checkLoginStatus(), true);
  assert.doesNotMatch(JSON.stringify(messages), /-private/);
});

test('隐私政策包含补录、核实、导出明细，并且两处日期一致', () => {
  const body=read('pages/policy/index.wxml');
  for (const label of ['代为补录','确认账号','申请核实','到场时间','明细不含定位坐标']) {
    assert.ok(body.includes(label));
  }
  const dates = [...body.matchAll(/更新日期[：:](\d+年\d+月\d+日)/g)].map(m=>m[1]);
  assert.equal(dates.length,2);
  assert.equal(dates[0],dates[1]);
});
