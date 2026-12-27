package com.activityassistant.dto.request;

import jakarta.validation.constraints.NotNull;
import lombok.Data;

@Data
public class UpdateActivityRecapLikeRequest {
    @NotNull
    private Boolean liked;
}
