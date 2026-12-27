package com.activityassistant.dto.response;

import lombok.Builder;
import lombok.Data;

import java.time.LocalDateTime;
import java.util.List;

@Data
@Builder
public class ActivityRecapVO {
    private String activityId;
    private String activityTitle;
    private String title;
    private String summary;
    private String status;
    private String shareToken;
    private LocalDateTime activityStartTime;
    private LocalDateTime activityEndTime;
    private LocalDateTime publishedAt;
    private int likeCount;
    private boolean liked;
    private boolean canManage;
    private List<ActivityRecapPhotoVO> photos;
}
