package com.activityassistant.service;

import com.activityassistant.dto.response.ActivityStatisticsVO;
import com.activityassistant.dto.response.UserStatisticsVO;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.model.Activity;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.util.ActivityStatusUtils;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.StatisticsQueryRepository;
import com.activityassistant.repository.UserRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

import static com.activityassistant.constant.ErrorCode.NOT_FOUND;
import static com.activityassistant.constant.ErrorCode.PERMISSION_DENIED;

/**
 * 统计业务逻辑层
 *
 * @author Claude
 * @since 2025-11-11
 */
@Slf4j
@Service
public class StatisticsService {

    @Autowired
    private ActivityRepository activityRepository;

    @Autowired
    private RegistrationRepository registrationRepository;

    @Autowired
    private CheckinService checkinService;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private StatisticsQueryRepository statisticsQueryRepository;

    /**
     * 获取活动统计数据
     *
     * @param activityId 活动ID
     * @param userId     当前用户ID
     * @return 活动统计数据
     */
    @org.springframework.transaction.annotation.Transactional(readOnly = true)
    public ActivityStatisticsVO getActivityStatistics(String activityId, String userId) {
        log.debug("获取活动统计数据");

        // 1. 验证活动是否存在
        Activity activity = activityRepository.findById(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));

        // 2. 验证权限（只有组织者和管理员可以查看）
        if (!checkinService.isActivityManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权查看此活动的统计数据");
        }

        // 3. 统计报名数据
        long totalRegistrations = registrationRepository.countByActivityId(activityId);
        long approvedRegistrations = registrationRepository.countByActivityIdAndStatus(activityId, "approved");
        long pendingRegistrations = registrationRepository.countByActivityIdAndStatus(activityId, "pending");
        long cancelledRegistrations = registrationRepository.countByActivityIdAndStatus(activityId, "cancelled");
        long rejectedRegistrations = registrationRepository.countByActivityIdAndStatus(activityId, "rejected");

        ActivityStatisticsVO.RegistrationStatsVO registrationStats =
                ActivityStatisticsVO.RegistrationStatsVO.builder()
                        .total(totalRegistrations)
                        .approved(approvedRegistrations)
                        .pending(pendingRegistrations)
                        .cancelled(cancelledRegistrations)
                        .rejected(rejectedRegistrations)
                        .build();

        // 4. 统计签到数据
        boolean enabled = ActivityStatusUtils.checkinEnabled(activity);
        long expected = enabled ? approvedRegistrations : 0;
        long totalCheckins = enabled ? registrationRepository.countApprovedWithCheckin(activityId) : 0;
        long lateCheckins = enabled ? registrationRepository.countApprovedLateCheckins(activityId) : 0;
        long invalidCheckins = enabled ? registrationRepository.countApprovedOutOfRangeCheckins(activityId) : 0;
        Double checkinRate = expected == 0 ? null : Math.round(totalCheckins * 1000.0 / expected) / 10.0;

        ActivityStatisticsVO.CheckinStatsVO checkinStats =
                ActivityStatisticsVO.CheckinStatsVO.builder()
                .expected(expected)
                .pending(enabled ? registrationRepository.countApprovedPending(activityId) : 0)
                .manual(enabled ? registrationRepository.countApprovedManual(activityId) : 0)
                .manualLate(enabled ? registrationRepository.countApprovedManualLate(activityId) : 0)
                        .total(totalCheckins)
                        .late(lateCheckins)
                        .invalid(invalidCheckins)
                        .rate(checkinRate)
                        .build();

        // 5. 分组统计（暂不实现，需要解析activity.groups JSON）
        List<ActivityStatisticsVO.GroupStatsVO> groupStats = new ArrayList<>();
        // TODO: 实现分组统计

        // 6. 构建返回结果
        return ActivityStatisticsVO.builder()
                .activityId(activityId)
                .registrationStats(registrationStats)
                .checkinStats(checkinStats)
                .groupStats(groupStats)
                .build();
    }

    /**
     * 获取用户统计数据
     *
     * @param targetUserId 目标用户ID
     * @param currentUserId 当前用户ID
     * @return 用户统计数据
     */
    public UserStatisticsVO getUserStatistics(String targetUserId, String currentUserId) {
        return getUserStatistics(targetUserId, currentUserId, "all");
    }

    @org.springframework.transaction.annotation.Transactional(readOnly = true)
    public UserStatisticsVO getUserStatistics(String targetUserId, String currentUserId, String periodKey) {
        log.debug("获取用户统计数据");

        // 1. 验证用户是否存在
        User user = userRepository.findById(targetUserId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "用户不存在"));

        LocalDateTime now = LocalDateTime.now(StatisticsPeriod.ZONE);
        StatisticsPeriod period = StatisticsPeriod.resolve(periodKey, now);
        LocalDateTime start = period.start();
        LocalDateTime end = period.end();

        long createdActivities = statisticsQueryRepository.countCreatedActivities(targetUserId, start, end);
        long participatedActivities = statisticsQueryRepository.countApprovedActivities(targetUserId, start, end);
        long totalRegistrations = statisticsQueryRepository.countSubmittedRegistrationsForCreatedActivities(targetUserId, start, end);
        long lateCount = statisticsQueryRepository.countLateCheckins(targetUserId, start, end, now);
        long invalidCheckinCount = statisticsQueryRepository.countInvalidCheckins(targetUserId, start, end);
        long totalReviews = statisticsQueryRepository.countReviewsForCreatedActivities(targetUserId, start, end);
        Double averageRating = statisticsQueryRepository.averageRatingForCreatedActivities(targetUserId, start, end);

        // Check-in rate is based on the same cohort of completed activities; invalid check-ins do not count.
        long eligibleActivities = statisticsQueryRepository.countCompletedApprovedActivities(
                targetUserId, start, end, now);
        long checkedInActivities = statisticsQueryRepository.countCheckedInCompletedActivities(
                targetUserId, start, end, now);
        Double checkinRate = eligibleActivities == 0 ? null :
                Math.round((double) checkedInActivities / eligibleActivities * 1000.0) / 10.0;
        if (averageRating != null) {
            averageRating = Math.round(averageRating * 10.0) / 10.0;
        }

        // 10. 构建返回结果
        return UserStatisticsVO.builder()
                .userId(targetUserId)
                .nickname(user.getNickname())
                .period(period.key())
                .periodStart(period.start())
                .periodEnd(period.end())
                .timeZone(StatisticsPeriod.ZONE.getId())
                .createdActivities(createdActivities)
                .participatedActivities(participatedActivities)
                .totalRegistrations(totalRegistrations)
                .eligibleActivities(eligibleActivities)
                .totalCheckins(checkedInActivities)
                .checkinRate(checkinRate)
                .lateCount(lateCount)
                .invalidCheckinCount(invalidCheckinCount)
                .totalReviews(totalReviews)
                .averageRating(averageRating)
                .build();
    }
}
