package com.activityassistant.dto.response;

import lombok.Builder;
import lombok.Data;

import java.util.List;

@Data
@Builder
public class ActivityPhotoListVO {
    private List<ActivityPhotoVO> photos;
    private int count;
    private int limit;
    private boolean canManage;
}
