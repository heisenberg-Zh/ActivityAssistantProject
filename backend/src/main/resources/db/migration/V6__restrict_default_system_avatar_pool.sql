-- 将仍保留 V4 哈希分配结果且编号为 011-064 的存量系统头像映射到 001-010。
-- V4、V5 已在生产执行；本文件是供运维备份、预览后手动执行的向前迁移，不要重跑或修改 V4/V5。
-- 只按 avatar_source 和 V4 原始哈希分配结果匹配，保留用户后来更换的头像。
-- 不修改 avatar_source 或 avatar_notice_pending。
--
-- 执行前先备份 users 表，并运行预览查询核对候选账号及新旧头像：
-- SELECT u.id,
--        u.avatar AS current_avatar,
--        CONCAT('avatar_', LPAD(MOD(CAST(CONV(SUBSTRING(SHA2(u.id, 256), 1, 8), 16, 10) AS UNSIGNED), 64) + 1, 3, '0'), '.jpg') AS v4_assigned_avatar,
--        CONCAT('https://hdjl-api.openlink.net.cn/system-avatars/avatar_', LPAD(MOD(CAST(CONV(SUBSTRING(SHA2(u.id, 256), 1, 8), 16, 10) AS UNSIGNED), 10) + 1, 3, '0'), '.jpg') AS new_avatar
-- FROM users u
-- WHERE u.avatar_source = 'SYSTEM'
--   AND MOD(CAST(CONV(SUBSTRING(SHA2(u.id, 256), 1, 8), 16, 10) AS UNSIGNED), 64) + 1 BETWEEN 11 AND 64
--   AND SUBSTRING_INDEX(TRIM(u.avatar), '/', -1) = CONCAT(
--       'avatar_', LPAD(MOD(CAST(CONV(SUBSTRING(SHA2(u.id, 256), 1, 8), 16, 10) AS UNSIGNED), 64) + 1, 3, '0'), '.jpg'
--   );

UPDATE users AS u
SET avatar = CONCAT(
        'https://hdjl-api.openlink.net.cn/system-avatars/avatar_',
        LPAD(MOD(CAST(CONV(SUBSTRING(SHA2(u.id, 256), 1, 8), 16, 10) AS UNSIGNED), 10) + 1, 3, '0'),
        '.jpg'
    )
WHERE u.avatar_source = 'SYSTEM'
  AND MOD(CAST(CONV(SUBSTRING(SHA2(u.id, 256), 1, 8), 16, 10) AS UNSIGNED), 64) + 1 BETWEEN 11 AND 64
  AND SUBSTRING_INDEX(TRIM(u.avatar), '/', -1) = CONCAT(
      'avatar_', LPAD(MOD(CAST(CONV(SUBSTRING(SHA2(u.id, 256), 1, 8), 16, 10) AS UNSIGNED), 64) + 1, 3, '0'), '.jpg'
  );
