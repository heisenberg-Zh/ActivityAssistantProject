const { stamp, local } = require('../../utils/attendance.js');
const day = 86400000;
const week = day * 7;
const weekday = date => '周' + '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()];

function planCopy(form, now = Date.now(), selectedDate) {
  if (!form?.startDate) return null;
  const { startDate, startTime = '09:00', endDate, endTime, registerDeadlineDate, registerDeadlineTime } = form;
  const start = stamp(startDate + 'T' + startTime);
  const deadline = stamp((registerDeadlineDate || startDate) + 'T' + (registerDeadlineTime || startTime));
  if (!Number.isFinite(start) || !Number.isFinite(deadline)) return null;

  // 按整周移动，开始和报名截止两者中较早的时间也必须严格晚于现在。
  const periods = Math.floor((now - Math.min(start, deadline)) / week) + 1;
  const offset = selectedDate ? stamp(selectedDate + 'T' + startTime) - start : periods * week;
  if (!Number.isFinite(offset)) return null;
  const shift = date => local(stamp((date || startDate) + 'T00:00') + offset).slice(0, 10);
  const adjustedForm = {
    startDate: shift(startDate), startTime, endDate: shift(endDate), endTime,
    registerDeadlineDate: shift(registerDeadlineDate), registerDeadlineTime: registerDeadlineTime || startTime
  };
  const label = (date, time) => date + ' ' + weekday(date) + ' ' + (time || '');
  return {
    originalForm: { startDate, endDate, registerDeadlineDate },
    adjustedForm,
    weekday: weekday(startDate),
    expired: Math.min(start, deadline) + offset <= now,
    skipped: start + offset - week > now && deadline + offset - week <= now,
    preview: {
      newStart: label(adjustedForm.startDate, startTime),
      newEnd: label(adjustedForm.endDate, endTime),
      newDeadline: label(adjustedForm.registerDeadlineDate, adjustedForm.registerDeadlineTime)
    }
  };
}

// 一次扫描原文中的日期及相邻星期，避免新日期再次命中另一条顺延规则。
const weekdayToken = '(?:星期|周|礼拜)[一二三四五六日天]';
const dateToken = new RegExp(
  '(' + weekdayToken + '[）)]?[ \\t]*[（(]?[ \\t]*)?' +
  '(\\d{8}|(?:\\d{4}年)?\\d{1,2}月\\d{1,2}[日号]|(?:\\d{4}[-./])?\\d{1,2}[-./]\\d{1,2})' +
  '([ \\t]*[（(]?[ \\t]*' + weekdayToken + ')?', 'g'
);
const dateKeys = ['startDate', 'endDate', 'registerDeadlineDate'];

function isProtected(text, offset, token) {
  const before = text.slice(Math.max(0, offset - 32), offset);
  const after = text.slice(offset + token.length, offset + token.length + 12);
  // 不拆分更长的数字、活动 ID、订单号、电话、链接或金额。
  if (/[A-Za-z0-9_#￥¥$]$/.test(before) || /(?:https?:\/\/|www\.)\S*$/i.test(before)) return true;
  if (/(?:编号|订单号?|单号|账号|帐号|电话|手机|微信号?|证件号|身份证|流水号|验证码|密码|ID|No\.)[\s:：#_-]*$/i.test(before)) return true;
  if (!/[日号]$/.test(token) && /^[\dA-Za-z_]/.test(after)) return true;
  if (/^\s*(?:元|块钱?|万元|人民币|美元|%|折)/.test(after)) return true;
  if (/^\d{1,2}[-./]/.test(token)) {
    if (/\d[-./]$/.test(before) || /^[-./]\d/.test(after)) return true;
    if (/(?:金额|价格|费用|收费|报名费|场地费|每人|人均|单价|余额|合计|比例|人数|版本)[\s:：=]*$/.test(before)) return true;
  }
  return false;
}

function dateParts(token) {
  if (/^\d{8}$/.test(token)) return [token.slice(0, 4), token.slice(4, 6), token.slice(6)];
  const parts = token.match(/\d+/g);
  return parts.length === 3 ? parts : ['', parts[0], parts[1]];
}

function formatLike(token, parts, target) {
  if (/^\d{8}$/.test(token)) return target.replace(/-/g, '');
  const [year, month, day] = target.split('-');
  const [y, m, d] = parts;
  const chinese = token.includes('月');
  const pad = (old, next) => (chinese ? old.startsWith('0') : old.length === 2) ? next : String(Number(next));
  const sep = chinese ? '年' : token.match(/[-./]/)[0];
  return (y ? year + sep : '') + pad(m, month) + (chinese ? '月' : sep) + pad(d, day) +
    (chinese ? token.slice(-1) : '');
}

// 手动改期时同一天的开始、结束、截止时间可能分开，优先按明确的上下文匹配。
function resolveDate(parts, dates, before, after) {
  const [year, month, day] = parts;
  const matches = dates.filter(({ from }) => (!year || from.slice(0, 4) === year) &&
    Number(from.slice(5, 7)) === Number(month) && Number(from.slice(8)) === Number(day));
  if (!matches.length) return null;
  if (matches.every(item => item.to === matches[0].to)) return matches[0];
  const deadline = /截止[时间日期为至：:\s]*$/.test(before) || /^[\s\d:：]*(?:前报名|前完成报名|截止)/.test(after);
  const end = /(?:结束|返回)[时间日期为：:\s]*$/.test(before) || /^[\s\d:：]*(?:结束|返回)/.test(after);
  const key = deadline ? 'registerDeadlineDate' : end ? 'endDate' : 'startDate';
  return matches.find(item => item.key === key);
}

function syncCopyTextDates(payload, originalForm, adjustedForm) {
  const dates = dateKeys.map(key => ({ key, from: originalForm[key], to: adjustedForm[key] }))
    .filter(item => item.from && item.to);
  let count = 0;
  function replace(text) {
    if (typeof text !== 'string' || !text) return text;
    return text.replace(dateToken, (whole, prefix, token, suffix, offset) => {
      if (isProtected(text, offset + (prefix || '').length, token)) return whole;
      const parts = dateParts(token);
      const pair = resolveDate(parts, dates, text.slice(0, offset), text.slice(offset + whole.length));
      if (!pair || pair.from === pair.to) return whole;
      const syncWeekday = label => (label || '').replace(/[一二三四五六日天]/, old => {
        const day = old === '天' ? '日' : old;
        return day === weekday(pair.from).slice(-1) && day !== weekday(pair.to).slice(-1)
          ? weekday(pair.to).slice(-1) : old;
      });
      const next = syncWeekday(prefix) + formatLike(token, parts, pair.to) + syncWeekday(suffix);
      if (next !== whole) count++;
      return next;
    });
  }
  function update(item, keys) {
    const copy = { ...item };
    keys.forEach(key => {
      if (typeof copy[key] === 'string') copy[key] = replace(copy[key]);
    });
    return copy;
  }
  const fields = list => (list || []).map(field => update(field, ['value']));
  const form = update(payload.form, ['title', 'desc', 'requirements', 'description']);
  const descriptionFields = fields(payload.descriptionFields);
  const groups = (payload.groups || []).map(group => ({
    ...update(group, ['name', 'requirements', 'description']),
    descriptionFields: fields(group.descriptionFields)
  }));
  return { changes: { form, descriptionFields, groups }, count };
}

module.exports = { planCopy, syncCopyTextDates };
