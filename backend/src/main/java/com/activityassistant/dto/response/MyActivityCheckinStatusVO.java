package com.activityassistant.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;

/** 当前用户在指定活动中的签到状态，不包含其他参与者数据。 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class MyActivityCheckinStatusVO {

    private String activityId;
    private String registrationId;
    private boolean hasApprovedRegistration;
    private boolean checked;
    private LocalDateTime checkinTime;
    private Boolean isLate;
    private Boolean isValid;
    private Integer distance;
    private VerificationVO verification;
    private LocalDateTime serverTime;
    private boolean canCheckin;
}
