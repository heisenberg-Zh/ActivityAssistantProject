package com.activityassistant.dto.request;

import jakarta.validation.constraints.*;
import java.time.LocalDateTime;

public record VerificationRequest(@NotBlank @Pattern(regexp = "out_of_range|unavailable") String issue,
                                  @NotBlank @Size(max = 120) String explanation) {
    public record Decision(@NotNull Boolean approve, LocalDateTime arrivalTime, @Size(max = 80) String reason) {}
}
