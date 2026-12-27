package com.activityassistant.controller;

import com.activityassistant.dto.request.VerificationRequest;
import com.activityassistant.dto.response.VerificationVO;
import com.activityassistant.dto.request.CreateCheckinRequest;
import com.activityassistant.dto.response.ApiResponse;
import com.activityassistant.dto.response.CheckinManagementOverviewVO;
import com.activityassistant.dto.response.CheckinVO;
import com.activityassistant.dto.response.MyActivityCheckinStatusVO;
import com.activityassistant.security.SecurityUtils;
import com.activityassistant.service.CheckinService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.web.bind.annotation.*;

/**
 * 签到控制器
 *
 * @author Claude
 * @since 2025-11-11
 */
@Slf4j
@RestController
@RequestMapping("/api/checkins")
@Tag(name = "签到管理", description = "签到相关接口")
public class CheckinController {

    @Autowired
    private CheckinService checkinService;

    /**
     * 提交签到
     *
     * @param request 创建签到请求
     * @return 签到详情
     */
    @PostMapping
    @Operation(summary = "提交签到", description = "用户签到（需验证GPS位置）")
    public ApiResponse<CheckinVO> createCheckin(@Valid @RequestBody CreateCheckinRequest request) {
        log.info("收到提交签到请求，活动ID: {}", request.getActivityId());
        String userId = SecurityUtils.getCurrentUserId();
        CheckinVO checkin = checkinService.createCheckin(request, userId);
        return ApiResponse.success("签到成功", checkin);
    }

    @PostMapping("/activity/{activityId}/verifications")
    public ApiResponse<VerificationVO> apply(@PathVariable String activityId,
                                            @Valid @RequestBody VerificationRequest request) {
        return ApiResponse.success(checkinService.apply(activityId, request, SecurityUtils.getCurrentUserId()));
    }

    @PutMapping("/activity/{activityId}/verifications/{id}")
    public ApiResponse<VerificationVO> review(@PathVariable String activityId, @PathVariable Long id,
                                             @Valid @RequestBody VerificationRequest.Decision decision) {
        return ApiResponse.success(checkinService.review(activityId, id, decision, SecurityUtils.getCurrentUserId()));
    }

    @GetMapping("/activity/{activityId}/verifications")
    public ApiResponse<Page<VerificationVO>> history(@PathVariable String activityId,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "20") int size) {
        return ApiResponse.success(checkinService.history(activityId, page, size, SecurityUtils.getCurrentUserId()));
    }

    /**
     * 查询活动的签到记录（组织者/管理员）
     *
     * @param activityId 活动ID
     * @param page       页码
     * @param size       每页数量
     * @return 签到记录列表（分页）
     */
    @GetMapping("/activity/{activityId}")
    @Operation(summary = "查询活动签到记录", description = "查询活动的所有签到记录（仅组织者/管理员）")
    public ApiResponse<Page<CheckinVO>> getActivityCheckins(
            @PathVariable String activityId,
            @RequestParam(defaultValue = "0") Integer page,
            @RequestParam(defaultValue = "10") Integer size) {
        log.info("收到查询活动签到记录请求，活动ID: {}", activityId);
        String userId = SecurityUtils.getCurrentUserId();
        Page<CheckinVO> checkinPage = checkinService.getActivityCheckins(activityId, page, size, userId);
        return ApiResponse.success(checkinPage);
    }

    @GetMapping("/activity/{activityId}/overview")
    @Operation(summary = "查询活动签到管理概览", description = "活动发起人或管理员查询已通过报名人员的签到概览和分页名单")
    public ApiResponse<CheckinManagementOverviewVO> getActivityCheckinOverview(
            @PathVariable String activityId,
            @RequestParam(defaultValue = "all") String status,
            @RequestParam(defaultValue = "0") Integer page,
            @RequestParam(defaultValue = "20") Integer size) {
        if (!java.util.Set.of("all", "pending", "unchecked", "late", "out_of_range").contains(status)) {
            throw new com.activityassistant.exception.BusinessException(
                    com.activityassistant.constant.ErrorCode.INVALID_OPERATION, "签到筛选条件无效");
        }
        if (page < 0 || size < 1 || size > 100) {
            throw new com.activityassistant.exception.BusinessException(
                    com.activityassistant.constant.ErrorCode.INVALID_OPERATION, "分页参数无效");
        }
        String userId = SecurityUtils.getCurrentUserId();
        return ApiResponse.success(checkinService.getActivityCheckinOverview(activityId, status, page, size, userId));
    }

    /**
     * 查询我的签到记录
     *
     * @param page 页码
     * @param size 每页数量
     * @return 签到记录列表（分页）
     */
    @GetMapping("/my")
    @Operation(summary = "查询我的签到记录", description = "查询当前用户的所有签到记录")
    public ApiResponse<Page<CheckinVO>> getMyCheckins(
            @RequestParam(defaultValue = "0") Integer page,
            @RequestParam(defaultValue = "10") Integer size) {
        log.info("收到查询我的签到记录请求");
        String userId = SecurityUtils.getCurrentUserId();
        Page<CheckinVO> checkinPage = checkinService.getMyCheckins(userId, page, size);
        return ApiResponse.success(checkinPage);
    }

    @GetMapping("/my/activity/{activityId}")
    @Operation(summary = "查询本人活动签到状态", description = "只返回当前登录用户本人在指定活动中的报名及签到状态")
    public ApiResponse<MyActivityCheckinStatusVO> getMyActivityCheckinStatus(@PathVariable String activityId) {
        String userId = SecurityUtils.getCurrentUserId();
        return ApiResponse.success(checkinService.getMyActivityCheckinStatus(activityId, userId));
    }

    /**
     * 查询签到详情
     *
     * @param id 签到ID
     * @return 签到详情
     */
    @GetMapping("/{id}")
    @Operation(summary = "查询签到详情", description = "根据签到ID查询详情")
    public ApiResponse<CheckinVO> getCheckinDetail(@PathVariable String id) {
        log.info("收到查询签到详情请求，签到ID: {}", id);
        String userId = SecurityUtils.getCurrentUserId();
        CheckinVO checkin = checkinService.getCheckinDetail(id, userId);
        return ApiResponse.success(checkin);
    }
}
