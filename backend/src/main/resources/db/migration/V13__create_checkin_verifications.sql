-- 独立保存申请和处理记录。原签到表不变，历史定位失败记录不覆盖。
CREATE TABLE IF NOT EXISTS checkin_verifications (
    sequence_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    activity_id VARCHAR(36) NOT NULL,
    registration_id VARCHAR(36) NOT NULL,
    user_id VARCHAR(36) NOT NULL,
    issue VARCHAR(24) NOT NULL,
    explanation VARCHAR(120) NOT NULL,
    requested_at DATETIME NOT NULL,
    status VARCHAR(16) NOT NULL,
    reviewed_by VARCHAR(36),
    reviewed_at DATETIME,
    reason VARCHAR(80),
    arrival_time DATETIME,
    checkin_id VARCHAR(36),
    INDEX idx_verification_roster (registration_id, status, sequence_id),
    INDEX idx_verification_activity (activity_id, status, reviewed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='签到现场核实记录';
