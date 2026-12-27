-- MySQL 8.0。只读，需先选定待检查库。先在隔离副本演练，再按原发布流程核对。
-- 不读取成员、口令、活动或反馈内容。权限不足也会导致元数据不可见。
SELECT DATABASE() AS checked_schema, VERSION() AS mysql_version;

-- 第一步。列出缺表或缺列。升级前可能列出 V10 至 V13 的预期差异，升级后应为空。
-- 清单依据项目 SQL 和实体，覆盖 15 张表。缺表只列一行。
WITH expected AS (
    SELECT 'activities' AS tbl, JSON_ARRAY('actual_publish_time', 'address', 'administrators', 'blacklist', 'checkin_radius', 'created_at', 'custom_fields', 'desc', 'description', 'description_fields', 'end_time', 'fee', 'fee_type', 'groups', 'has_groups', 'id', 'image', 'is_deleted', 'is_hidden', 'is_public', 'is_recurring', 'joined', 'latitude', 'longitude', 'management_grants', 'min_participants', 'need_checkin', 'need_review', 'notify_users', 'organizer_id', 'organizer_phone', 'organizer_wechat', 'place', 'recurring_config', 'recurring_group_id', 'register_deadline', 'requirements', 'scheduled_publish_time', 'series_id', 'share_token', 'source_activity_id', 'start_time', 'status', 'title', 'total', 'type', 'updated_at', 'whitelist') AS fields
    UNION ALL
    SELECT 'activity_export_histories' AS tbl, JSON_ARRAY('activity_count', 'activity_snapshot', 'effective_end_date', 'end_date', 'exported_at', 'id', 'range_text', 'registration_count', 'start_date', 'user_id') AS fields
    UNION ALL
    SELECT 'activity_photos' AS tbl, JSON_ARRAY('activity_id', 'created_at', 'deleted_at', 'file_size', 'height', 'id', 'image_url', 'is_deleted', 'media_type', 'storage_key', 'uploader_id', 'width') AS fields
    UNION ALL
    SELECT 'activity_recap_likes' AS tbl, JSON_ARRAY('created_at', 'id', 'recap_id', 'user_id') AS fields
    UNION ALL
    SELECT 'activity_recaps' AS tbl, JSON_ARRAY('activity_id', 'created_at', 'created_by', 'id', 'photo_ids', 'published_at', 'share_token', 'status', 'summary', 'title', 'updated_at') AS fields
    UNION ALL
    SELECT 'checkin_verifications' AS tbl, JSON_ARRAY('activity_id', 'arrival_time', 'checkin_id', 'explanation', 'issue', 'reason', 'registration_id', 'requested_at', 'reviewed_at', 'reviewed_by', 'sequence_id', 'status', 'user_id') AS fields
    UNION ALL
    SELECT 'checkins' AS tbl, JSON_ARRAY('activity_id', 'address', 'checkin_time', 'distance', 'id', 'is_late', 'is_valid', 'latitude', 'longitude', 'note', 'registration_id', 'user_id') AS fields
    UNION ALL
    SELECT 'favorites' AS tbl, JSON_ARRAY('activity_id', 'created_at', 'id', 'user_id') AS fields
    UNION ALL
    SELECT 'feedbacks' AS tbl, JSON_ARRAY('contact_info', 'content', 'created_at', 'handled_at', 'handled_by', 'id', 'note', 'status', 'type', 'updated_at', 'user_id') AS fields
    UNION ALL
    SELECT 'messages' AS tbl, JSON_ARRAY('activity_id', 'content', 'created_at', 'id', 'is_read', 'title', 'type', 'user_id') AS fields
    UNION ALL
    SELECT 'registrations' AS tbl, JSON_ARRAY('activity_id', 'approved_at', 'checkin_status', 'checkin_time', 'custom_data', 'group_id', 'id', 'mobile', 'name', 'registered_at', 'status', 'user_id') AS fields
    UNION ALL
    SELECT 'reviews' AS tbl, JSON_ARRAY('activity_id', 'content', 'created_at', 'delete_reason', 'deleted_at', 'deleted_by', 'id', 'is_deleted', 'rating', 'updated_at', 'user_avatar', 'user_id', 'user_name') AS fields
    UNION ALL
    SELECT 'sequence_generator' AS tbl, JSON_ARRAY('business_type', 'created_at', 'current_value', 'date_key', 'id', 'updated_at') AS fields
    UNION ALL
    SELECT 'system_settings' AS tbl, JSON_ARRAY('setting_key', 'setting_value', 'updated_at') AS fields
    UNION ALL
    SELECT 'users' AS tbl, JSON_ARRAY('avatar', 'avatar_notice_pending', 'avatar_source', 'created_at', 'id', 'mobile', 'nickname', 'open_id', 'role', 'union_id', 'updated_at') AS fields
)
SELECT e.tbl AS table_name,
       IF(t.table_name IS NULL, 'TABLE_MISSING', 'COLUMN_MISSING') AS problem,
       IF(t.table_name IS NULL, NULL, j.col) AS missing_column
FROM expected e
JOIN JSON_TABLE(e.fields, '$[*]' COLUMNS (pos FOR ORDINALITY, col VARCHAR(64) PATH '$')) AS j ON TRUE
LEFT JOIN information_schema.tables t ON t.table_schema = DATABASE() AND t.table_name = e.tbl
LEFT JOIN information_schema.columns c ON c.table_schema = DATABASE() AND c.table_name = e.tbl AND c.column_name = j.col
WHERE c.column_name IS NULL AND (t.table_name IS NOT NULL OR j.pos = 1)
ORDER BY e.tbl, j.col;

-- 第二步。检查可空 JSON 列、人工确认所需的可空位置字段、版本表的关键结构。
-- 只报告已存在但不符合条件的列。完整类型校验还需使用服务端 validate。
SELECT table_name, column_name, column_type, is_nullable, extra
FROM information_schema.columns
WHERE table_schema = DATABASE() AND (
    (table_name = 'activities' AND column_name IN ('description_fields','management_grants')
        AND (data_type <> 'json' OR is_nullable <> 'YES'))
 OR (table_name = 'checkins' AND column_name IN ('latitude','longitude','distance') AND is_nullable <> 'YES')
 OR (table_name = 'checkin_verifications' AND column_name = 'sequence_id'
        AND (data_type <> 'bigint' OR extra NOT LIKE '%auto_increment%' OR column_key <> 'PRI'))
 OR (table_name = 'activity_recaps' AND column_name = 'photo_ids' AND data_type <> 'json')
 OR (table_name = 'activity_recaps' AND column_name = 'share_token' AND is_nullable <> 'YES')
);

-- 第三步。核心写入表应支持事务和行锁，非 InnoDB 表须单独核对。
SELECT table_name, engine FROM information_schema.tables
WHERE table_schema = DATABASE() AND table_name IN
 ('activities','registrations','checkins','checkin_verifications','activity_recaps','activity_recap_likes','sequence_generator')
 AND COALESCE(engine,'') <> 'InnoDB';

-- 第四步。人工核对索引，多行属于正常现象。签到需要 registration_id 前导索引，
-- 不能有阻止同一报名先失败后成功的唯一约束。核对申请、回顾及点赞表的索引与版本脚本一致。
SELECT table_name, index_name, non_unique,
       GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ',') AS index_columns
FROM information_schema.statistics
WHERE table_schema = DATABASE() AND table_name IN
 ('registrations','checkins','checkin_verifications','activity_recaps','activity_recap_likes','sequence_generator')
GROUP BY table_name,index_name,non_unique
ORDER BY table_name,index_name;
