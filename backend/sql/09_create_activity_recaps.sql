-- 活动回顾增量迁移。生产部署前请先备份数据库，再执行本文件一次。
USE activity_assistant;

CREATE TABLE IF NOT EXISTS activity_recaps (
    id VARCHAR(36) PRIMARY KEY COMMENT '活动回顾ID',
    activity_id VARCHAR(36) NOT NULL COMMENT '活动ID，每个活动至多一份回顾',
    share_token VARCHAR(64) NULL COMMENT '发布时生成的随机分享token，停止分享时清空',
    title VARCHAR(100) NOT NULL COMMENT '回顾标题',
    summary TEXT NULL COMMENT '回顾说明',
    photo_ids JSON NOT NULL COMMENT '引用的活动记录照片ID，最多10张',
    status VARCHAR(16) NOT NULL DEFAULT 'DRAFT' COMMENT 'DRAFT/PUBLISHED/STOPPED',
    created_by VARCHAR(36) NOT NULL COMMENT '首次创建者',
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    published_at DATETIME(6) NULL COMMENT '最近发布时间',
    UNIQUE KEY uk_activity_recap_activity (activity_id),
    UNIQUE KEY uk_activity_recap_token (share_token),
    KEY idx_activity_recap_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='活动精选回顾';

CREATE TABLE IF NOT EXISTS activity_recap_likes (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    recap_id VARCHAR(36) NOT NULL COMMENT '活动回顾ID',
    user_id VARCHAR(36) NOT NULL COMMENT '点赞用户ID',
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY uk_recap_like_user (recap_id, user_id),
    KEY idx_recap_likes_recap (recap_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='活动回顾点赞';

SHOW CREATE TABLE activity_recaps;
SHOW CREATE TABLE activity_recap_likes;
