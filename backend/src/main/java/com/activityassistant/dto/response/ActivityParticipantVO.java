package com.activityassistant.dto.response;

import lombok.Builder;
import lombok.Data;

import java.time.LocalDateTime;
import java.util.List;

@Data
@Builder
public class ActivityParticipantVO {
    private String id;
    private String name;
    private String avatar;
    private String groupId;
    private LocalDateTime registeredAt;
    private List<ParticipantFieldVO> visibleFields;
}
