-- 在当前库为本场管理员保存单独授权。旧活动默认为空。
SET @grant_sql = IF(
    EXISTS(SELECT 1 FROM information_schema.columns
           WHERE table_schema = DATABASE() AND table_name = 'activities' AND column_name = 'management_grants'),
    'SELECT 1',
    'ALTER TABLE activities ADD COLUMN management_grants JSON NULL COMMENT ''本场管理员的操作授权'''
);
PREPARE add_management_grants FROM @grant_sql;
EXECUTE add_management_grants;
DEALLOCATE PREPARE add_management_grants;
