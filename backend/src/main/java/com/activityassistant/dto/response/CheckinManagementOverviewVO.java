package com.activityassistant.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;
import org.springframework.data.domain.Page;

import java.time.LocalDateTime;

/** 汇总活动签到情况及当前筛选下的报名人员名单。 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CheckinManagementOverviewVO {

    private String activityId;
    private String activityTitle;
    private String activityStatus;
    private LocalDateTime startTime;
    private LocalDateTime endTime;
    private Boolean needCheckin;
    private Boolean locationVerificationConfigured;
    private Integer checkinRadius;
    private Long approvedCount;
    private Long checkedCount;
    private Long uncheckedCount;
    private Long lateCount;
    private Long outOfRangeCount;
    private Long pendingCount;
    private Long manualCount;
    private Long manualLateCount;
    private Page<CheckinManagementParticipantVO> participants;
}
