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

import java.time.LocalDateTime;

@Entity
@Table(name = "activity_photos", indexes = {
        @Index(name = "idx_activity_photos_activity_created", columnList = "activity_id, is_deleted, created_at")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ActivityPhoto {

    @Id
    @Column(name = "id", length = 36)
    private String id;

    @Column(name = "activity_id", nullable = false, length = 36)
    private String activityId;

    @Column(name = "image_url", nullable = false, length = 1000)
    private String imageUrl;

    @Column(name = "storage_key", nullable = false, length = 300)
    private String storageKey;

    @Column(name = "uploader_id", nullable = false, length = 36)
    private String uploaderId;

    @Column(name = "file_size", nullable = false)
    private long fileSize;

    @Column(name = "width", nullable = false)
    private int width;

    @Column(name = "height", nullable = false)
    private int height;

    @Column(name = "media_type", nullable = false, length = 32)
    private String mediaType;

    @Column(name = "is_deleted", nullable = false)
    @Builder.Default
    private boolean deleted = false;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @Column(name = "deleted_at")
    private LocalDateTime deletedAt;

    @jakarta.persistence.PrePersist
    protected void onCreate() {
        if (createdAt == null) createdAt = LocalDateTime.now();
    }
}
