-- 系统头像升级：新增头像来源和一次性升级提示字段。
-- 生产环境 ddl-auto=validate，本文件由运维在备份数据库后手动执行。
ALTER TABLE users
    ADD COLUMN avatar_source VARCHAR(20) NOT NULL DEFAULT 'LEGACY' COMMENT '头像来源：SYSTEM/WECHAT/UPLOAD/CUSTOM/LEGACY',
    ADD COLUMN avatar_notice_pending BOOLEAN NOT NULL DEFAULT FALSE COMMENT '是否待展示头像升级提示';

-- 只迁移代码确认的旧默认头像。其他有效头像和来源不明头像保持原样。
-- 使用用户ID的 SHA-256 前缀做稳定分配；脚本重复执行不会重分配已迁移用户。
-- 执行前先单独运行以下预览语句，核对候选数量和头像值并备份 users 表：
-- SELECT id, avatar FROM users
-- WHERE avatar IS NULL OR TRIM(avatar) = ''
--    OR LOWER(TRIM(avatar)) IN ('/default_avatar.png', '/activityassistant_avatar_01.png');
UPDATE users
SET avatar = CONCAT(
        '/images/system-avatars/avatar_',
        LPAD(MOD(CAST(CONV(SUBSTRING(SHA2(id, 256), 1, 8), 16, 10) AS UNSIGNED), 64) + 1, 3, '0'),
        '.jpg'
    ),
    avatar_source = 'SYSTEM',
    avatar_notice_pending = TRUE
WHERE avatar_source = 'LEGACY'
  AND (
      avatar IS NULL
      OR TRIM(avatar) = ''
      OR LOWER(TRIM(avatar)) IN ('/default_avatar.png', '/activityassistant_avatar_01.png')
  );
