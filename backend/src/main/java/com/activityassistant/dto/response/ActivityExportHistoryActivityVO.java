package com.activityassistant.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.LocalDate;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ActivityExportHistoryActivityVO {

    private String activityId;
    private String title;
    private LocalDate activityDate;
    private Integer registrationCount;
}
