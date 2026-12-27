package com.activityassistant.model;

import jakarta.persistence.*;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.LocalDateTime;

/**
 * 报名实体类
 *
 * @author Claude
 * @since 2025-11-11
 */
@Entity
@org.hibernate.annotations.DynamicUpdate
@Table(name = "registrations")
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class Registration {

    /**
     * 报名ID（UUID）
     */
    @Id
    @Column(name = "id", length = 36)
    private String id;

    /**
     * 活动ID
     */
    @Column(name = "activity_id", nullable = false, length = 36)
    private String activityId;

    /**
     * 分组ID（如果活动有分组）
     */
    @Column(name = "group_id", length = 50)
    private String groupId;

    /**
     * 用户ID
     */
    @Column(name = "user_id", nullable = false, length = 36)
    private String userId;

    /**
     * 报名姓名
     */
    @Column(name = "name", nullable = false, length = 100)
    private String name;

    /**
     * 联系电话
     */
    @Column(name = "mobile", length = 20)
    private String mobile;

    /**
     * 自定义字段值（JSON）
     */
    @Column(name = "custom_data", columnDefinition = "JSON")
    @JdbcTypeCode(SqlTypes.JSON)
    private String customData;

    /**
     * 报名状态：pending/approved/rejected/cancelled
     */
    @Column(name = "status", nullable = false, length = 20)
    @Builder.Default
    private String status = "pending";

    /**
     * 报名时间
     */
    @Column(name = "registered_at", nullable = false)
    private LocalDateTime registeredAt;

    /**
     * 审核通过时间
     */
    @Column(name = "approved_at")
    private LocalDateTime approvedAt;

    /**
     * 签到状态：pending/checked/late
     */
    @Column(name = "checkin_status", nullable = false, length = 20)
    @Builder.Default
    private String checkinStatus = "pending";

    /**
     * 签到时间
     */
    @Column(name = "checkin_time")
    private LocalDateTime checkinTime;

    // 旧版即使定位无效也可能写入 checked。只读投影不回写历史状态。
    @org.hibernate.annotations.Formula("""
        (select min(c.checkin_time) from checkins c where c.registration_id = id
         and c.user_id = user_id and c.activity_id = activity_id and c.is_valid = true)
        """)
    private LocalDateTime effectiveTime;

    @org.hibernate.annotations.Formula("""
        (select case when c.is_late then 'late' else 'checked' end from checkins c
         where c.registration_id = id and c.user_id = user_id and c.activity_id = activity_id and c.is_valid = true
         order by c.checkin_time, c.id limit 1)
        """)
    private String effectiveStatus;

    // 详情摘要与导出只读取结果，现场说明保留在独立的核实接口中。
    @org.hibernate.annotations.Formula("""
        (select v.status from checkin_verifications v where v.registration_id = id
         and v.user_id = user_id and v.activity_id = activity_id order by v.sequence_id desc limit 1)
        """)
    private String verificationStatus;

    public String attendanceStatus() {
        return "approved".equals(status) && effectiveTime != null ? effectiveStatus : "pending";
    }

    public LocalDateTime attendanceTime() {
        return "approved".equals(status) ? effectiveTime : null;
    }

    /**
     * 持久化之前自动设置报名时间
     */
    @PrePersist
    protected void onCreate() {
        this.registeredAt = LocalDateTime.now();
    }
}
