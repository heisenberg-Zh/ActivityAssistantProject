package com.activityassistant.dto.request;

import jakarta.validation.constraints.NotBlank;
import lombok.Data;

/**
 * 系统管理员物理删除活动请求。
 */
@Data
public class PhysicalDeleteActivityRequest {

    @NotBlank(message = "确认标题不能为空")
    private String confirmTitle;
}
