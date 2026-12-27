-- V13 前只读核对。只返回场次与汇总，先在隔离副本核对执行耗时和结果。
SELECT DATABASE();
SHOW INDEX FROM checkins;
SHOW COLUMNS FROM checkins WHERE Field IN ('latitude', 'longitude', 'distance');

-- 对照旧版管理页（任意签到记录）与新版（有效签到且活动需要签到）。
WITH roster AS (
  SELECT r.activity_id, r.id, r.user_id, a.need_checkin, a.status AS event_status,
         r.checkin_status, COUNT(c.id) AS attempts,
         SUM(CASE WHEN c.is_valid = 1 THEN 1 ELSE 0 END) AS valid_rows,
         SUM(CASE WHEN c.is_valid = 0 THEN 1 ELSE 0 END) AS invalid_rows
    FROM registrations r
    JOIN activities a ON a.id = r.activity_id
    LEFT JOIN checkins c ON c.registration_id = r.id AND c.user_id = r.user_id AND c.activity_id = a.id
   WHERE r.status = 'approved' AND a.is_deleted = 0
   GROUP BY r.activity_id, r.id, r.user_id, a.need_checkin, a.status, r.checkin_status
)
SELECT activity_id, COUNT(*) AS approved, COUNT(DISTINCT user_id) AS distinct_members,
       SUM(attempts > 0) AS previous_arrivals,
       SUM(valid_rows > 0 AND need_checkin = 1 AND event_status IN ('published','ongoing','finished')) AS valid_arrivals,
       SUM(invalid_rows) AS invalid_attempts, SUM(valid_rows > 1) AS repeated_valid,
       SUM((checkin_status IN ('checked','late')) <> (valid_rows > 0)) AS inconsistent_registration
  FROM roster
 GROUP BY activity_id
HAVING approved <> distinct_members OR previous_arrivals <> valid_arrivals OR invalid_attempts > 0
    OR repeated_valid > 0 OR inconsistent_registration > 0;

-- 错配的签到记录不得计入当前报名。
SELECT c.activity_id, COUNT(*) AS unmatched
  FROM checkins c LEFT JOIN registrations r
    ON r.id = c.registration_id AND r.activity_id = c.activity_id AND r.user_id = c.user_id
 WHERE r.id IS NULL GROUP BY c.activity_id;
