package com.activityassistant.dto.request;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;

import java.time.LocalDateTime;

/** 仅手动补录并确认到场使用。补录码和普通补录不接受到场授权。 */
public record ManualArrivalRequest(
        @Valid @NotNull SupplementRegistrationRequest registration,
        @NotNull LocalDateTime arrivalTime) {}
