package com.activityassistant.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.Data;

import java.util.List;

@Data
public class SaveActivityRecapRequest {
    @NotBlank
    @Size(max = 100)
    private String title;

    @Size(max = 2000)
    private String summary;

    @NotNull
    @Size(max = 10)
    private List<@NotBlank String> photoIds;
}
