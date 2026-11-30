package com.activityassistant.dto.response;

import lombok.Builder;
import lombok.Data;

@Data
@Builder
public class ParticipantFieldVO {
    private String id;
    private String label;
    private String value;
}
