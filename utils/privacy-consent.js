// 启动与登录共用版本和判断条件。正文更新时同步调整这里的日期。
const KEY = 'privacyConsent';
const AGREEMENT_VERSION = '2026-12-13';
const POLICY_VERSION = '2026-12-26';

function hasCurrentPrivacyConsent(storage) {
  try {
    const stored = storage.getStorageSync(KEY);
    const consent = typeof stored === 'string' ? JSON.parse(stored) : stored;
    return consent?.accepted === true &&
      consent.agreementVersion === AGREEMENT_VERSION &&
      consent.policyVersion === POLICY_VERSION;
  } catch (err) {
    return false;
  }
}

function setPrivacyConsent(storage, accepted) {
  if (!accepted) {
    storage.removeStorageSync(KEY);
    return;
  }
  storage.setStorageSync(KEY, {
    accepted: true,
    agreementVersion: AGREEMENT_VERSION,
    policyVersion: POLICY_VERSION,
    acceptedAt: new Date().toISOString()
  });
}

module.exports = { hasCurrentPrivacyConsent, setPrivacyConsent };
