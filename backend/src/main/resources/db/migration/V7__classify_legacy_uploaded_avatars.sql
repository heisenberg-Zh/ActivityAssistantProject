-- 将历史上传头像的来源标记从 LEGACY 校准为 UPLOAD。
-- 仅修改来源元数据，不改头像 URL，不改头像升级提示状态。
-- 执行前先运行预览查询并核对记录；生产环境请先备份 users 表。
-- 本脚本由运维人工执行，不由应用启动时自动执行。

SELECT id, avatar, avatar_source
FROM users
WHERE avatar_source = 'LEGACY'
  AND avatar LIKE '%/uploads/avatars/%';

SELECT COUNT(*) AS candidate_count
FROM users
WHERE avatar_source = 'LEGACY'
  AND avatar LIKE '%/uploads/avatars/%';

UPDATE users
SET avatar_source = 'UPLOAD'
WHERE avatar_source = 'LEGACY'
  AND avatar LIKE '%/uploads/avatars/%';
