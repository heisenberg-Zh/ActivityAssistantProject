package com.activityassistant.dto.response;

import lombok.Builder;
import lombok.Data;

@Data
@Builder
public class ActivityRecapPhotoVO {
    private String id;
    private String imageUrl;
    private String mediaType;
}
