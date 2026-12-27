-- 当前库新增可空活动级说明，已有说明、分组和报名记录保持原样。
SET @add_description_fields = IF(
  EXISTS(SELECT 1 FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = 'activities' AND column_name = 'description_fields'),
  'SELECT 1',
  'ALTER TABLE activities ADD COLUMN description_fields JSON NULL COMMENT ''活动级自定义报名说明'''
);
PREPARE add_description_fields_stmt FROM @add_description_fields;
EXECUTE add_description_fields_stmt;
DEALLOCATE PREPARE add_description_fields_stmt;
