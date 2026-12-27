// Run from the repository root with node --test backend/src/test/js/activity-registration.test.cjs
// Exercise the mini program against synthetic activity/registration responses without a network.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../../..');
const { transformResponse, transformRequest } = require(path.join(root, 'utils/data-adapter.js'));
const notes = [
  { id: 'desc_2', label: '集合点', value: '东门', isCustom: true },
  { id: 'desc_8', label: '装备', value: '水杯', isCustom: true }
];
const activity = {
  id: 'weekly', organizerId: 'owner', organizerName: '发起人', organizerPhone: '13800000000',
  title: '周末活动', status: 'published', type: '户外', place: '公园', address:'东门', latitude:31.2, longitude:121.5, isPublic: true,
  total: 10, joined: 0, startTime: '2035-01-02T12:00:00', endTime: '2035-01-02T14:00:00',
  registerDeadline: '2035-01-02T11:00:00', needReview: true, myRegistration: null,
  descriptionFields: JSON.stringify(notes), customFields: '[{"id":"name","label":"昵称","required":true}]'
};
const ok = data => ({ code: 0, data });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(event = activity, submit = () => ok({ status: 'pending' })) {
  let user = 'owner';
  const calls = [];
  const errors = [];
  const messages = [];
  const store = {};
  const app = { globalData: { currentUserId: user }, checkLoginStatus: () => !!user };
  const wx = new Proxy({
    getStorageSync: key => key === 'token' ? user : store[key],
    setStorageSync: (key, value) => { store[key] = structuredClone(value); },
    removeStorageSync: key => { delete store[key]; }
  }, { get: (obj, key) => obj[key] || (v => calls.push([key, v])) });
  const detail = () => transformResponse(structuredClone(event), '/api/activities/weekly');
  const publish = data => {
    calls.push(['publish', transformRequest(data, '/api/activities', 'POST')]);
    return ok({ id: event.id });
  };
  const api = {
    activityAPI: {
      getList: async () => ok([detail()]), getRelatedPrivateActivities: async () => ok([]),
      getDetail: async (_, params) => { calls.push(['detail', params]); return ok(detail()); },
      create: async data => publish(data), update: async (_, data) => publish(data)
    },
    registrationAPI: {
      getMyRegistrations: async () => ok({ content: [] }),
      getByActivity: async () => ok([]), getLatestBySeries: async () => ok(null),
      getParticipants: async (id, params) => {
        calls.push(['participants', id, params]);
        return ok([{ id: 'r1', groupId: 1, name: '成员' }]);
      },
      getDetail: async () => ok({ ...event.myRegistration, name: '小鹿' }),
      create: async data => {
        calls.push(['submit', transformRequest(data, '/api/registrations', 'POST')]);
        return submit();
      }
    },
    userAPI: { getProfile: async () => ok({ nickname: '小鹿' }), getUserInfo: async () => ok({}) },
    favoriteAPI: { checkFavorited: async () => ok({ favorited: false }) }
  };
  const modules = {
    'api.js': api, 'security.js': {}, 'config.js': {}, 'scheduler.js': {}, 'notification.js': {},
    'location.js': {}, 'validator.js': {}, 'create-activity-access.js': {},
    'activity-read.js': { markActivityRead() {}, getReadMap: () => ({}), isActivityRead: () => true },
    'user-helper.js': { getCurrentUserId: () => user },
    'submit-guard.js': { submitGuard: { lock: () => true, unlock() {}, wrapAsync: (_, action) => action() } }
  };
  function load(route, previous) {
    let page;
    const filename = path.resolve(root, route + '.js');
    const context = {
      Page: instance => { page = instance; }, wx, getApp: () => app, setTimeout: fn => fn(),
      getCurrentPages: () => [typeof previous === 'string' ? { route: previous } : previous, { route }],
      console: { log(...args) { messages.push(args); }, warn(...args) { messages.push(args); },
        error(...args) { messages.push(args); errors.push(args.join(' ')); } },
      require: key => modules[path.basename(key)] || require(path.resolve(path.dirname(filename), key))
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    page.setData = (values, cb) => {
      for (const [key, value] of Object.entries(values)) {
        const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
        const last = parts.pop();
        parts.reduce((obj, part) => obj[part], page.data)[last] = value;
      }
      cb?.();
    };
    if (route === 'pages/auth/login') page.finish = () => vm.runInNewContext('navigateAfterLogin()', context);
    return page;
  }
  return { calls, errors, messages, load, store, api, modules, wx, login(id) { user = id; app.globalData.currentUserId = id; } };
}

test('活动级说明经过编辑、草稿、发布和复制后保持顺序，可明确清空', async () => {
  const f = fixture();
  const edit = f.load('pkg-biz/create/index');
  edit.setData({ activityId: 'weekly', mode: 'edit' });
  await edit.loadActivityForEdit('weekly');
  assert.deepEqual(f.errors, []);
  assert.equal(edit.data.nextDescFieldId, 9);
  edit.saveDraft();
  const draft = f.load('pkg-biz/create/index');
  draft.loadDraft(f.store['activity_drafts:v2:owner'][0].draftId);
  assert.equal(draft.data.nextDescFieldId, 9);
  draft.setData({ canPublish: true });
  await draft.publish();
  const sent = f.calls.find(([k]) => k === 'publish')[1];
  assert.deepEqual(JSON.parse(sent.descriptionFields), notes);
  const copy = f.load('pkg-biz/create/index');
  await copy.loadActivityForCopy('weekly');
  const payload = copy._pendingCopyPayload || copy.data;
  assert.equal(payload.descriptionFields[1].value, '水杯');
  assert.equal(payload.nextDescFieldId, 9);
  edit.setData({ descriptionFields: [], canPublish: true });
  await edit.publish();
  assert.equal(f.calls.filter(([k]) => k === 'publish').at(-1)[1].descriptionFields, '[]');
  assert.equal(transformRequest({ title: '编辑' }, '/api/activities/weekly', 'PUT').descriptionFields, undefined);
  assert.deepEqual(f.errors, []);
});

test('复制分组保留说明和稳定 ID，人数清零，首组字段独立复制', async () => {
  const group = { id: 'old-id', name: '轻松组', joined: 4, total: 6, descriptionFields: notes };
  const f = fixture({ ...activity, groups: JSON.stringify([group, { ...group, id: 'b' }]) });
  const page = f.load('pkg-biz/create/index');
  await page.loadActivityForCopy('weekly');
  const payload = page._pendingCopyPayload || page.data;
  assert.equal(payload.groups[0].joined, 0);
  page.setData({ ...payload, currentGroupIndex: 1, canPublish: true });
  page.copyFirstGroup();
  page.data.groups[1].descriptionFields[0].value = '西门';
  assert.equal(page.data.groups[0].descriptionFields[0].value, '东门');
  await page.publish();
  const sent = f.calls.find(([k]) => k === 'publish')[1];
  assert.equal(JSON.parse(sent.groups)[0].id, 'old-id');
  assert.equal(JSON.parse(sent.groups)[1].descriptionFields[0].value, '西门');
  assert.deepEqual(f.errors, []);
});

test('不在报名首屏的待审记录仍可在首页、列表、详情和本人表单识别', async () => {
  const mine = { id: 'r999', activityId: 'weekly', status: 'pending' };
  const f = fixture({ ...activity, myRegistration: mine });
  f.login('member');
  const home = f.load('pages/home/index');
  await home.loadActivities();
  assert.equal(home.data.list[0].buttonText, '待审核');
  const list = f.load('pages/activities/list');
  await list.loadUserActivities();
  assert.equal(list.data.list[0].registrationStatusText, '待审核');
  assert.equal(list.data.list[0].buttonAction, 'viewRegistration');
  const detail = f.load('pages/activities/detail');
  await detail.loadActivityDetail('weekly');
  assert.equal(detail.data.currentUserRegistration.id, 'r999');
  assert.equal(detail.data.canViewContact, false);
  const signup = f.load('pkg-biz/registration/index');
  await signup.onLoad({ id: 'weekly' });
  assert.equal(signup.data.registrationStatus, 'pending');
  assert.equal(signup.data.formData.name, '小鹿');
  assert.deepEqual(f.errors, []);
});

test('登录后返回原活动，私密报名只提交一次并带邀请，账号切换清空表单', async () => {
  const f = fixture({ ...activity, isPublic: false });
  f.login('');
  const page = f.load('pkg-biz/registration/index');
  page.onLoad({ id: 'weekly', from: 'share', shareToken: 'invite' });
  f.calls.find(([k]) => k === 'showModal')[1].success({ confirm: true });
  f.login('member');
  f.load('pages/auth/login', 'pkg-biz/registration/index').finish();
  assert.equal(f.calls.at(-1)[0], 'navigateBack');
  await page.onShow();
  await tick();
  assert.equal(f.calls.find(([k]) => k === 'detail')[1].shareToken, 'invite');
  page.setData({ agree: true, formData: { name: '小鹿' } });
  await page.submit();
  await tick();
  await page.submit();
  const sent = f.calls.filter(([k]) => k === 'submit');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].shareToken, 'invite');
  f.login('other');
  page.onShow();
  assert.equal(page.data.shareToken, '');
  assert.equal(page.data.formData.name, undefined);
  assert.deepEqual(f.errors, []);
});

test('旧服务按需翻页查找本人记录，新服务明确返回空摘要时不请求名单', async () => {
  const { legacyRegistrations } = require(path.join(root, 'utils/registration-state.js'));
  const pages = [];
  const api = {
    async getMyRegistrations({ page }) {
      pages.push(page);
      return ok({ content: [{ activityId: page ? 'weekly' : 'another', status: 'pending' }], totalPages: 3 });
    }
  };
  assert.equal((await legacyRegistrations(api, [activity])).size, 0);
  assert.deepEqual(pages, []);
  const found = await legacyRegistrations(api, [{ id: 'weekly' }, { id: 'empty', myRegistration: null }]);
  assert.equal(found.get('weekly').status, 'pending');
  assert.deepEqual(pages, [0, 1]);
});

test('私密活动在提交时失效会清空邀请、说明及表单，慢请求期间连续点击只提交一次', async () => {
  let respond;
  const f = fixture({ ...activity, isPublic: false }, () => new Promise(resolve => { respond = resolve; }));
  f.login('member');
  const page = f.load('pkg-biz/registration/index');
  await page.onLoad({ id: 'weekly', shareToken: 'invite' });
  page.setData({ agree: true, formData: { name: '小鹿' } });
  const pending = page.submit();
  await page.submit();
  respond({ code: 403, message: '活动入口已失效，请重新打开邀请后报名' });
  await pending;
  assert.equal(page.data.shareToken, '');
  assert.equal(page.data.formData.name, undefined);
  assert.equal(page.data.detail.title, undefined);
  assert.equal(page.data.notes.requirements, undefined);
  assert.equal(f.calls.find(([k]) => k === 'showModal')[1].title, '链接不可用');
  await page.submit();
  assert.equal(f.calls.filter(([k]) => k === 'submit').length, 1);
  assert.deepEqual(f.errors, []);
});

test('详情顶部只预览整场已通过成员，切换分组不改变预览或成员入口', async () => {
  const groups = [{id:1,name:'初级组',joined:8,total:12},{id:'b',name:'进阶组',joined:10,total:12}];
  const f = fixture({...activity, total:24,joined:18, groups:JSON.stringify(groups)});
  let requested;
  f.api.registrationAPI.getByActivity = async (_,params) => {
    requested=params;
    const rows=Array.from({length:18},(_,i)=>({
      id:'r'+i, userId:'u'+i, status:'approved', name:'成员'+i, groupId:i<8?1:'b', mobile:'hidden'
    }));
    rows.unshift({id:'pending',status:'pending',name:'待审'});
    return ok({content:rows});
  };
  const page=f.load('pages/activities/detail');
  page.setData({id:activity.id});
  await page.loadActivityDetail(activity.id);
  assert.deepEqual(f.errors,[]);
  assert.equal(requested.status,'approved');
  assert.equal(requested.size,8);
  assert.equal(page.data.members.length,8);
  assert.equal(page.data.members[0].id,'r0');
  assert.equal(page.data.members[7].id,'r7');
  assert.equal(page.data.members[0].mobile,undefined);
  const before=page.data.members;
  page.switchGroup({currentTarget:{dataset:{index:1}}});
  assert.equal(page.data.currentGroupId,'b');
  assert.equal(page.data.members,before);
  assert.equal(page.data.detail.joined,18);
  page.viewAllMembers();
  const url=f.calls.find(([key])=>key==='navigateTo')[1].url;
  assert.match(url,/participants\/index\?activityId=weekly/);
  assert.doesNotMatch(url,/groupId|groupName|shareToken/);
  page.goRegistrationManagement();
  assert.match(f.calls.filter(([key])=>key==='navigateTo').at(-1)[1].url,/groupId=b/);
});

test('分组头像按整份成员名单生成，首次定位本人分组，跳转只带当前组并保留整场预览', async () => {
  const groups = [{id:1,name:'初级组',joined:8,total:8}, {id:'b',name:'进阶 A&B',joined:13,total:16},
    {id:'c',name:'体验组',joined:0,total:6}];
  const f = fixture({ ...activity, isPublic:false, joined:21, total:30, groups:JSON.stringify(groups),
    myRegistration:{ id:'mine', activityId:'weekly', userId:'owner', groupId:'b', status:'approved' } });
  const page = f.load('pages/activities/detail');
  page.setData({ id:activity.id, shareToken:'private-invite', fromShare:true });
  const first = Array.from({length:8}, (_,i) => ({id:'a'+i,groupId:1,name:'甲'+i,status:'approved'}));
  const second = Array.from({length:13}, (_,i) => ({id:'b'+i,groupId:'b',name:'乙'+i,
    avatar:'https://example.com/'+i+'.png',visibleFields:[{value:'private'}],mobile:'hidden'}));
  f.api.registrationAPI.getByActivity = async () => ok(first);
  let requests = 0;
  f.api.registrationAPI.getParticipants = async (id, params, options) => {
    requests++;
    f.calls.push(['groupPreview',id,params.shareToken,options.silent]);
    return ok(first.concat([{id:'p',groupId:'b',status:'pending'}],second));
  };
  await page.loadActivityDetail(activity.id);
  await tick();
  assert.deepEqual(f.calls.find(([k]) => k === 'groupPreview'), ['groupPreview','weekly','private-invite',true]);
  assert.equal(page.data.currentGroupId,'b');
  assert.equal(page.data.members[0].id,'a0');
  assert.equal(page.data.groupMembers[0].id,'b0');
  assert.equal(page.data.groupMembers.length,8);
  assert.equal(page.data.groupFaceLimit,8);
  assert.equal(page.data.groupMembers[0].initial,'乙');
  assert.deepEqual(Object.keys(page.data.groupMembers[0]).sort(),['avatar','bgColor','id','initial']);
  page.viewGroupMembers();
  const url = f.calls.find(([k]) => k === 'navigateTo')[1].url;
  assert.match(url,/participants\/index\?activityId=weekly/);
  assert.ok(url.includes('&groupId=b&groupName='+encodeURIComponent(groups[1].name)));
  assert.doesNotMatch(url,/shareToken|private-invite/);
  const switchTo = index => page.switchGroup({ currentTarget:{dataset:{index}} });
  switchTo(2);
  assert.equal(page.data.groupMembers.length,0);
  page.viewGroupMembers();
  assert.equal(f.calls.filter(([k]) => k === 'navigateTo').length,1);
  switchTo(0);
  assert.equal(page.data.groupMembers[0].id,'a0');
  assert.equal(requests,1);
  assert.equal(page.data.members.length,8);
  await page.loadActivityDetail(activity.id);
  assert.equal(page.data.currentGroupId,'1');
  assert.equal(requests,2);
});

test('分组名单异步返回时尊重最新选择，独立适配窄屏，旧头像错误不会影响新组', async () => {
  const groups = [{id:1,name:'甲组',joined:1,total:10},{id:2,name:'乙组',joined:10,total:12}];
  const f = fixture({ ...activity, joined:11,total:22,groups:JSON.stringify(groups) });
  let release;
  f.api.registrationAPI.getParticipants = () => new Promise(resolve => { release=resolve; });
  f.api.registrationAPI.getByActivity = async () => ok([{id:'first',name:'甲',status:'approved'}]);
  let width = 125;
  f.wx.createSelectorQuery = () => ({
    select(){return this;}, boundingClientRect(){return this;}, exec(cb){cb([{width},{width:24}]);}
  });
  const page = f.load('pages/activities/detail');
  page.setData({id:activity.id});
  await page.loadActivityDetail(activity.id);
  assert.equal(page.data.hasLoadedOnce,true);
  assert.equal(page.data.groupMembers.length,0);
  const switchTo = index => page.switchGroup({currentTarget:{dataset:{index}}});
  switchTo(1);
  release(ok([{id:'first',groupId:1,name:'甲',avatar:'https://example.com/a.png'}].concat(
    Array.from({length:10},(_,i)=>({id:'x'+i,groupId:'2',name:'乙',avatar:'https://example.com/b.png'})))));
  await tick();
  assert.equal(page.data.groupMembers[0].id,'x0');
  assert.equal(page.data.groupFaceLimit,6);
  assert.equal(page.data.faceLimit,1);
  width=200;
  page.onResize();
  assert.equal(page.data.groupFaceLimit,8);
  const broken = {currentTarget:{dataset:{index:0,id:'x0',groupId:'2'}}};
  switchTo(0);
  page.onMemberAvatarError(broken);
  assert.ok(page.data.groupMembers[0].avatar);
  switchTo(1);
  page.onMemberAvatarError(broken);
  assert.equal(page.data.groupMembers[0].avatar,'');
  assert.equal(page.data.groupMembers[0].initial,'乙');
  switchTo(0);
  switchTo(1);
  assert.equal(page.data.groupMembers[0].avatar,'');
});

test('无分组、单组及全空不请求额外名单，预览失败仍保留非空分组入口',async()=>{
  const a={id:1,name:'初级组',joined:1,total:4}, b={id:2,name:'进阶组',joined:0,total:4};
  for(const groups of [[],[a],[{...a,joined:0},b],[a,b]]){
    const f=fixture({...activity,joined:groups[0]?.joined||0,groups:JSON.stringify(groups)});
    let requests=0;
    f.api.registrationAPI.getParticipants=async()=>{requests++;throw Error('超时');};
    const page=f.load('pages/activities/detail');
    page.setData({id:activity.id});
    await page.loadActivityDetail(activity.id);
    await tick();
    const visible = groups.length===2 && !!groups[0].joined;
    assert.equal(requests,visible?1:0);
    assert.equal(page.data.groupMembers.length,0);
    assert.equal(page.data.hasLoadedOnce,true);
    page.viewGroupMembers();
    assert.equal(f.calls.some(([k])=>k==='navigateTo'),visible);
    assert.equal(f.calls.some(([k])=>k==='showModal'),false);
  }
});

test('旧分组请求在刷新、切换账号或退出详情后不可覆盖当前预览',async()=>{
  const groups = [{id:1,name:'甲组',joined:1,total:5},{id:2,name:'乙组',joined:0,total:5}];
  for(const state of ['refresh','login','unload']){
    const f=fixture({...activity,joined:1,groups:JSON.stringify(groups)});
    let release;
    f.api.registrationAPI.getParticipants=()=>new Promise(resolve=>{release=resolve;});
    const page=f.load('pages/activities/detail');
    await page.loadActivityDetail(activity.id);
    if(state==='login') f.login('other');
    if(state==='unload') page.onUnload();
    if(state==='refresh'){
      f.api.registrationAPI.getParticipants=async()=>ok([{id:'new',groupId:1,name:'新'}]);
      await page.loadActivityDetail(activity.id);
    }
    release(ok([{id:'old',groupId:1,name:'旧'}]));
    await tick();
    assert.equal(page.data.groupMembers[0]?.id,state==='refresh'?'new':undefined);
  }
});

test('头像预览失败时保留详情和有报名时的入口，空场不可跳转', async () => {
  for(const joined of [0,11]){
    const f=fixture({...activity,joined,total:24});
    f.api.registrationAPI.getByActivity=async()=>{ throw Error('暂不可用') };
    const page=f.load('pages/activities/detail');
    page.setData({id:activity.id});
    await page.loadActivityDetail(activity.id);
    assert.equal(page.data.hasLoadedOnce,true);
    assert.equal(page.data.members.length,0);
    page.viewAllMembers();
    assert.equal(f.calls.some(([key])=>key==='navigateTo'),joined>0);
  }
});

test('成员页按实际名单统计分组，保留空组、可见字段和来自报名页的选组', async () => {
  const previous={route:'pkg-biz/registration/index',data:{id:'weekly',detail:{
    hasGroups:true,groups:[{id:1,name:'初级组'},{id:'b',name:'进阶组'},{id:'c',name:'体验组'}]
  }}};
  const f=fixture();
  let calls=0;
  f.api.registrationAPI.getParticipants=async()=>{
    calls++;
    return ok([{id:'a',groupId:1,name:'小鹿',mobile:'hidden',visibleFields:[{id:'level',label:'级别',value:'初级'}]},
      {id:'b',groupId:'b',name:'小李',avatar:'https://example.com/b.png'}]);
  };
  const page=f.load('pages/participants/index',previous);
  await page.onLoad({activityId:'weekly',groupId:'1'});
  assert.equal(page.data.members.length,1);
  assert.equal(page.data.members[0].mobile,undefined);
  assert.equal(page.data.members[0].visibleFields[0].value,'初级');
  assert.equal(page.data.groupName,'初级组');
  assert.deepEqual(Array.from(page.data.filters,o=>o.count),[2,1,1,0]);
  const select=id=>page.selectGroup({currentTarget:{dataset:{id}}});
  select('b');
  assert.equal(page.data.members[0].name,'小李');
  assert.match(page.onShareAppMessage().path,/groupId=b/);
  page.onMemberAvatarError({currentTarget:{dataset:{index:0,id:'b'}}});
  select('c');
  assert.equal(page.data.members.length,0);
  select('');
  assert.equal(page.data.members.length,2);
  assert.equal(page.data.members[1].avatar,'');
  assert.doesNotMatch(page.onShareAppMessage().path,/groupId/);
  assert.equal(calls,1);
  f.login('other');
  page.onShow();
  assert.equal(page.data.filters.length,0);
  assert.equal(page._allMembers.length,0);
});

test('从链接直接打开时补全分组名称，未分组活动不显示筛选',async()=>{
  for (const grouped of [true,false]){
    const f=fixture(grouped ? {...activity,groups:JSON.stringify([{id:1,name:'初级组'}])} : activity);
    const page=f.load('pages/participants/index');
    await page.onLoad({activityId:'weekly'});
    assert.equal(page.data.groupId,'');
    assert.equal(page.data.filters.length,grouped?2:0);
    assert.equal(page.data.members.length,1);
    if(grouped) assert.equal(page.data.filters[1].name,'初级组');
  }
});

test('头像预览上限为八人，按实测宽度缩减后可恢复',async()=>{
  const f=fixture({...activity,joined:12,total:24});
  const rows=Array.from({length:12},(_,i)=>({id:'m'+i,name:'小鹿'+i,status:'approved'}));
  f.api.registrationAPI.getByActivity=async()=>ok(rows);
  let width=174;
  f.wx.createSelectorQuery=()=>({
    select(){return this},boundingClientRect(){return this},
    exec(cb){cb([{width},{width:24}])}
  });
  const page=f.load('pages/activities/detail');
  await page.loadActivityDetail(activity.id);
  assert.equal(page.data.faceLimit,8);
  width=125;
  page.onResize();
  assert.equal(page.data.faceLimit,6);
  width=200;
  page.onResize();
  assert.equal(page.data.faceLimit,8);
  assert.equal(page.data.members.length,8);
});

test('收藏复用活动时间、状态与满员规则，适配缺字段、跨年和失效活动', async () => {
  const f = fixture();
  const page = f.load('pages/favorites/index');
  const base = { activityStatus: 'published', activityTitle: '周末活动', activityType: '运动',
    startTime: '2098-12-31T19:00', endTime: '2099-01-01T00:30', joined: 2, total: 10 };
  const rows = [
    { isPublic: false, registerDeadline: '2020-12-30T18:00', place: '  球场  ' },
    { isPublic: true, startTime: '2000-01-01T09:00', endTime: '2000-01-01T11:00' },
    { joined: 10 }, { activityStatus: 'cancelled' },
    { startTime: null, endTime: null }, { activityStatus: 'deleted' }
  ].map((overrides, index) => ({ ...base, ...overrides, id: index + 1, activityId: 'a' + index }));
  f.api.favoriteAPI.getMyFavorites = async ({page}) =>
    ok({ content: page ? rows.slice(3) : rows.slice(0,3), last: page === 1 });
  await page.onShow();
  const [closed, past, full, cancelled, incomplete, deleted] = page.data.favoriteActivities;
  assert.equal(closed.isPrivate, true);
  assert.equal(closed.place, '球场');
  assert.match(closed.timeRange, /^2098年12月31日 周. · 19:00–2099年1月1日 00:30$/);
  assert.equal(closed.status, '即将开始');
  assert.equal(past.status, '已结束');
  assert.equal(past.isPrivate, false);
  assert.equal(full.status, '已满员');
  assert.equal(cancelled.status, '已取消');
  assert.equal(incomplete.timeRange, '时间待定');
  assert.equal(deleted.unavailable, true);
  assert.equal(deleted.timeRange, undefined);
  page.goDetail({ currentTarget: { dataset: { id: deleted.id } } });
  page.goDetail({ currentTarget: { dataset: { id: closed.id } } });
  assert.deepEqual(f.calls.filter(([k]) => k === 'navigateTo').map(([,o]) => o.url),
    ['/pages/activities/detail?id=a0']);
});

test('收藏二次确认支持保留、失败重试、失效收藏移除，避免重复请求', async () => {
  const f = fixture();
  const page = f.load('pages/favorites/index');
  const event = { currentTarget: { dataset: { id: 'a1' } } };
  const ids = [];
  f.api.favoriteAPI.getMyFavorites = async () => ok([{ id: 10, activityId: 'a1', activityStatus: 'deleted' }]);
  f.api.favoriteAPI.remove = async id => {
    ids.push(id);
    return ids.length === 1 ? { code: 1, message: '稍后重试' } : ok(true);
  };
  await page.onShow();
  async function respond(confirm) {
    page.removeFavorite(event);
    const modal = f.calls.filter(([k]) => k === 'showModal').at(-1)[1];
    assert.match(modal.content, /失效收藏/);
    const pending = modal.success({ confirm });
    modal.complete();
    if (confirm) page.removeFavorite(event);
    await pending;
  }
  await respond(false);
  assert.equal(ids.length, 0);
  await respond(true);
  assert.equal(page.data.favoriteActivities.length, 1);
  assert.equal(page.data.removingId, '');
  await respond(true);
  assert.equal(page.data.favoriteActivities.length, 0);
  assert.deepEqual(ids, ['a1', 'a1']);
  assert.equal(f.calls.filter(([k]) => k === 'showModal').length, 3);
});

test('收藏页加载失败可重试，旧账号的列表和取消收藏结果不能回填', async () => {
  const f = fixture();
  const page = f.load('pages/favorites/index');
  const item = { activityId: 'a1', activityTitle: '新账号收藏' };
  let release, removed;
  f.api.favoriteAPI.getMyFavorites = () => new Promise(resolve => { release = resolve; });
  const old = page.onShow();
  assert.equal(page.data.loading, true);
  f.login('second');
  f.api.favoriteAPI.getMyFavorites = async () => { throw Error('timeout'); };
  await page.onShow();
  assert.equal(page.data.loadError, true);
  assert.equal(page.data.loading, false);
  f.api.favoriteAPI.getMyFavorites = async () => ok([item]);
  await page.checkAndLoadData();
  assert.equal(page.data.loadError, false);
  release(ok([{ activityId: 'old' }]));
  await old;
  assert.equal(page.data.favoriteActivities[0].id, 'a1');
  f.api.favoriteAPI.remove = () => new Promise(resolve => { removed = resolve; });
  page.removeFavorite({ currentTarget: { dataset: { id: 'a1' } } });
  const pending = f.calls.find(([k]) => k === 'showModal')[1].success({ confirm: true });
  f.login('third');
  await page.onShow();
  removed(ok(true));
  await pending;
  assert.equal(page.data.favoriteActivities.length, 1);
  assert.equal(page.data.removingId, '');
  f.login('');
  await page.onShow();
  assert.equal(page.data.favoriteActivities.length, 0);
  assert.equal(page.data.isLoggedIn, false);
});

test('成员接口异常允许重试，换号后返回的旧名单不回填',async()=>{
  const f=fixture();
  const page=f.load('pages/participants/index',{route:'pages/activities/detail',data:{id:'weekly',detail:activity}});
  f.api.registrationAPI.getParticipants=async()=>{throw Error('retry')};
  await page.onLoad({activityId:'weekly'});
  assert.equal(page.data.loadError,true);
  let release;
  f.api.registrationAPI.getParticipants=()=>new Promise(resolve=>{release=resolve});
  const pending=page.loadMembers();
  f.login('next');
  page.onShow();
  release(ok([{id:'old',name:'原账号姓名'}]));
  await pending;
  assert.equal(page.data.members.length,0);
  assert.equal(page._allMembers.length,0);
  assert.equal(page.data.filters.length,0);
});

test('成员页只使用本场的邀请，转发不携带邀请，换账号清除成员', async () => {
  for (const route of ['pages/activities/detail', 'pkg-biz/registration/index']) {
    const f = fixture();
    const previous = { route, data: { id: 'weekly', detail: { isPublic: false }, shareToken: 'invite' } };
    const page = f.load('pages/participants/index', previous);
    await page.onLoad({ activityId: 'weekly', groupId: '1' });
    assert.equal(f.calls.find(([k]) => k === 'participants')[2].shareToken, 'invite');
    assert.equal(page.data.members.length, 1);
    assert.doesNotMatch(page.onShareAppMessage().path, /invite|shareToken/);
    f.login('other');
    page.onShow();
    assert.equal(page.data.members.length, 0);
    const otherPage = f.load('pages/participants/index', previous);
    await otherPage.onLoad({ activityId: 'another' });
    assert.equal(f.calls.filter(([k]) => k === 'participants').at(-1)[2].shareToken, undefined);
    assert.deepEqual(f.errors, []);
  }
});

test('回顾管理先核对权限，活动未结束不会请求完整相册或保存草稿', async () => {
  const f = fixture();
  let listed = 0;
  f.api.activityRecapAPI = { getManage: async () => ({ code: 403, message: '活动未结束' }) };
  f.api.activityPhotoAPI = { list: async () => { listed++; return ok({ photos: [] }); } };
  const page = f.load('pkg-biz/activity-recap/manage/index');
  await page.onLoad({ activityId: 'weekly' });
  assert.equal(listed, 0);
  assert.equal(page.data.loadedOnce, false);
  assert.equal(await page.saveDraft(), false);
  assert.ok(f.calls.some(([key]) => key === 'navigateBack'));
});

test('登录返回回顾管理后可编辑，切换账号清空旧内容及链接', async () => {
  const f = fixture();
  f.api.activityRecapAPI = { getManage: async () => ok({ canManage: true, status: 'PUBLISHED',
    title: '已发布', shareToken: 'original', photos: [] }) };
  f.api.activityPhotoAPI = { list: async () => ok({ photos: [] }) };
  const page = f.load('pkg-biz/activity-recap/manage/index');
  f.login('');
  page.onLoad({ activityId: 'weekly' });
  page.onShow();
  assert.equal(page.data.waitingForLogin, true);
  page.onHide();
  f.login('owner');
  await page.onShow();
  assert.equal(page.data.shareToken, 'original');
  f.login('other');
  page.onShow();
  assert.equal(page.data.recapTitle, '');
  assert.equal(page.data.shareToken, '');
  const body = { title: '新回顾', summary: '第二次', photoIds: ['p'] };
  assert.deepEqual(transformRequest(body, '/api/activities/weekly/recap/manage', 'PUT'), body);
  const partial = transformRequest({ place: '东门' }, '/api/activities/weekly', 'PUT');
  assert.equal(partial.desc, undefined);
  assert.equal(partial.description, undefined);
});

test('回顾停止后返回页面清除旧图，较早的慢请求不会重新展示内容', async () => {
  const f = fixture();
  let finish;
  let active = true;
  f.api.activityRecapAPI = {
    view: async () => active ? ok({ title: '旧内容', photos: [{ imageUrl: 'photo' }] }) : { code: 404 },
    downloadImage: () => new Promise(resolve => { finish = resolve; })
  };
  const page = f.load('pkg-biz/activity-recap/view/index');
  const first = page.onLoad({ token: 'a'.repeat(32) });
  await tick();
  page.onHide();
  active = false;
  await page.onShow();
  finish('expired');
  await first;
  assert.equal(page.data.unavailable, true);
  assert.equal(page.data.photos.length, 0);
  assert.equal(page.data.recap, null);
  assert.equal(page.onShareAppMessage().path, '/pages/home/index');
});

test('管理员保存仅提交实际变化的授权，撤销覆盖全部三项，旧模式不显示开关', async () => {
  const f = fixture({ ...activity, isOrganizer: true });
  const access = { scoped: true, scheduleOpen: true, schedule: false, lists: false, export: true };
  const sent = [];
  f.api.administratorAPI = {
    getAccess: async () => ok(access),
    getAdministrators: async () => ok([{ id: 'admin', nickname: '小鹿' }]),
    saveGrants: async (id, user, changes) => {
      sent.push(transformRequest(changes, '/api/activities/weekly/administrators/admin/grants', 'PUT'));
      return ok({ ...access, lists: changes.LISTS, export: false });
    }
  };
  const p = f.load('pages/management/permissions');
  await p.onLoad({ id: 'weekly', user: 'admin' });
  assert.equal(p.data.target.nickname, '小鹿');
  p.change({ currentTarget: { dataset: { key: 'lists' } }, detail: { value: true } });
  await p.save();
  await p.save(true);
  assert.deepEqual(structuredClone(sent), [{ LISTS: true }, { SCHEDULE: false, LISTS: false, EXPORT: false }]);
  access.scoped = false;
  await p.reload();
  assert.equal(p.data.activity, null);
});

test('管理员只提交修改的说明或时间字段，无法借完整活动表单更改配置', async () => {
  const f = fixture();
  f.api.administratorAPI = { getAccess: async () => ok({ scoped: true, schedule: true, editNotes: true }) };
  const p = f.load('pages/management/activity-edit');
  await p.onLoad({ id: 'weekly', type: 'notes' });
  p.data.texts[1].value = '带水';
  assert.deepEqual(structuredClone(p.changes()), { requirements: '带水' });
  p.input({ currentTarget: { dataset: { field: 'fields', index: 0, key: 'value' } }, detail: { value: '西门' } });
  assert.equal(p.changes().descriptionFields[0].value, '西门');
  await p.onLoad({ id: 'weekly', type: 'schedule' });
  p.data.clocks[1].time = '13:30';
  assert.deepEqual(structuredClone(p.changes()), { endTime: '2035-01-02T13:30' });
  p.data.clocks[1].time = '09:00';
  assert.throws(() => p.changes(), /结束时间/);
  const menu = f.load('pages/management/index');
  const items = menu.getVisibleMenuItems(activity, 'admin', { scoped: true, lists: false, editNotes: true });
  assert.equal(items.find(i => i.id === 'lists').locked, true);
  assert.equal(items.some(i => ['edit','administrators'].includes(i.id)), false);
  assert.ok(items.some(i => i.id === 'notes'));
});

test('单场管理不再展示导出和回顾，详情与个人中心仍有各自入口', () => {
  const f = fixture();
  const menu = f.load('pages/management/index');
  const access = { scoped: true, recap: true, export: true, editNotes: true };
  for (const role of ['creator', 'admin']) {
    for (const needCheckin of [true, false]) {
      const items = menu.getVisibleMenuItems({ status: '已结束', needCheckin }, role, access);
      assert.equal(items.some(item => ['recap', 'export', 'stop'].includes(item.id)), false);
      assert.ok(items.some(item => item.id === 'reviews'));
      assert.equal(items.at(-1).centerInLastRow, items.length % 2 === 1);
    }
  }
  menu.setData({ activityId: 'weekly', hasPermission: true });
  menu.stopLegacyRecap();
  assert.equal(f.calls.some(([key]) => key === 'showModal'), false);
  menu.setData({ stopOnly: true });
  menu.stopLegacyRecap();
  const modal = f.calls.find(([key]) => key === 'showModal')[1];
  assert.match(modal.title, /停止旧回顾/);
  modal.success({ confirm: false });
  const detail = f.load('pages/activities/detail');
  detail.setData({ id: 'weekly', canManage: true, canManagePhotos: true, detail: { status: '进行中' } });
  detail.openActivityRecap();
  detail.setData({ detail: { status: '已结束' } });
  detail.openActivityRecap();
  f.load('pages/profile/index').handleMenu({ currentTarget: { dataset: { key: 'data-export' } } });
  assert.deepEqual(f.calls.filter(([key]) => key === 'navigateTo').map(([, opts]) => opts.url),
    ['/pkg-biz/activity-recap/manage/index?activityId=weekly', '/pages/data-export/index']);
});

test('不限日期、单边日期及历史重导均只确认一次，按需提示单场授权', async () => {
  const f = fixture();
  const page = f.load('pages/data-export/index');
  const record = { id: 'h1', startDate: '2026-12-01', endDate: '2026-12-20', activityList: [] };
  const event = { currentTarget: { dataset: { id: record.id } } };
  const sent = [];
  f.api.activityAPI.getExportHistory = async () => ok({ content: [record], continuationStartDate: '2026-12-21' });
  f.api.activityAPI.getExportSummary = async ({startDate}) => ok({
    activityCount: 2, registrationCount: 11, singleUseCount: startDate ? 1 : 0, scopeVersion: 'v1'
  });
  f.api.activityAPI.exportActivities = async params => sent.push(params);
  await page.onShow();
  const check = async (run, range, singleUse, switchUser = false) => {
    const before = f.calls.length;
    const pending = run();
    await tick();
    const dialogs = f.calls.slice(before).filter(([key]) => key === 'showModal');
    assert.equal(dialogs.length, 1);
    const dialog = dialogs[0][1];
    assert.match(dialog.content, range);
    assert.match(dialog.content, /2 场活动，11 条已通过报名记录/);
    assert.equal(dialog.content.includes('单场授权'), singleUse);
    if (switchUser) f.login('second');
    dialog.success({ confirm: switchUser });
    await pending;
    assert.equal(page.data.exporting, false);
    assert.equal(sent.length, 0);
  };
  await check(() => page.exportExcel(), /日期不限/, false);
  await page.onContinuationChange({ detail: { value: true } });
  await check(() => page.exportExcel(), /2026-12-21 起，结束日期不限/, true);
  await page.onEndDateChange({ detail: { value: '2026-12-18' } });
  assert.match(page.data.scopeError, /开始日期不能晚于结束日期/);
  assert.equal(page.data.scope, null);
  await page.clearDateRange();
  await page.onEndDateChange({ detail: { value: '2026-12-25' } });
  await check(() => page.exportExcel(), /截至 2026-12-25，开始日期不限/, false);
  assert.equal(page.data.expandedHistoryId, '');
  page.toggleHistoryDetails(event);
  assert.equal(page.data.expandedHistoryId, record.id);
  await check(() => page.repeatExportHistory(event), /2026-12-01 至 2026-12-20/, true, true);
  await page.onShow();
  assert.equal(page.data.exportStartDate, '');
  assert.equal(page.data.exportEndDate, '');
  assert.equal(page.data.expandedHistoryId, '');
});

test('切换日期后旧的重导请求不能打开确认框，报名数变化时先更新汇总', async () => {
  const f = fixture();
  const page = f.load('pages/data-export/index');
  let release;
  let count = 1;
  const summary = () => ok({ activityCount: 1, registrationCount: count, scopeVersion: 'v1' });
  f.api.activityAPI.getExportHistory = async () => ok({ content: [{ id: 'h', startDate: '2026-11-01' }] });
  f.api.activityAPI.getExportSummary = async ({startDate}) => startDate
    ? new Promise(resolve => { release = resolve; }) : summary();
  await page.onShow();
  const pending = page.repeatExportHistory({ currentTarget: { dataset: { id: 'h' } } });
  await page.clearDateRange();
  release(ok({ activityCount: 3, registrationCount: 7 }));
  await pending;
  assert.equal(page.data.scope.activityCount, 1);
  count = 2;
  await page.exportExcel();
  assert.equal(page.data.scope.registrationCount, 2);
  assert.equal(f.calls.some(([key]) => key === 'showModal'), false);
});

test('导出前授权变化要求重新确认，下载时携带最新版本，成功后刷新剩余场次', async () => {
  const f = fixture();
  let version = 'before';
  const sent = [];
  f.api.activityAPI.getExportHistory = async () => ok({ content: [] });
  f.api.activityAPI.getExportSummary = async () => ok({ activityCount: version === 'used' ? 0 : 1,
    singleUseCount: 1, registrationCount: 12, scopeVersion: version, activities: [{ source: 'once' }] });
  f.api.activityAPI.exportActivities = async params => { sent.push(params); version = 'used'; return 'demo.xlsx'; };
  const page = f.load('pages/data-export/index');
  page.confirmExportSummary = async () => true;
  await page.onShow();
  assert.equal(page.data.scope.singleUseCount, 1);
  assert.equal(page.data.scope.activities, undefined);
  version = 'after';
  await page.exportExcel();
  assert.equal(sent.length, 0);
  const done = page.exportExcel();
  await tick();
  f.calls.find(([k]) => k === 'openDocument')[1].success();
  await done;
  assert.equal(sent[0].scopeVersion, 'after');
  assert.equal(page.data.scope.activityCount, 0);
  assert.equal(page.data.exporting, false);
  f.api.activityAPI.getExportSummary = async () => { throw new Error('超时'); };
  await page.loadScope();
  assert.equal(page.data.scope, null);
  assert.equal(page.data.scopeError, '超时');
});

test('线上回顾保存须二次确认，未保存的标题、封面不会通过转发提前展示', async () => {
  const f = fixture();
  const recap = { canManage: true, status: 'PUBLISHED', title: '线上版', shareToken: 'old', photos: [{ id: 'p2' }] };
  let count = 0;
  f.api.activityRecapAPI = {
    getManage: async () => ok(recap),
    save: async (_, data) => { count++; return ok({ ...recap, title: data.title }); }
  };
  f.api.activityPhotoAPI = { list: async () => ok({ photos: [{ id: 'p1', imageUrl: 'draft' }, { id: 'p2', imageUrl: 'live' }] }),
    downloadImage: async url => url };
  const page = f.load('pkg-biz/activity-recap/manage/index');
  await page.onLoad({ activityId: 'weekly' });
  assert.equal(page.data.cover, 'live');
  page.setData({ recapTitle: '新版' });
  assert.equal(page.onShareAppMessage().title, '线上版');
  for (const confirm of [false,true]) {
    const save = page.handleSave();
    f.calls.filter(([k]) => k === 'showModal').at(-1)[1].success({ confirm });
    await save;
    assert.equal(count, Number(confirm));
  }
  assert.equal(page.onShareAppMessage().title, '新版');
  assert.match(page.onShareAppMessage().path, /token=old/);
});

test('详情登录跳转不干扰独立回顾的登录返回', () => {
  const f = fixture();
  for (const route of ['pages/activities/detail', 'pkg-biz/activity-recap/view/index']) {
    if (route.includes('recap')) f.store.postLoginReturnPath = '/' + route + '?token=' + 'a'.repeat(32);
    f.load('pages/auth/login', route).finish();
    assert.equal(f.calls.at(-1)[0], 'navigateBack');
    assert.equal(f.store.postLoginReturnPath, undefined);
  }
});

const { stamp, local, ring } = require(path.join(root, 'utils/attendance.js'));
const { activityTiming } = require(path.join(root, 'utils/activity-display.js'));
const tap = dataset => ({ currentTarget: { dataset } });
const here = { latitude:30, longitude:120 };
const onsite = { ...activity, ...here, checkinRadius:300, needCheckin:true };
const status = { serverTime:'2035-01-02T12:12:00', hasApprovedRegistration:true, checked:false };

function photoFixture(count = 10, manager = true) {
  const f = fixture();
  const photos = Array.from({length:count}, (_,i) => ({id:'p'+i,imageUrl:'/photo/'+i}));
  const downloads = [];
  f.api.activityPhotoAPI = {
    list: async () => ok({photos,count:photos.length,limit:10,canManage:manager}),
    downloadImage: async url => { downloads.push(url); return 'wxfile:' + url; },
    remove: async (_,id) => { photos.splice(photos.findIndex(p=>p.id===id),1); return ok(null); }
  };
  const page = f.load('pages/activities/detail');
  page.setData({id:'weekly',canManage:manager,canManagePhotos:manager,isApproved:!manager});
  return { f, page, photos, downloads };
}

test('活动照片首批只下载六张，展开、收起及预览复用临时图片，普通成员不能删除',async()=>{
  const {f,page,downloads} = photoFixture(10,false);
  await page.loadActivityPhotos();
  assert.equal(page.data.photoPreviewLimit,6);
  assert.equal(page.data.activityPhotos.length,10);
  assert.equal(downloads.length,6);
  assert.equal(page.data.activityPhotos[6].displayUrl,'');
  await page.previewActivityPhoto(tap({id:'p1'}));
  const preview=f.calls.find(([k])=>k==='previewImage')[1];
  assert.equal(preview.current,'wxfile:/photo/1');
  assert.equal(preview.urls.length,10);
  assert.equal(page.data.photosExpanded,false);
  await page.togglePhotos();
  assert.equal(page.data.photosExpanded,true);
  await page.togglePhotos();
  await page.loadActivityPhotos();
  assert.equal(downloads.length,10);
  page.togglePhotoManagement();
  page.deleteActivityPhoto(tap({id:'p1'}));
  assert.equal(page.data.managingPhotos,false);
  assert.equal(f.calls.some(([k])=>k==='showModal'),false);
});

test('删除必须处于管理模式，确认提示包含回顾失效，删除后减少数量并保留其他照片',async()=>{
  const {f,page,downloads}=photoFixture();
  await page.loadActivityPhotos();
  page.deleteActivityPhoto(tap({id:'p0'}));
  assert.equal(f.calls.some(([k])=>k==='showModal'),false);
  await page.togglePhotoManagement();
  assert.equal(downloads.length,10);
  page.deleteActivityPhoto(tap({id:'p0'}));
  const modal=f.calls.find(([k])=>k==='showModal')[1];
  assert.match(modal.content,/回顾.*最后一张.*原链接失效/);
  await modal.success({confirm:false});
  assert.equal(page.data.activityPhotoCount,10);
  await modal.success({confirm:true});
  assert.equal(page.data.activityPhotoCount,9);
  assert.equal(page.data.activityPhotos[0].id,'p1');
  page.togglePhotoManagement();
  assert.equal(page.data.photosExpanded,false);
});

test('单张照片失败可独立重试，不阻塞其他照片，整组失败与没有照片分开',async()=>{
  const {f,page}=photoFixture(2);
  const api=f.api.activityPhotoAPI;
  const read=api.list;
  let release;
  api.downloadImage=url=>url.endsWith('0') ? new Promise(resolve=>{release=resolve;}) : Promise.reject(Error('图片加载失败'));
  const loading=page.loadActivityPhotos();
  await tick();
  assert.equal(page.data.activityPhotos[1].failed,true);
  api.downloadImage=async()=>'/retried';
  await page.previewActivityPhoto(tap({id:'p1'}));
  assert.equal(page.data.activityPhotos[1].displayUrl,'/retried');
  assert.equal(page.data.activityPhotos[1].failed,false);
  release('/first'); await loading;
  assert.equal(page.data.activityPhotos[0].displayUrl,'/first');
  api.list=async()=>{throw Error('offline');};
  await page.loadActivityPhotos();
  assert.equal(page.data.photoLoadFailed,true);
  assert.equal(page.data.activityPhotos.length,0);
  api.list=read;
  await page.retryLoadActivityPhotos();
  assert.equal(page.data.photoLoadFailed,false);
  assert.equal(page.data.activityPhotoCount,2);
});

test('上传后展开并只重试失败项，换号期间未完成的照片不回填',async()=>{
  const {f,page,photos}=photoFixture(6);
  await page.loadActivityPhotos();
  const sent=[];
  page.compressActivityPhoto=async path=>path;
  f.api.activityPhotoAPI.upload=async (_,path,progress)=>{
    sent.push(path);progress(100);
    if(sent.length===2)throw Error('network');
    photos.push({id:path,imageUrl:path});return ok({});
  };
  await page.uploadActivityPhotoBatch([{tempFilePath:'pa'},{tempFilePath:'pb'}]);
  assert.equal(page.data.photosExpanded,true);
  assert.equal(page.data.failedPhotoCount,1);
  assert.equal(page.data.activityPhotoCount,7);
  await page.retryFailedActivityPhotos();
  assert.deepEqual(sent,['pa','pb','pb']);
  assert.equal(page.data.activityPhotoCount,8);
  assert.equal(page.data.failedPhotoCount,0);
  let release;
  f.api.activityPhotoAPI.downloadImage=()=>new Promise(resolve=>{release=resolve;});
  photos.push({id:'late',imageUrl:'late'});
  const job=page.loadActivityPhotos();
  await tick();
  f.login('another');
  release('/old'); await job;
  assert.equal(page.data.activityPhotos.at(-1).displayUrl,'');
  page.deleteActivityPhoto(tap({id:'pa'}));
  assert.equal(f.calls.some(([k])=>k==='showModal'),false);
});

test('本人报名组、浏览组、折叠状态、照片在返回详情刷新时各自独立',async()=>{
  const groups=[{id:'1',name:'甲组',joined:2,total:8,feeType:'免费'},{id:'2',name:'乙组',joined:1,total:6,fee:50}];
  const f=fixture({...activity,groups:JSON.stringify(groups),joined:3,serverTime:'2035-01-02T10:00:00',
    myRegistration:{id:'r1',status:'approved',userId:'owner',groupId:1}});
  f.api.activityPhotoAPI={list:async()=>ok({photos:[],canManage:true})};
  const page=f.load('pages/activities/detail');
  page.setData({id:'weekly'});
  await page.loadActivityDetail('weekly');
  assert.equal(page.data.groupOptions[0].mine,'我的分组');
  assert.equal(page.data.personalLabel,'已报名 · 甲组');
  assert.equal(page.data.notes.settlement,'');
  page.switchGroup(tap({index:1}));
  assert.match(page.data.notes.settlement,/线下/);
  page.setData({photosExpanded:true,descriptionExpanded:true});
  await page.loadActivityDetail('weekly');
  assert.equal(page.data.selectedGroup.name,'乙组');
  assert.equal(page.data.groupOptions[0].mine,'我的分组');
  assert.equal(page.data.personalLabel,'已报名 · 甲组');
  assert.equal(page.data.photosExpanded,true);
  assert.equal(page.data.descriptionExpanded,true);
});

test('截止、签到和结束边界按服务端时间更新，核实中不再提示去签到',()=>{
  const {detailState,nextBoundary,hasLocation}=require(path.join(root,'utils/detail-state.js'));
  const reg={id:'r',status:'approved'};
  const at = t => ({...onsite,serverTime:'2035-01-02T'+t,receivedAt:Date.now()});
  const state = (t,extra={})=>detailState(at(t),{...reg,...extra},[]);
  assert.equal(state('10:00:00').deadlineText,'当天 11:00 截止报名');
  assert.equal(state('11:00:00').deadlineText,'报名已截止');
  assert.equal(state('11:29:59').checkinAction,'');
  assert.ok(nextBoundary(at('11:29:59'))<=1100);
  assert.equal(state('11:30:00').checkinAction,'去签到');
  assert.equal(state('12:00:00',{verificationStatus:'pending'}).checkinAction,'查看核实进度');
  assert.equal(state('12:00:00',{verificationStatus:'denied'}).checkinAction,'查看核实结果');
  assert.equal(state('12:00:00',{verificationStatus:'approved'}).isCheckedIn,true);
  assert.equal(state('12:00:00',{checkinTime:'2035-01-02T11:58:00'}).personalLabel,'已签到 · 11:58');
  assert.equal(state('14:00:00').deadlineText,'');
  assert.equal(state('14:00:00').status,'已结束');
  assert.equal(state('14:00:00').canEditOwnRegistration,false);
  assert.equal(nextBoundary(at('14:00:00')),0);
  assert.equal(hasLocation({latitude:0,longitude:0}),false);
  assert.equal(hasLocation({latitude:95,longitude:100}),false);
  assert.equal(hasLocation({latitude:0,longitude:100}),true);
});

test('停留期间状态推进，返回详情保留已展开的说明和原浏览位置',async()=>{
  const f=fixture({...activity,serverTime:'2035-01-02T11:15:00',myRegistration:{id:'mine',status:'approved',userId:'owner'}});
  f.api.activityPhotoAPI={list:async()=>ok({photos:[],canManage:true})};
  const page=f.load('pages/activities/detail');
  page.setData({id:'weekly'});
  await page.loadActivityDetail('weekly');
  assert.equal(page.data.checkinAction,'');
  page.setData({'detail.serverTime':'2035-01-02T11:31:00'});
  page.refreshTimeState();
  assert.equal(page.data.checkinAction,'去签到');
  page.setData({'detail.serverTime':'2035-01-02T14:01:00'});
  page.refreshTimeState();
  assert.equal(page.data.detail.status,'已结束');
  assert.equal(page.data.checkinAction,'');
  assert.equal(page.data.finalStatus,true);
  page.onPageScroll({scrollTop:467});
  page.onHide();
  page.onPageScroll({scrollTop:0});
  page.onShow();
  await tick();
  assert.equal(f.calls.find(([k])=>k==='pageScrollTo')[1].scrollTop,467);
  assert.equal(page.data.collapsedRules,false);
});

test('照片选择器返回详情时不抢先刷新，授权撤销后不可继续预览',async()=>{
  const {f,page}=photoFixture(2);
  await page.loadActivityPhotos();
  page._loadedUserId='owner';
  page.setData({hasLoadedOnce:true});
  page.chooseActivityPhotos('album',8);
  page.onHide();
  page.onShow();
  assert.equal(f.calls.some(([key])=>key==='detail'),false);
  f.calls.find(([key])=>key==='chooseMedia')[1].complete();
  f.api.activityPhotoAPI.list=async()=>ok({photos:[{id:'p0',imageUrl:'/photo/0'}],canManage:false});
  await page.loadActivityPhotos();
  assert.equal(page.data.canManagePhotos,false);
  assert.equal(page.data.activityPhotos.length,0);
  await page.previewActivityPhoto(tap({id:'p0'}));
  assert.equal(f.calls.some(([key])=>key==='previewImage'),false);
});

test('四行以内完整展示，超过四行才显示展开操作，空坐标不导航',()=>{
  const f=fixture();
  const opened=[];
  f.modules['location.js']={openMapNavigation:(...args)=>opened.push(args)};
  const page=f.load('pages/activities/detail');
  page.setData({notes:{introduction:'活动介绍'}});
  let lines=4;
  f.wx.createSelectorQuery=()=>({select(){return this;},boundingClientRect(){return this;},
    exec(cb){cb([{height:lines*24},{height:24}]);}});
  page.measureDescription();
  assert.equal(page.data.longDescription,false);
  lines=5;
  page.measureDescription();
  assert.equal(page.data.longDescription,true);
  page.toggleDescriptionText();
  assert.equal(page.data.descriptionExpanded,true);
  page.openMap();
  assert.equal(opened.length,0);
  page.setData({detail:{latitude:'31.2',longitude:'121.5',place:'球场',address:'东门'}});
  page.openMap();
  assert.deepEqual(opened[0],[31.2,121.5,'球场','东门']);
});

test('签到时间由服务器校准，提前半小时开放，结束时关闭', () => {
  for (const [t, allowed] of [['11:29:59', false], ['11:30:00', true], ['13:59:59', true], ['14:00:00', false]]) {
    const a = transformResponse({...onsite, serverTime:'2035-01-02T'+t}, '/api/activities/weekly');
    assert.equal(activityTiming(a).canCheckin, allowed);
  }
  assert.equal(local(stamp('2035-01-02T02:10:01Z')), '2035-01-02T10:10:01');
});

test('历史无效签到允许申请，核实期间重新定位成功只发一次签到', async () => {
  const f = fixture(onsite);
  let me = { ...status, checked:true, isValid:false };
  const writes = [];
  f.api.checkinAPI = {
    getMyActivityStatus: async () => ok(me),
    apply: async (id, body) => {
      writes.push(body);
      me = { ...status, verification:{ status:'pending', requestedAt:status.serverTime } };
      return ok(me.verification);
    },
    create: async body => {
      writes.push(body);
      me = { ...status, checked:true, isValid:true, isLate:true, checkinTime:status.serverTime };
      return ok(me);
    }
  };
  let inside = false;
  f.modules['location.js'] = {
    validateCheckinLocation: async () => ({ valid:inside, currentLocation:here, distance:inside ? 0 : 620 }),
    formatDistance: n => n+'米'
  };
  const page = f.load('pkg-biz/checkin/index');
  page.onLoad({ id:'weekly' });
  page.visible = true;
  await page.load();
  assert.equal(page.data.open, true);
  assert.equal(page.data.inside, false);
  await page.submit(tap({}));
  page.showSheet();
  await page.submit(tap({ action:'apply' }));
  assert.equal(writes.length,0);
  page.input({detail:{value:' 已到东门 '}});
  await page.submit(tap({ action:'apply' }));
  assert.equal(writes[0].issue,'out_of_range');
  assert.equal(writes[0].explanation,'已到东门');
  assert.equal(writes[0].latitude,undefined);
  assert.equal(page.data.waiting,true);
  inside = true;
  await page.refreshLocation();
  await Promise.all([page.submit(tap({})),page.submit(tap({}))]);
  assert.equal(writes.length,2);
  assert.equal(page.data.checked,true);
  assert.equal(page.data.waiting,false);
  assert.match(page.data.result,/迟到/);
});

test('活动坐标缺失、定位被拒时不提交经纬度，结束后可查看拒绝原因', async () => {
  for (const event of [activity,onsite]) {
    const f = fixture(event);
    let me = status;
    f.api.checkinAPI = { getMyActivityStatus:async () => ok(me) };
    f.modules['location.js'] = { validateCheckinLocation: async () => ({valid:false,currentLocation:null}) };
    const p = f.load('pkg-biz/checkin/index');
    p.onLoad({ id:'weekly' });
    p.visible = true;
    await p.load();
    assert.equal(p.data.issue,'unavailable');
    assert.ok(!p.point);
    p.showSheet();
    assert.equal(p.data.sheet,true);
    me = {...status, serverTime:activity.endTime, verification:{status:'denied', reason:'请核对场地'}};
    await p.load(false);
    assert.equal(p.data.reason,'请核对场地');
    assert.equal(p.data.open,false);
    assert.equal(p.data.sheet,false);
  }
});

test('核实保留申请秒数，拒绝需有原因，确认可据实调整', async () => {
  const f = fixture();
  const writes = [];
  const row = {registrationId:'r', registrationName:'小鹿', verification:{id:3, status:'pending',
    requestedAt:'2035-01-02T12:10:01', issue:'unavailable', explanation:'在东门'}};
  f.api.checkinAPI = {
    getManagementOverview:async () => ok({...onsite, approvedCount:1, pendingCount:1, participants:{content:[row]}}),
    decide:async (id, v, body) => { writes.push(body); return ok({id:v}); }
  };
  const p = f.load('pages/management/checkins/index');
  p.onLoad({id:'weekly'});
  await p.loadOverview();
  assert.equal(p.data.participants[0].pending,true);
  p.openReview(tap({index:0,action:'deny'}));
  await p.decide();
  assert.equal(writes.length,0);
  p.closeReview();
  p.openReview(tap({index:0,action:'approve'}));
  assert.equal(p.data.second,'01');
  p.edit({...tap({key:'second'}), detail:{value:0}});
  await p.decide();
  assert.equal(writes[0].arrivalTime,'2035-01-02T12:10:00');
  assert.equal(p.data.review,null);
});

test('本场到场分布排除人工重复计数，个人无应到场次显示横线', () => {
  const chart = ring({approvedCount:20, checkedCount:18, lateCount:3, manualLateCount:1, manualCount:1, pendingCount:1});
  assert.equal(chart.rate,'90%');
  assert.deepEqual(chart.rows.map(x => x.number),[15,2,1,1,1]);
  assert.equal(ring({ eligibleActivities:0, totalCheckins:0 },true).rate,'—');
  assert.equal(ring({ eligibleActivities:4, totalCheckins:3 },true).rate,'75%');
});

test('明细沿用服务端周期，跨页按活动开始时间筛选，结束边界排除', async () => {
  const { periodRows } = require(path.join(root,'pkg-stats/utils/period.js'));
  const records = await periodRows(async ({page}) => ok({totalPages:2,content:[
    {activityStartTime:page ? '2035-01-31T23:59:59' : '2035-01-01T00:00:00'},
    {activityStartTime:'2035-02-01T00:00:00'}
  ]}),{periodStart:'2035-01-01T00:00:00',periodEnd:'2035-02-01T00:00:00'},'activityStartTime');
  assert.equal(records.length,2);
});

// 第五阶段。每项测试独立模拟本地缓存和请求，不连接真实服务。
const eventInput = (dataset, value) => ({ currentTarget:{ dataset }, detail:{ value } });
const weekly = { ...activity, id:'260018', title:'周六健走', startTime:'2026-12-19T10:00:00',
  endTime:'2026-12-20T00:10:00', registerDeadline:'2026-12-18T20:00:00',
  serverTime:'2026-12-26T09:42:00', desc:'12月19日出发，12月20日返回。' };
const live = { ...weekly, startTime:'2026-12-26T10:00:00', endTime:'2026-12-26T12:00:00',
  registerDeadline:'2026-12-25T20:00:00', receivedAt:Date.now() };

test('同星期推荐检查截止和开始，跨年跨日保留时长及说明日期，有名单默认开启', async () => {
  const f = fixture({ ...weekly, whitelist:'["a"]', blacklist:'["b"]', administrators:[{id:'c'}] });
  const page = f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(weekly.id);
  assert.ok(page.data.showCopyExtrasDialog);
  const { adjustedForm } = page.data.copyDateDialogPreview;
  assert.equal(adjustedForm.startDate,'2027-01-02');
  assert.equal(adjustedForm.registerDeadlineDate,'2027-01-01');
  assert.equal(adjustedForm.endDate,'2027-01-03');
  assert.equal(adjustedForm.endTime,'00:10');
  assert.ok(Object.values(page.data.copyExtrasOptions).every(Boolean));
  page.copyExtrasSelectAll();
  assert.equal(Object.values(page.data.copyExtrasOptions).some(Boolean),false);
  page.copyExtrasSelectAll();
  assert.ok(Object.values(page.data.copyExtrasOptions).every(Boolean));
  page.copyExtrasSelectAll();
  page.confirmCopyExtras();
  assert.equal(page.data.form.desc,'1月2日出发，1月3日返回。');
  assert.equal(page.data.copiedAdministratorIds.length,0);
  assert.equal(page.data.copiedWhitelist,'');
  assert.equal(page.data.copiedBlacklist,'');
  assert.equal(f.calls.some(([key]) => key==='publish'),false);
  assert.deepEqual(f.errors,[]);
});

const tennis = {
  ...weekly, title: '网球小组活动20261223 (副本) (副本)',
  startTime: '2026-12-23T19:00:00', endTime: '2026-12-23T22:00:00', registerDeadline: '2026-12-22T18:00:00',
  desc: '12月23日（周三）19:00集合，12月22日18:00前报名。', requirements: '2026.12.22前报名',
  description: '2026/12/23 星期三', descriptionFields: JSON.stringify([{id:'desc_1', label:'装备', value:'12月23号带球'}])
};

test('网球活动的标题和说明始终按来源日期重新预览，名单选择跨日期保留', async () => {
  const f = fixture({ ...tennis, whitelist:'["a"]', blacklist:'["b"]', administrators:[{id:'c'},{id:'c'}] });
  const page = f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(tennis.id);
  assert.equal(page.data.copyNextTitle,'网球小组活动20261230');
  assert.equal(page.data.copyDateMatchCount,6);
  page.onCopyExtrasChange(eventInput({key:'blacklist'},false));
  page.selectCopyDate(eventInput({mode:'custom'},'2027-01-02'));
  page.selectCopyDate(eventInput({mode:'original'}));
  assert.equal(page.data.copyNextTitle,'网球小组活动20261223');
  assert.equal(page.data.copyDateMatchCount,0);
  page.selectCopyDate(eventInput({mode:'custom'},'2027-01-02'));
  assert.equal(page.data.copyNextTitle,'网球小组活动20270102');
  assert.equal(page.data.copyDateMatchCount,6);
  assert.equal(page._pendingCopyPayload.form.title,tennis.title);
  assert.equal(page._pendingCopyPayload.descriptionFields[0].value,'12月23号带球');
  page.confirmCopyExtras();
  assert.equal(page.data.form.title,'网球小组活动20270102');
  assert.equal(page.data.form.desc,'1月2日（周六）19:00集合，1月1日18:00前报名。');
  assert.equal(page.data.form.requirements,'2027.01.01前报名');
  assert.equal(page.data.form.description,'2027/01/02 星期六');
  assert.equal(page.data.descriptionFields[0].value,'1月2号带球');
  assert.equal(page.data.copiedWhitelist,'["a"]');
  assert.equal(page.data.copiedBlacklist,'');
  assert.deepEqual(Array.from(page.data.copiedAdministratorIds),['c']);
  assert.equal(page.data.showCopyExtrasDialog,false);
  assert.ok(!page.data.showCopyTextSyncResultDialog);
  assert.equal(f.calls.some(([key])=>key==='publish'),false);
});

test('空名单保持关闭，非组织者不能带入管理员，取消后不复用预览', async () => {
  const f=fixture({...tennis, administrators:[{id:'another'}]});
  f.login('manager');
  const page=f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(tennis.id);
  assert.equal(page.data.hasCopyExtras,false);
  page.copyExtrasSelectAll();
  page.onCopyExtrasChange(eventInput({key:'administrators'},true));
  assert.equal(Object.values(page.data.copyExtrasOptions).some(Boolean),false);
  page.cancelCopyExtras();
  assert.equal(page._preparedCopy,null);
  await page.loadActivityForCopy(tennis.id);
  page.confirmCopyExtras();
  assert.equal(page.data.copiedAdministratorIds.length,0);
});

test('日期转换保留常用格式、跨日偏移和分组字段，跳过号码、金额及历史日期', () => {
  const { syncCopyTextDates }=require(path.join(root,'pkg-biz/utils/copy-date.js'));
  const before={startDate:'2026-12-23',endDate:'2026-12-24',registerDeadlineDate:'2026-12-22'};
  const after={startDate:'2027-01-02',endDate:'2027-01-03',registerDeadlineDate:'2027-01-01'};
  const untouched='2025年12月23日、2026-12-21、A20261223000001、订单号20261223、13820261223、电话 20261223、每人12.23元、￥12.23、周三例会';
  const group={name:'20261223晚场',requirements:'12月22日18:00',description:'12月24号返回',descriptionFields:[{value:'12/23 (周三)'}]};
  const data={form:{title:'球赛20261223',desc:'12.23 12/23 2026-12-23 2026年12月23号 12月23日19:00',requirements:untouched,organizerWechat:'20261223'},groups:[group]};
  const {changes,count}=syncCopyTextDates(data,before,after);
  assert.equal(count,10);
  assert.equal(changes.form.desc,'01.02 01/02 2027-01-02 2027年1月2号 1月2日19:00');
  assert.equal(changes.form.requirements,untouched);
  assert.equal(changes.form.organizerWechat,'20261223');
  assert.deepEqual(changes.groups[0],{name:'20270102晚场',requirements:'1月1日18:00',description:'1月3号返回',descriptionFields:[{value:'01/02 (周六)'}]});
  assert.equal(group.name,'20261223晚场');
});

test('复制后改期由本人确认，保留手改内容，取消不改文本，只改时间不提示', async () => {
  const f=fixture(tennis);
  const page=f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(tennis.id);
  page.confirmCopyExtras();
  const modals=()=>f.calls.filter(([key])=>key==='showModal').map(([,args])=>args);
  page.onStartTimeChange({detail:{date:'2026-12-30',time:'19:30'}});
  assert.equal(modals().length,0);
  page.onInput(eventInput({field:'title'},'夜场20261230 新增备注'));
  page.onStartTimeChange({detail:{date:'2026-12-31'}});
  assert.equal(modals().length,1);
  assert.equal(page.data.form.title,'夜场20261230 新增备注');
  modals()[0].success({confirm:true});
  assert.equal(page.data.form.title,'夜场20261231 新增备注');
  assert.equal(page.data.form.desc,'12月31日（周四）19:00集合，12月29日18:00前报名。');
  page.onRegisterDeadlineChange({detail:{date:'2026-12-30'}});
  modals()[1].success({confirm:true});
  assert.equal(page.data.form.requirements,'2026.12.30前报名');
  page.onStartTimeChange({detail:{date:'2027-01-01'}});
  modals()[2].success({confirm:false});
  assert.equal(page.data.form.startDate,'2027-01-01');
  assert.equal(page.data.form.title,'夜场20261231 新增备注');
  page.setData({mode:'edit'});
  page.onStartTimeChange({detail:{date:'2027-01-02'}});
  assert.equal(modals().length,3);
});

test('发布提交预览日期、名单选择与原活动 ID，管理员仅在新活动创建后添加', async () => {
  const f=fixture({...tennis,whitelist:'["a"]',blacklist:'["b"]',administrators:[{id:'c'},{id:'c'}]});
  const added=[];
  f.api.administratorAPI={addAdministratorSilent:async (id,userId)=>{added.push([id,userId]);return ok({})}};
  const create=f.api.activityAPI.create;
  f.api.activityAPI.create=async data=>{await create(data);return ok({id:'new-id'})};
  const page=f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(tennis.id);
  page.onCopyExtrasChange(eventInput({key:'blacklist'},false));
  page.selectCopyDate(eventInput({mode:'custom'},'2027-01-02'));
  const preview=page.data.copyNextTitle;
  page.confirmCopyExtras();
  assert.deepEqual(added,[]);
  await page.publish();
  const sent=f.calls.find(([key])=>key==='publish')[1];
  assert.equal(sent.sourceActivityId,tennis.id);
  assert.equal(sent.title,preview);
  assert.equal(sent.desc,'1月2日（周六）19:00集合，1月1日18:00前报名。');
  assert.equal(sent.startTime,'2027-01-02T19:00:00');
  assert.equal(sent.endTime,'2027-01-02T22:00:00');
  assert.equal(sent.registerDeadline,'2027-01-01T18:00:00');
  assert.equal(sent.whitelist,'["a"]');
  assert.equal(sent.blacklist,undefined);
  assert.deepEqual(added,[['new-id','c']]);
  assert.deepEqual(f.errors,[]);
});

test('同日开始和结束拆分时仅更新结束说明，账号切换后不执行旧确认', async () => {
  const f=fixture({...tennis,desc:'周三（12月23日）集合，12月23日22:00结束'});
  const page=f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(tennis.id);
  page.selectCopyDate(eventInput({mode:'custom'},'2027-01-02'));
  page.confirmCopyExtras();
  assert.equal(page.data.form.desc,'周六（1月2日）集合，1月2日22:00结束');
  const lastModal=()=>f.calls.filter(([key])=>key==='showModal').at(-1)[1];
  page.onEndTimeChange({detail:{date:'2027-01-03'}});
  lastModal().success({confirm:true});
  assert.equal(page.data.form.title,'网球小组活动20270102');
  assert.equal(page.data.form.desc,'周六（1月2日）集合，1月3日22:00结束');
  page.onStartTimeChange({detail:{date:'2027-01-03'}});
  f.login('second');
  lastModal().success({confirm:true});
  assert.equal(page.data.form.title,'网球小组活动20270102');
});

test('推荐日期因截止时间改变时先刷新核对信息，再次确认才带入', async () => {
  const f=fixture({...tennis,whitelist:'["a"]'});
  const page=f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(tennis.id);
  page.copyExtrasSelectAll();
  page.copyNow=()=>Date.parse('2026-12-29T18:00:00+08:00');
  page.confirmCopyExtras();
  assert.ok(page.data.showCopyExtrasDialog);
  assert.equal(page.data.copyNextTitle,'网球小组活动20270106');
  assert.equal(page.data.copyExtrasOptions.whitelist,false);
  page.confirmCopyExtras();
  assert.equal(page.data.form.title,'网球小组活动20270106');
  assert.equal(page.data.copiedWhitelist,'');
});

test('原日期和自选日期可切换，文本替换不会对新日期重复顺延',async () => {
  const f=fixture(weekly);
  const page=f.load('pkg-biz/create/index');
  await page.loadActivityForCopy(weekly.id);
  page.selectCopyDate(eventInput({mode:'original'}));
  assert.ok(page.data.copyDateDialogPreview.expired);
  page.selectCopyDate(eventInput({mode:'custom'},'2026-12-20'));
  page.confirmCopyExtras();
  assert.equal(page.data.form.desc,'12月20日出发，12月21日返回。');
  const { planCopy }=require(path.join(root,'pkg-biz/utils/copy-date.js'));
  const form=page.data.form;
  const exact = Date.parse('2026-12-19T20:00:00+08:00');
  assert.equal(planCopy(form,exact-1).adjustedForm.startDate,'2026-12-20');
  assert.equal(planCopy(form,exact).adjustedForm.startDate,'2026-12-27');
});

test('切换账号后两个草稿入口都隔离，旧草稿不认领，跨账号删除和保存无效', async () => {
  const f=fixture();
  const legacy=[{draftId:'draft_legacy',form:{title:'旧草稿内容'}}];
  f.store.activity_drafts=legacy;
  f.api.activityAPI.getMyActivities = f.api.activityAPI.getManagedActivities = async () => ok([]);
  const edit=f.load('pkg-biz/create/index');
  edit.data.form.title='本人草稿';
  edit.saveDraft();
  const mine=f.load('pages/my-activities/index');
  const copy=f.load('pages/activities/copy-activity');
  await mine.loadActivities();
  await copy.loadActivities();
  assert.equal(copy.data.drafts.length,1);
  assert.equal(mine.data.display[0].title,'本人草稿');
  mine.deleteDraft(edit.data.currentDraftId);
  const confirm=f.calls.find(([a])=>a==='showModal')[1].success;
  f.login('other');
  confirm({confirm:true});
  edit.saveDraft();
  await mine.loadActivities();
  await copy.loadActivities();
  assert.equal(mine.data.display.length,0);
  assert.equal(copy.data.drafts.length,0);
  assert.ok(copy.data.legacy);
  assert.equal(JSON.stringify(copy.data).includes('旧草稿内容'),false);
  f.login('owner');
  await copy.loadActivities();
  assert.equal(copy.data.drafts[0].title,'本人草稿');
  assert.equal(f.store.activity_drafts,legacy);
});

test('来源跨页按日期、编号检索，筛选掉已选活动后禁止沿用', async () => {
  const f=fixture();
  f.api.activityAPI.getMyActivities=async ({page}) => ok({content:[page?weekly:activity],totalPages:2});
  const page=f.load('pages/activities/copy-activity');
  await page.loadActivities();
  assert.equal(page.data.total,2);
  page.onFilterInput(eventInput({},'260018'));
  page.selectActivity(eventInput({id:'260018'}));
  page.onFilterInput(eventInput({},'2035-01-02'));
  assert.equal(page.data.selectedId,'');
  assert.equal(page.data.sources.length,1);
});

function mineFixture(count = 48) {
  const f = fixture();
  const rows = Array.from({length:count}, (_, i) => ({
    ...weekly, id: 'a' + i, title: '活动' + i, receivedAt: Date.now()
  }));
  f.api.activityAPI.getMyActivities = async () => ok(rows);
  f.api.activityAPI.getManagedActivities = async () => ok([]);
  const page = f.load('pages/my-activities/index');
  page.onLoad();
  return { f, page, rows };
}

test('我的活动首次加载可见，返回静默刷新，48 条及已选筛选保持，时间校准不重绘卡片', async () => {
  const { f, page, rows } = mineFixture();
  const first = page.onShow();
  assert.equal(page.data.loading, true);
  await first;
  page.onRoleTap(tap({key:'created'}));
  page.onStatusTap(tap({key:'已结束'}));
  assert.equal(page.data.display.length,30);
  page.onReachBottom();
  const visible = page.data.display;
  assert.equal(visible.length,48);
  page.onPageScroll({scrollTop:5800});
  await page.handleAction(tap({id:visible[39].id, action:'detail'}));
  page.onHide();
  let release;
  f.api.activityAPI.getMyActivities = () => new Promise(resolve => { release = resolve; });
  const returning = page.onShow();
  assert.equal(page.data.loading,false);
  assert.equal(page.data.refreshing,true);
  assert.equal(page.data.display, visible);
  release(ok(rows.map(r => ({...r,receivedAt:r.receivedAt+5000}))));
  await returning;
  assert.equal(page.data.display,visible);
  assert.equal(page.data.activeRole,'created');
  assert.equal(page.data.activeStatus,'已结束');
  assert.equal(page.data.refreshing,false);
  assert.equal(f.calls.some(([k])=>k==='pageScrollTo'),false);
  rows[39].joined = 7;
  f.api.activityAPI.getMyActivities = async () => ok(rows);
  await page.onShow();
  assert.equal(page.data.display.length,48);
  assert.equal(page.data.display[39].joined,7);
  page.onStatusTap(tap({key:'all'}));
  assert.equal(page.data.display.length,30);
});

test('我的活动刷新增删条目，以仍在屏内的卡片校正位置，用户滚动后不抢回位置',async()=>{
  const {f,page,rows}=mineFixture();
  await page.onShow();
  page.onReachBottom();
  page.onPageScroll({scrollTop:5200});
  let after;
  f.wx.createSelectorQuery=()=>({
    selectAll(){this.all=true;return this;},
    select(id){this.id=id;return this;},
    boundingClientRect(){return this;},
    exec(cb){
      if(this.all) cb([[
        {dataset:{id:'a39'},top:-45,bottom:135},
        {dataset:{id:'a40'},top:145,bottom:325}
      ]]);
      else after=()=>cb([{dataset:{id:'a40'},top:-45}]);
    }
  });
  rows.splice(39,1);
  await page.onShow();
  after();
  assert.equal(page.data.display[39].id,'a40');
  assert.equal(f.calls.find(([k])=>k==='pageScrollTo')[1].scrollTop,5010);
  rows[39].joined++;
  await page.onShow();
  page.onPageScroll({scrollTop:4800});
  after();
  assert.equal(f.calls.filter(([k])=>k==='pageScrollTo').length,1);
});

test('我的活动保留空筛选和历史开关，首次失败有重试，刷新失败保留同账号只读卡片',async()=>{
  const {f,page,rows}=mineFixture(2);
  const fail=async()=>{throw Error('offline');};
  f.api.activityAPI.getMyActivities=fail;
  await page.onShow();
  assert.match(page.data.error,/我创建/);
  assert.equal(page.data.display.length,0);
  f.api.activityAPI.getMyActivities=async()=>ok(rows);
  const retry=page.loadActivities();
  assert.equal(page.data.loading,true);
  await retry;
  assert.equal(page.data.error,'');
  f.api.activityAPI.getMyActivities=fail;
  await page.onShow();
  assert.equal(page.data.display.length,2);
  assert.ok(page.data.display.every(item=>item.actions.length===1&&item.actions[0].action==='detail'));
  f.api.activityAPI.getMyActivities=async()=>ok(rows);
  await page.loadActivities();
  assert.ok(page.data.display[0].actions.some(action=>action.action==='manage'));
  page.onRoleTap(tap({key:'joined'}));
  page.toggleHistory();
  await tick();
  const show=page.onShow();
  assert.equal(page.data.loading,false);
  assert.equal(page.data.display.length,0);
  await show;
  assert.equal(page.data.showHistory,true);
  assert.equal(page.data.activeRole,'joined');
});

test('我的活动刷新中继续翻页、切换筛选或换号，迟到响应不能覆盖新状态',async()=>{
  const {f,page,rows}=mineFixture(90);
  await page.onShow();
  let release;
  f.api.activityAPI.getMyActivities=()=>new Promise(done=>{release=done;});
  const returning=page.onShow();
  page.onReachBottom();
  release(ok(rows));
  await returning;
  assert.equal(page.data.display.length,60);
  const refreshing=page.onShow();
  page.onRoleTap(tap({key:'managed'}));
  release(ok(rows));
  await refreshing;
  assert.equal(page.data.display.length,0);
  page.resetFilters();
  const late=page.onShow();
  f.login('next');
  f.api.activityAPI.getMyActivities=async()=>ok([{...weekly,id:'new'}]);
  const fresh=page.onShow();
  assert.equal(page.data.loading,true);
  assert.equal(page.data.display.length,0);
  await fresh;
  release(ok(rows));
  await late;
  assert.equal(page.data.display.length,1);
  assert.equal(page.data.display[0].id,'new');
  f.login('');
  await page.onShow();
  assert.equal(page.data.display.length,0);
  assert.equal(page.data.isLoggedIn,false);
});

test('活动和我的活动使用同一签到窗口，兼顾本人创建和参加身份',async () => {
  const reg={id:'r',activityId:live.id,status:'approved'};
  const f=fixture({ ...live, myRegistration:reg });
  f.api.activityAPI.getMyActivities=async () => ok([live]);
  f.api.activityAPI.getManagedActivities=async () => ok([]);
  f.api.registrationAPI.getMyRegistrations=async () => ok([reg]);
  const mine=f.load('pages/my-activities/index');
  await mine.loadActivities();
  assert.equal(mine.data.display.length,1);
  const row=mine.data.display[0];
  assert.ok(row.actions.some(a=>a.action==='checkin'));
  assert.ok(row.actions.some(a=>a.action==='manage'));
  mine.onRoleTap(eventInput({key:'joined'}));
  assert.equal(mine.data.display.length,1);
  const list=f.load('pages/activities/list');
  await list.loadUserActivities();
  assert.equal(list.data.filtered[0].buttonAction,'checkin');
  reg.verificationStatus='pending';
  await mine.loadActivities();
  assert.equal(mine.data.display[0].registrationStatusText,'待核实');
  reg.checkinStatus='late';
  await mine.loadActivities();
  assert.equal(mine.data.display[0].registrationStatusText,'已签到');
  assert.ok(!mine.data.display[0].actions.some(a=>a.action==='checkin'));
  assert.equal(f.calls.some(([key])=>key==='detail'),false);
});

test('活动来源部分失败、全部失败和筛选无匹配分别处理，换号不残留',async () => {
  const f=fixture();
  const list=f.load('pages/activities/list');
  f.api.activityAPI.getRelatedPrivateActivities=async()=>{throw Error('网络断开')};
  await list.initAndLoad();
  assert.equal(list.data.filtered.length,1);
  assert.match(list.data.error,/关联活动/);
  f.api.activityAPI.getList=async()=>({code:500});
  await list.initAndLoad();
  assert.equal(list.data.filtered.length,1);
  assert.match(list.data.error,/公开活动/);
  f.login('other');
  await list.initAndLoad();
  assert.equal(list.data.filtered.length,0);
  assert.ok(list.data.error);
  f.api.activityAPI.getList=async()=>ok([activity,live,{...activity,id:'private',isPublic:false,organizerId:'third'}]);
  f.api.activityAPI.getRelatedPrivateActivities=async()=>ok([]);
  await list.initAndLoad();
  list.onSearchInput(eventInput({},'260018'));
  assert.equal(list.data.filtered.length,1);
  list.onTypeTap(eventInput({key:'运动'}));
  assert.equal(list.data.filtered.length,0);
  assert.equal(list.data.error,'');
  list.clearFilters();
  assert.equal(list.data.filtered.length,2);
});

test('本人报名摘要省略详情请求，兼容旧服务时最多四个并发请求',async () => {
  const f=fixture();
  const rows=Array.from({length:17},(_,i)=>({id:'r'+i,activityId:'a'+i,status:'approved'}));
  rows[0].activitySummary={...live,id:'a0'};
  let concurrent=0, highest=0, count=0;
  f.api.activityAPI.getDetail=async id => {
    count++;
    highest=Math.max(highest,++concurrent);
    await tick();
    concurrent--;
    return ok({...activity,id});
  };
  f.api.registrationAPI.getMyRegistrations=async()=>ok(rows);
  const page=f.load('pages/my-activities/joined-list');
  await page.loadActivities();
  assert.equal(count,16);
  assert.equal(highest,4);
  assert.equal(page.data.activities.length,17);
});

test('消息分类跨页合并，失败仍可查看，账号变化立即清空，全部已读跨分类',async () => {
  const f=fixture();
  f.api.messageAPI={
    getMyMessages:async({page})=>ok({content:[{id:String(page),type:['signup_approved','activity_updated','signup_rejected'][page]}],totalPages:3}),
    markAllAsRead:async()=>ok(null)
  };
  const messages=f.load('pages/messages/index');
  await messages.onShow();
  messages.onFilterTap(eventInput({key:'signup'}));
  assert.equal(messages.data.messages.length,2);
  assert.equal(messages.data.unreadCount,3);
  await messages.markAllRead();
  const confirm=f.calls.find(([key])=>key==='showModal')[1];
  assert.match(confirm.content,/所有分类/);
  await confirm.success({confirm:true});
  assert.equal(messages.data.unreadCount,0);
  f.api.messageAPI.getMyMessages=async()=>{throw Error('offline')};
  await messages.loadMessages();
  assert.equal(messages.data.messages.length,2);
  assert.ok(messages.data.error);
  f.login('other');
  await messages.loadMessages();
  assert.equal(messages.data.messages.length,0);
});

async function roster() {
  const f=fixture({ ...live, needCheckin:true, total:3, groups:[{id:'a',name:'基础',total:2},{id:'b',name:'进阶',total:1}] });
  const rows=['approved','pending','approved','pending','cancelled','rejected'].map((status,i)=>({
    id:'r'+i,groupId:i<2?'a':'b',name:'成员'+i,status
  }));
  f.api.registrationAPI.getByActivity=async (_, {page})=>ok({content:rows.slice(page*3,(page+1)*3),totalPages:2});
  const page=f.load('pages/management/registrations');
  page.onLoad({id:live.id});
  await page.loadData();
  assert.deepEqual(f.errors,[]);
  return {f,page,rows};
}

test('通过人数与待审分开计算，满组仍可拒绝并提交原因，连续点击仅一次',async () => {
  const {f,page}=await roster();
  assert.equal(page.data.scope.approved,2);
  assert.equal(page.data.scope.pending,2);
  assert.equal(page.data.scope.remaining,1);
  page.changeGroup(eventInput({id:'b'}));
  assert.equal(page.data.scope.remaining,0);
  page.openDecision(eventInput({id:'r3',action:'approve'}));
  assert.ok(!page.data.decision);
  page.openDecision(eventInput({id:'r3',action:'reject'}));
  page.onDecisionInput(eventInput({},' 请选择基础组 '));
  const sent=[];
  f.api.registrationAPI.approve=async(id,body)=>{ sent.push([id,body.approved,body.note]); return ok({}) };
  await Promise.all([page.submitDecision(),page.submitDecision()]);
  assert.deepEqual(sent,[['r3',false,'请选择基础组']]);
});

test('审核冲突刷新后保留待审核申请，不提示成功',async () => {
  const {f,page,rows}=await roster();
  page.openDecision(eventInput({id:'r1',action:'approve'}));
  f.api.registrationAPI.approve=async()=>{
    rows[5].status='approved';
    rows[5].groupId='a';
    return {code:400,message:'活动已满'};
  };
  await page.submitDecision();
  assert.equal(page.data.scope.remaining,0);
  assert.equal(page.data.displayRegistrations[0].status,'pending');
  assert.ok(!f.calls.some(([a,v])=>a==='showToast' && v.icon==='success'));
});

test('补录核对全场重名与超额，只提交原有报名字段',async () => {
  const {f,page}=await roster();
  page.changeGroup(eventInput({id:'b'}));
  page.openSupplementDialog();
  page.onSupplementInput(eventInput({field:'name'},'成员0'));
  let body;
  f.api.registrationAPI.createManualSupplement=async(_,data)=>{body=data;return ok({})};
  page.submitManualSupplement();
  const review=page.data.supplementReview;
  assert.match(review.warnings.join(' '),/相同姓名/);
  assert.match(review.groupChange,/进阶 1 → 2/);
  assert.match(review.wholeChange,/整场 2 → 3/);
  assert.match(review.warnings.join(' '),/超出人数上限/);
  assert.equal(review.arrivalTime,'');
  await page.doSubmitManualSupplement();
  assert.deepEqual(Object.keys(body).sort(),['customData','groupId','mobile','name']);
});

test('复制不沿用编辑目标和定时发布，过期来源仍能选回原日期',async () => {
  const f=fixture(weekly);
  const page=f.load('pkg-biz/create/index');
  page.setData({mode:'edit',activityId:'previous',enableScheduledPublish:true});
  page.copyActivity();
  assert.equal(f.calls.find(([key])=>key==='navigateTo')[1].url,'/pkg-biz/create/index?mode=copy');
  await page.loadActivityForCopy(weekly.id);
  page.selectCopyDate(eventInput({mode:'original'}));
  page.confirmCopyExtras();
  assert.equal(page.data.mode,'copy');
  assert.equal(page.data.activityId,'');
  assert.equal(page.data.enableScheduledPublish,false);
  assert.equal(page.data.form.startDate,'2026-12-19');
  assert.equal(page.data.form.desc,weekly.desc);
  assert.equal(f.calls.some(([key])=>key==='publish'),false);
});

test('换号后到达的旧消息不会覆盖新账号，服务端返回零条未读仍保留零值',async () => {
  const f=fixture();
  let release;
  f.api.messageAPI={getMyMessages:()=>new Promise(resolve=>{release=resolve})};
  const page=f.load('pages/messages/index');
  const previous=page.onShow();
  f.login('next');
  f.api.messageAPI.getMyMessages=async()=>ok([{id:'other',title:'new',isRead:true}]);
  await page.onShow();
  release(ok([{id:'original',title:'old',isRead:false}]));
  await previous;
  assert.equal(page.data.unreadCount,0);
  assert.equal(page.data.messages[0].id,'other');
  assert.equal(transformResponse(0,'/api/messages/unread-count'),0);
});

test('草稿限额只影响本人，分钟精度时间不被截断，换号中止复制响应',async () => {
  const f=fixture();
  const page=f.load('pkg-biz/create/index');
  const store=page.draftStore();
  store.save(Array.from({length:12},(_,i)=>({draftId:'draft_'+i,form:{title:'测试'+i}})));
  assert.equal(store.read().length,10);
  assert.equal(transformResponse({...weekly,startTime:'2026-12-19T09:15'},'/api/activities/a').startTime,'2026-12-19T09:15');
  const pending=page.loadActivityForCopy(weekly.id);
  f.login('second');
  await pending;
  assert.equal(page.data.showCopyExtrasDialog,false);
  assert.equal(store.read().length,0);
  assert.throws(()=>store.remove('draft_1'));
  f.login('owner');
  assert.equal(store.read().length,10);
});

async function offlineForm() {
  const {f,page}=await roster();
  page.changeGroup(eventInput({id:'a'}));
  page.openSupplementDialog();
  assert.equal(page.data.arrivalSelected,false);
  page.onSupplementInput(eventInput({field:'name'},'林小鹿'));
  page.onSupplementInput(eventInput({field:'mobile'},'13800000000'));
  page.onSupplementCustomInput(eventInput({field:'note'},'自带水杯'));
  page.toggleArrival(eventInput({},['confirmed']));
  return {f,page};
}

test('补录默认不签到，确认后保留字段、实际到场时间和服务端统计，重复点击只发一次', async () => {
  const {f,page}=await offlineForm();
  page.changeArrival(eventInput({part:'time'},'09:35'));
  page.submitManualSupplement();
  const review=page.data.supplementReview;
  assert.equal(review.status,'人工确认 · 准时');
  assert.equal(review.summary.total,3);
  assert.equal(review.summary.count,1);
  assert.equal(review.arrivalTime,'2026-12-26T09:35:00');
  page.editSupplement();
  assert.equal(page.data.supplementForm.name,'林小鹿');
  assert.equal(page.data.arrivalDisplay,'09:35:00');
  page.submitManualSupplement();
  const sent=[];
  f.api.registrationAPI.createManualSupplementWithArrival=async(id,form,time)=>{
    sent.push([id,form,time]);
    return ok({ registrationId:'manual1', arrivalTime:time, reviewedAt:'2026-12-26T09:42:05',
      late:false, approvedCount:7, checkedCount:5 });
  };
  await Promise.all([page.doSubmitManualSupplement(),page.doSubmitManualSupplement()]);
  assert.equal(sent.length,1);
  assert.equal(sent[0][0],live.id);
  assert.equal(sent[0][1].groupId,'a');
  assert.equal(sent[0][1].mobile,'13800000000');
  assert.equal(JSON.parse(sent[0][1].customData).note,'自带水杯');
  assert.equal(sent[0][2],review.arrivalTime);
  assert.equal(page.data.supplementReceipt.summary.rate,'71.4%');
  assert.match(page.data.supplementReceipt.summary.fill, /#20a58b/);
  assert.equal(page.data.supplementReceipt.reviewedAt,'2026-12-26 09:42:05');
  page.finishSupplement();
  page.openSupplementDialog();
  assert.equal(page.data.arrivalSelected,false);
  assert.equal(page.data.supplementForm.name,'');
});

test('未开放、结束、取消、隐藏和无需签到均不能选择确认到场', async () => {
  const {page}=await roster();
  const base=page.data.activity;
  for(const patch of [{serverTime:'2026-12-26T09:29:30'}, {serverTime:'2026-12-26T12:00:00'},
    {status:'cancelled'}, {isHidden:true}, {needCheckin:false}, {status:'finished'}]){
    page.data.activity={...base,...patch};
    page.openSupplementDialog();
    assert.equal(page.data.arrivalWindow.available,false);
    page.toggleArrival(eventInput({},['confirmed']));
    assert.equal(page.data.arrivalSelected,false);
    page.resetSupplementDialog();
  }
});

test('跨日窗口按北京时间核对，含开放时刻，排除未来和结束时刻', () => {
  const {supplementWindow,validateArrival}=require(path.join(root,'pages/management/supplement-time.js'));
  const event={...live, needCheckin:true,startTime:'2027-01-01T00:10:00',endTime:'2027-01-01T01:00:00',
    serverTime:'2027-01-01T00:21:00',receivedAt:1000};
  const w=supplementWindow(event,1000);
  assert.equal(w.firstDay,'2026-12-31');
  assert.ok(w.multiDay && w.available);
  assert.equal(validateArrival(w,'2026-12-31T23:40:00'),'');
  for(const t of ['2026-12-31T23:39:59','2027-01-01T00:21:01','2027-01-01T01:00:00','']) {
    assert.ok(validateArrival(w,t));
  }
});

test('核对前发现时间无效时不提交，核对后活动结束也不得降级为只补报名',async()=>{
  const {page,f}=await offlineForm();
  page.changeArrival(eventInput({part:'time'},'10:15'));
  page.submitManualSupplement();
  assert.ok(page.data.arrivalError);
  assert.equal(page.data.supplementReview,null);
  page.data.activity.serverTime='2026-12-26T10:30:00';
  page.submitManualSupplement();
  assert.equal(page.data.supplementReview.status,'人工确认 · 迟到');
  page.data.activity.serverTime='2026-12-26T12:00:00';
  let sent=0;
  f.api.registrationAPI.createManualSupplementWithArrival=f.api.registrationAPI.createManualSupplement=async()=>{sent++};
  await page.doSubmitManualSupplement();
  assert.equal(sent,0);
  assert.ok(page.data.showSupplementDialog);
  assert.equal(page.data.supplementReview,null);
  assert.equal(page.data.arrivalSelected,false);
  assert.equal(page.data.supplementForm.name,'林小鹿');
});

test('服务端拒绝过期到场时保留表单并要求重新核对，网络超时不重复写入',async()=>{
  const {page,f}=await offlineForm();
  page.submitManualSupplement();
  let sent=0;
  f.api.registrationAPI.createManualSupplementWithArrival=async()=>{sent++;throw {code:-1,originalError:{businessCode:4003}}};
  await page.doSubmitManualSupplement();
  assert.equal(sent,1);
  assert.equal(page.data.arrivalSelected,false);
  assert.equal(page.data.supplementForm.name,'林小鹿');
  assert.match(page.data.arrivalError,/未保存/);
  await page.doSubmitManualSupplement();
  assert.equal(sent,1);
  page.submitManualSupplement();
  assert.equal(page.data.supplementReview.status,'未签到');
  f.api.registrationAPI.createManualSupplement=async()=>{sent++;throw {type:'timeout'}};
  await page.doSubmitManualSupplement();
  assert.equal(sent,2);
  assert.ok(!page.data.supplementReceipt);
  assert.ok(f.calls.some(([key,v])=>key==='showModal' && v.title==='请先核对报名名单'));
});

test('确认期间切换账号不会写入，回到页面清空之前的报名资料',async()=>{
  const {page,f}=await offlineForm();
  page.submitManualSupplement();
  f.login('other');
  let sent=false;
  f.api.registrationAPI.createManualSupplementWithArrival=async()=>{sent=true};
  await page.doSubmitManualSupplement();
  page.onShow();
  assert.equal(sent,false);
  assert.equal(page.data.activity,null);
  assert.equal(page.data.supplementReview,null);
  assert.equal(page.data.supplementForm.mobile,'');
});

test('人工确认走独立接口，旧服务或签到窗口关闭时不重试、不切换为普通补录', async () => {
  const requests = [];
  const globals = {globalData:{apiBase:'https://example.invalid'}};
  let response;
  const wx = {
    getStorageSync:() => '', setStorageSync() {}, showLoading() {}, hideLoading() {},
    getNetworkType:options => options.success({networkType:'wifi'}),
    request:options => { requests.push(options); options.success(response); }
  };
  const env = { wx, console:{warn(){},error(){},log(){}}, setTimeout:(fn,ms) => setTimeout(fn,ms).unref() };
  const manager = { ...env, module:{exports:{}} };
  vm.runInNewContext(fs.readFileSync(path.resolve(root,'utils/request-manager.js'),'utf8'),manager);
  const context = { ...env, module:{exports:{}}, getApp:() => globals,
    require:key => key.endsWith('request-manager.js') ? manager.module.exports :
      key.endsWith('data-adapter.js') ? {transformRequest,transformResponse} : {} };
  vm.runInNewContext(fs.readFileSync(path.resolve(root,'utils/api.js'),'utf8'),context);
  const api = context.module.exports.registrationAPI;
  const registration = {name:'测试',mobile:'',groupId:null,customData:null};
  const arrivalTime = '2026-12-26T10:15:00';
  const submit = () => api.createManualSupplementWithArrival('weekly',registration,arrivalTime);
  response = {statusCode:404,data:{code:404}};
  await assert.rejects(submit(), err => err.originalError.statusCode === 404);
  response = {statusCode:500,data:{code:4003,message:'当前无法确认到场'}};
  await assert.rejects(submit(), err => err.originalError.businessCode === 4003);
  response = {statusCode:200,data:ok({registrationId:'manual',arrivalTime,late:true,approvedCount:7,checkedCount:5})};
  const {data} = await submit();
  assert.equal(data.checkedCount,5);
  assert.equal(data.registrationId,'manual');
  assert.equal(requests.length,3);
  for (const request of requests) {
    assert.match(request.url,/supplement\/manual-arrival$/);
    assert.deepEqual(JSON.parse(JSON.stringify(request.data)),{registration,arrivalTime});
  }
});

function locationPage() {
  const f = fixture();
  const page = f.load('pkg-biz/create/index');
  page.setCurrentStep(3);
  page.setData({ 'form.title':'周末活动' });
  const last = key => f.calls.filter(([name]) => name === key).at(-1)?.[1];
  function open() {
    page.chooseLocation();
    last('getSetting').success({authSetting:{}});
    last('requirePrivacyAuthorize').success();
    return last('chooseLocation');
  }
  return {...f, page, last, open};
}

test('拒绝定位后可以存草稿或去设置，绝不进入预设地点', () => {
  const { page, last, store } = locationPage();
  page.chooseLocation();
  last('getSetting').success({authSetting:{'scope.userLocation':false}});
  assert.equal(page.data.locationState, 'deny');
  page.locationSecondary();
  assert.equal(store['activity_drafts:v2:owner'][0].form.latitude, null);
  page.locationAction();
  last('openSetting').success({authSetting:{'scope.userLocation':true}});
  last('getSetting').success({authSetting:{}});
  last('requirePrivacyAuthorize').success();
  assert.ok(last('chooseLocation'));
  assert.equal(last('showActionSheet'), undefined);
  assert.equal(page.data.form.place, '');
});

test('未同意隐私指引不打开地图，查看指引后仍需主动选点', () => {
  const { page, last } = locationPage();
  page.chooseLocation();
  last('getSetting').success({authSetting:{}});
  last('requirePrivacyAuthorize').fail({});
  assert.equal(page.data.locationState, 'privacy');
  page.locationAction();
  assert.ok(last('openPrivacyContract'));
  assert.equal(last('chooseLocation'), undefined);
  assert.equal(page.data.form.longitude, null);
  assert.equal(page.validateCurrentStep(), false);
});

test('选址失败与取消保留旧地点，重新选择同步更新地址、坐标，日志不包含选址结果', async () => {
  const {page, last, open, messages} = locationPage();
  page.setData({mode:'edit', activityId:activity.id});
  await page.loadActivityForEdit(activity.id);
  const before = structuredClone(page.data.form);
  open().fail({errMsg:'chooseLocation:fail cancel'});
  assert.equal(page.data.locationState, 'edit');
  page.locationSecondary();
  assert.equal(page.data.locationState, '');
  open().fail({errMsg:'network unavailable'});
  assert.equal(page.data.locationState, 'error');
  assert.deepEqual(structuredClone(page.data.form), before);
  page.locationAction();
  last('getSetting').success({authSetting:{}});
  last('requirePrivacyAuthorize').success();
  last('chooseLocation').success({name:'示例集合点',address:'模拟街道88号',latitude:31.23456,longitude:121.34567});
  assert.equal(page.data.form.place, '示例集合点');
  assert.equal(page.data.form.address, '模拟街道88号');
  assert.equal(page.data.form.latitude,31.23456);
  assert.equal(page.data.form.longitude,121.34567);
  assert.equal(page.data.locationState,'done');
  assert.doesNotMatch(JSON.stringify(messages), /模拟街道|示例集合点|31\.23456|121\.34567/);
  page.locationAction();
  assert.equal(page.data.currentStep,4);
});

test('无效坐标不能通过步骤校验或绕过发布校验，复制及草稿切换也复核地点', async () => {
  const {page,open,calls} = locationPage();
  const bad = {name:'无效点',address:'模拟地点',latitude:0,longitude:0};
  for (const point of [bad, {...bad,latitude:91}, {...bad,latitude:12,longitude:' '},
    {...bad,latitude:31,longitude:120,address:''}]) {
    open().success(point);
    assert.equal(page.data.locationState,'error');
    assert.equal(page.data.form.latitude,null);
  }
  page.setData({'form.place':'旧地点','form.address':'原地址','form.needCheckin':true,mode:'copy',canPublish:true});
  assert.equal(page.validateCurrentStep(),false);
  await page.publish();
  assert.equal(calls.some(([k])=>k==='publish'),false);
  assert.equal(page.data.currentStep,3);
  page.onSwitch(eventInput({field:'needCheckin'},false));
  assert.equal(page.data.locationReady,true);
  page.saveDraft();
  page.loadDraft(page.data.currentDraftId);
  page.onSwitch(eventInput({field:'needCheckin'},true));
  assert.equal(page.data.locationReady,false);
});

test('换号或页面关闭后忽略未完成的选址回调', () => {
  for (const change of ['logout','unload']) {
    const {page, open, login} = locationPage();
    const request = open();
    if (change==='logout') login('other');
    else page.onUnload();
    request.success({name:'集合点',address:'旧账号地址',latitude:31,longitude:121});
    assert.equal(page.data.form.place,'');
  }
});

test('管理员改址不能把手工改写的地址与上次地图坐标混用', async () => {
  const f=fixture({...activity,needCheckin:true});
  f.api.administratorAPI={getAccess:async()=>ok({scoped:true,schedule:true})};
  const page=f.load('pages/management/activity-edit');
  await page.onLoad({id:activity.id,type:'schedule'});
  page.chooseLocation();
  const pick=f.calls.find(([k])=>k==='chooseLocation')[1];
  pick.success({name:'集合点',address:'东门外',latitude:30,longitude:122});
  assert.equal(page.changes().longitude,122);
  page.input(eventInput({field:'address'},'另一处'));
  assert.throws(()=>page.changes(),/地图选址/);
});
