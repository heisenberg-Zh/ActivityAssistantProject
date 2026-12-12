-- 活动数据导出历史增量迁移。生产环境 ddl-auto=validate，需由运维在备份后手动执行。
USE activity_assistant;

CREATE TABLE IF NOT EXISTS activity_export_histories (
    id VARCHAR(36) PRIMARY KEY COMMENT '导出记录ID',
    user_id VARCHAR(36) NOT NULL COMMENT '导出人ID',
    start_date DATE COMMENT '用户选择的起始日期',
    end_date DATE COMMENT '用户选择的截至日期',
    effective_end_date DATE NOT NULL COMMENT '本次导出的实际截至日期，用于续导',
    range_text VARCHAR(100) NOT NULL COMMENT '导出范围展示文本',
    activity_count INT NOT NULL DEFAULT 0 COMMENT '活动数量',
    registration_count INT NOT NULL DEFAULT 0 COMMENT '已通过报名记录数量',
    activity_snapshot JSON NOT NULL COMMENT '活动清单快照，不含报名人员明细',
    exported_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '导出生成时间',
    INDEX idx_export_user_time (user_id, exported_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='活动数据导出历史';
