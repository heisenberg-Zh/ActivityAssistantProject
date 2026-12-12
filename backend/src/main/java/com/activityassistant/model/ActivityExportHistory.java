package com.activityassistant.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.UUID;

@Entity
@Table(name = "activity_export_histories")
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ActivityExportHistory {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "user_id", nullable = false, length = 36)
    private String userId;

    @Column(name = "start_date")
    private LocalDate startDate;

    @Column(name = "end_date")
    private LocalDate endDate;

    @Column(name = "effective_end_date", nullable = false)
    private LocalDate effectiveEndDate;

    @Column(name = "range_text", nullable = false, length = 100)
    private String rangeText;

    @Column(name = "activity_count", nullable = false)
    private Integer activityCount;

    @Column(name = "registration_count", nullable = false)
    private Integer registrationCount;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "activity_snapshot", nullable = false, columnDefinition = "JSON")
    private String activitySnapshotJson;

    @Column(name = "exported_at", nullable = false, updatable = false, columnDefinition = "DATETIME(6)")
    private LocalDateTime exportedAt;

    @PrePersist
    protected void onCreate() {
        if (id == null || id.isBlank()) {
            id = UUID.randomUUID().toString();
        }
        if (exportedAt == null) {
            exportedAt = LocalDateTime.now(java.time.ZoneId.of("Asia/Shanghai"));
        }
    }
}
