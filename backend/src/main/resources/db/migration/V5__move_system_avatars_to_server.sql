-- 将 V4 迁移后存储在小程序包内路径的系统头像改为服务器 HTTPS 静态资源。
-- 执行前备份 users 表，并先预览候选记录；重复执行不会改写已迁移的绝对 URL。
-- SELECT id, avatar, avatar_source FROM users
-- WHERE avatar REGEXP '^(/images)?/system-avatars/avatar_(00[1-9]|0[1-5][0-9]|06[0-4])\\.jpg$';
UPDATE users
SET avatar = CONCAT(
        'https://hdjl-api.openlink.net.cn',
        REPLACE(avatar, '/images/system-avatars/', '/system-avatars/')
    )
WHERE avatar REGEXP '^(/images)?/system-avatars/avatar_(00[1-9]|0[1-5][0-9]|06[0-4])\\.jpg$';
