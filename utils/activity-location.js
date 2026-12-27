// 选址成功后一次返回地名、地址和坐标。取消或失败都不改写原表单。
function validPoint(point) {
  const number = value => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
  const { latitude, longitude } = point || {};
  return number(latitude) && number(longitude) &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 &&
    (+latitude !== 0 || +longitude !== 0);
}

function chooseActivityLocation(api, done) {
  function choose() {
    api.chooseLocation({
      success: result => {
        const address = String(result.address || '').trim();
        const place = String(result.name || '').trim() || address;
        if (!address || !validPoint(result)) return done('error');
        done('done', { place, address, latitude: +result.latitude, longitude: +result.longitude });
      },
      fail: err => {
        const message = String(err?.errMsg || '').toLowerCase();
        if (message.includes('privacy')) return done('privacy');
        if (message.includes('cancel')) return done('cancel');
        done(/auth|permission/.test(message) ? 'deny' : 'error');
      }
    });
  }
  function authorize() {
    if (!api.requirePrivacyAuthorize) return choose();
    api.requirePrivacyAuthorize({ success: choose, fail: () => done('privacy') });
  }
  api.getSetting({
    success: result => result.authSetting?.['scope.userLocation'] === false ? done('deny') : authorize(),
    fail: authorize
  });
}

module.exports = { validPoint, chooseActivityLocation };
