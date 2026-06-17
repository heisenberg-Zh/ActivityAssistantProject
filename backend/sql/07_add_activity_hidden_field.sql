-- 新增活动下架字段：系统管理员可将活动从普通用户侧隐藏
ALTER TABLE activities
    ADD COLUMN is_hidden BOOLEAN NOT NULL DEFAULT FALSE COMMENT '是否下架（系统管理员隐藏）' AFTER is_public;

CREATE INDEX idx_is_hidden ON activities (is_hidden);
