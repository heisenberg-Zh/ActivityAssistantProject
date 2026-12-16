package com.activityassistant.dto.response;

import lombok.Builder;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@Builder
public class ActivityPhotoVO {
    private String id;
    private String activityId;
    private String imageUrl;
    private String uploaderId;
    private String uploaderName;
    private long fileSize;
    private int width;
    private int height;
    private String mediaType;
    private LocalDateTime createdAt;
}
