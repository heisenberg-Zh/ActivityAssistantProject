-- 活动记录图片：每个活动共享最多10张；记录仅允许活动相关人员查看。
USE activity_assistant;

CREATE TABLE IF NOT EXISTS activity_photos (
    id VARCHAR(36) PRIMARY KEY COMMENT '图片记录ID',
    activity_id VARCHAR(36) NOT NULL COMMENT '活动ID',
    image_url VARCHAR(1000) NOT NULL COMMENT '受权限保护的活动记录图片接口地址',
    storage_key VARCHAR(300) NOT NULL COMMENT '私有存储相对路径',
    uploader_id VARCHAR(36) NOT NULL COMMENT '上传用户ID',
    file_size BIGINT NOT NULL COMMENT '文件字节数，最大1MB',
    width INT NOT NULL COMMENT '图片宽度',
    height INT NOT NULL COMMENT '图片高度',
    media_type VARCHAR(32) NOT NULL COMMENT '经服务端校验的图片类型',
    is_deleted TINYINT(1) NOT NULL DEFAULT 0 COMMENT '软删除标记',
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '上传时间',
    deleted_at DATETIME(6) NULL COMMENT '删除时间',
    INDEX idx_activity_photos_activity_created (activity_id, is_deleted, created_at),
    INDEX idx_activity_photos_uploader (uploader_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='活动现场记录图片';
