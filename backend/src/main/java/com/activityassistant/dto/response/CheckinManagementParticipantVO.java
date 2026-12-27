package com.activityassistant.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDateTime;
import java.util.List;

/** 签到管理页必要字段；不返回用户精确坐标。 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CheckinManagementParticipantVO {

    private String registrationId;
    private String userId;
    private String registrationName;
    private List<ParticipantFieldVO> visibleFields;
    private String userNickname;
    private String userAvatar;
    private LocalDateTime checkinTime;
    private Boolean isLate;
    private Boolean isValid;
    private Integer distance;
    private VerificationVO verification;
}
