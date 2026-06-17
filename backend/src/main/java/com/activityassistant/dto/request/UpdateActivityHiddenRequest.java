package com.activityassistant.dto.request;

import jakarta.validation.constraints.NotNull;
import lombok.Data;

/**
 * 系统管理员更新活动下架状态请求。
 */
@Data
public class UpdateActivityHiddenRequest {

    @NotNull(message = "下架状态不能为空")
    private Boolean hidden;
}
