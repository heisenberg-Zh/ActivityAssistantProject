package com.activityassistant.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ActivityExportHistoryVO {

    private String id;
    private String startDate;
    private String endDate;
    private LocalDate effectiveEndDate;
    private String rangeText;
    private Integer activityCount;
    private Integer registrationCount;
    private List<ActivityExportHistoryActivityVO> activityList;
    private LocalDateTime exportedAt;
}
