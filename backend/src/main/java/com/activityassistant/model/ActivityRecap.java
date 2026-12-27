package com.activityassistant.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.LocalDateTime;

@Entity
@Table(name = "activity_recaps", indexes = {
        @Index(name = "uk_activity_recap_activity", columnList = "activity_id", unique = true),
        @Index(name = "uk_activity_recap_token", columnList = "share_token", unique = true)
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ActivityRecap {
    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "activity_id", nullable = false, length = 36, unique = true)
    private String activityId;

    @Column(name = "share_token", length = 64, unique = true)
    private String shareToken;

    @Column(nullable = false, length = 100)
    private String title;

    @Column(columnDefinition = "TEXT")
    private String summary;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "photo_ids", columnDefinition = "JSON", nullable = false)
    private String photoIds;

    @Column(nullable = false, length = 16)
    private String status;

    @Column(name = "created_by", nullable = false, length = 36)
    private String createdBy;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    @Column(name = "published_at")
    private LocalDateTime publishedAt;

    @jakarta.persistence.PrePersist
    protected void onCreate() {
        LocalDateTime now = LocalDateTime.now();
        if (createdAt == null) createdAt = now;
        if (updatedAt == null) updatedAt = now;
    }

    @jakarta.persistence.PreUpdate
    protected void onUpdate() {
        updatedAt = LocalDateTime.now();
    }
}
