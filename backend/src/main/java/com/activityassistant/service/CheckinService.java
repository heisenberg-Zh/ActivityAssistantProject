package com.activityassistant.service;

import com.activityassistant.dto.request.CreateCheckinRequest;
import com.activityassistant.dto.response.CheckinManagementOverviewVO;
import com.activityassistant.dto.response.CheckinManagementParticipantVO;
import com.activityassistant.dto.response.CheckinVO;
import com.activityassistant.dto.response.MyActivityCheckinStatusVO;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.mapper.CheckinMapper;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Checkin;
import com.activityassistant.model.Registration;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.CheckinRepository;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.UserRepository;
import com.activityassistant.service.AvatarUrlResolver;
import com.activityassistant.util.ActivityStatusUtils;
import com.activityassistant.util.DistanceUtil;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

import static com.activityassistant.constant.ErrorCode.*;

/**
 * 签到业务逻辑层
 *
 * @author Claude
 * @since 2025-11-11
 */
@Slf4j
@Service
public class CheckinService {

    @Autowired
    private CheckinRepository checkinRepository;

    @Autowired
    private ActivityRepository activityRepository;

    @Autowired
    private RegistrationRepository registrationRepository;

    @Autowired
    private CheckinMapper checkinMapper;

    @Autowired
    private IdGeneratorService idGeneratorService;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private AvatarUrlResolver avatarUrlResolver;

    @Autowired
    private ParticipantVisibleFieldsResolver participantVisibleFieldsResolver;

    @Autowired
    private ObjectMapper objectMapper;

    /**
     * 创建签到（GPS位置验证）
     *
     * @param request 创建签到请求
     * @param userId  用户ID
     * @return 签到详情
     */
    @Transactional
    public CheckinVO createCheckin(CreateCheckinRequest request, String userId) {
        log.info("创建签到，用户: {}, 活动: {}", userId, request.getActivityId());

        // 1. 验证活动是否存在
        Activity activity = activityRepository.findById(request.getActivityId())
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));

        if (Boolean.TRUE.equals(activity.getIsHidden())) {
            throw new BusinessException(INVALID_OPERATION, "活动已下架，无法签到");
        }

        // 2.0 活动未开启签到：直接拒绝
        if (Boolean.FALSE.equals(activity.getNeedCheckin())) {
            throw new BusinessException(INVALID_OPERATION, "本活动未开启签到");
        }

        // 2. 验证活动是否可以签到（动态判断：开始前30分钟到结束时间）
        if (!ActivityStatusUtils.canCheckin(activity)) {
            String statusText = ActivityStatusUtils.getActivityStatusText(activity);
            log.warn("活动 {} 不在签到时间窗口内，当前状态: {}，无法签到", activity.getId(), statusText);
            throw new BusinessException(INVALID_OPERATION,
                String.format("活动不在签到时间窗口内，当前活动状态：%s", statusText));
        }
        log.info("活动 {} 在签到时间窗口内，允许签到", activity.getId());

        // 3. 验证是否已报名
        Registration registration = registrationRepository.findByActivityIdAndUserId(
                request.getActivityId(), userId)
                .orElseThrow(() -> new BusinessException(INVALID_OPERATION, "未报名，无法签到"));

        // 4. 验证报名状态（必须是已通过）
        if (!"approved".equals(registration.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "报名未通过审核，无法签到");
        }

        // 5. 防止重复签到
        if (checkinRepository.existsByActivityIdAndUserId(request.getActivityId(), userId)) {
            throw new BusinessException(CONFLICT, "您已签到，不能重复签到");
        }

        // 6. 计算签到位置与活动地点的距离
        int distance = 0;
        boolean isValid = true;
        String note = null;

        if (activity.getLatitude() != null && activity.getLongitude() != null) {
            distance = (int) DistanceUtil.calculateDistance(
                    request.getLatitude().doubleValue(),
                    request.getLongitude().doubleValue(),
                    activity.getLatitude().doubleValue(),
                    activity.getLongitude().doubleValue()
            );

            // 验证距离是否在签到范围内
            if (distance > activity.getCheckinRadius()) {
                isValid = false;
                note = String.format("签到位置距离活动地点%d米，超出允许范围%d米",
                        distance, activity.getCheckinRadius());
                log.warn("签到位置超出范围，用户: {}, 活动: {}, 距离: {}米", userId, activity.getId(), distance);
            }
        }

        // 7. 判断是否迟到（活动开始时间后30分钟内为迟到）
        boolean isLate = false;
        LocalDateTime now = LocalDateTime.now();
        if (activity.getStartTime() != null && now.isAfter(activity.getStartTime())) {
            long minutesLate = ChronoUnit.MINUTES.between(activity.getStartTime(), now);
            if (minutesLate <= 30) {
                isLate = true;
            } else if (minutesLate > 30) {
                // 超过30分钟也标记为迟到，但记录在备注中
                isLate = true;
                note = (note != null ? note + "; " : "") +
                        String.format("迟到%d分钟", minutesLate);
            }
        }

        // 8. 创建签到记录
        Checkin checkin = Checkin.builder()
                .id(idGeneratorService.generateCheckinId())
                .activityId(request.getActivityId())
                .userId(userId)
                .registrationId(registration.getId())
                .latitude(request.getLatitude())
                .longitude(request.getLongitude())
                .address(request.getAddress())
                .distance(distance)
                .isLate(isLate)
                .isValid(isValid)
                .note(note)
                .build();

        Checkin savedCheckin = checkinRepository.save(checkin);

        // 9. 更新报名记录的签到状态
        if (isLate) {
            registration.setCheckinStatus("late");
        } else {
            registration.setCheckinStatus("checked");
        }
        registration.setCheckinTime(savedCheckin.getCheckinTime());
        registrationRepository.save(registration);

        log.info("签到成功，用户: {}, 活动: {}, 距离: {}米, 迟到: {}, 有效: {}",
                userId, activity.getId(), distance, isLate, isValid);

        return checkinMapper.toVO(savedCheckin);
    }

    /** 查询当前用户本人在指定活动中的签到状态。 */
    public MyActivityCheckinStatusVO getMyActivityCheckinStatus(String activityId, String userId) {
        Activity activity = activityRepository.findById(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));
        Registration registration = registrationRepository.findByActivityIdAndUserId(activityId, userId).orElse(null);
        boolean approved = registration != null && "approved".equals(registration.getStatus());
        Checkin checkin = approved
                ? checkinRepository.findByActivityIdAndUserId(activityId, userId).orElse(null)
                : null;
        return MyActivityCheckinStatusVO.builder()
                .activityId(activity.getId())
                .registrationId(approved ? registration.getId() : null)
                .hasApprovedRegistration(approved)
                .checked(checkin != null)
                .checkinTime(checkin != null ? checkin.getCheckinTime() : null)
                .isLate(checkin != null ? checkin.getIsLate() : null)
                .isValid(checkin != null ? checkin.getIsValid() : null)
                .distance(checkin != null ? checkin.getDistance() : null)
                .build();
    }

    /**
     * 查询活动的签到记录（组织者/管理员）
     *
     * @param activityId 活动ID
     * @param page       页码
     * @param size       每页数量
     * @param userId     当前用户ID
     * @return 签到记录分页列表
     */
    public Page<CheckinVO> getActivityCheckins(String activityId, Integer page, Integer size, String userId) {
        log.info("查询活动签到记录，活动: {}, 用户: {}", activityId, userId);

        // 1. 验证活动是否存在
        Activity activity = activityRepository.findById(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));

        // 2. 验证权限（活动发起人或本活动管理员）
        if (!isActivityManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权查看此活动的签到记录");
        }

        // 3. 查询签到记录（按签到时间倒序）
        Pageable pageable = PageRequest.of(page, size, Sort.by(Sort.Direction.DESC, "checkinTime"));
        Page<Checkin> checkinPage = checkinRepository.findByActivityId(activityId, pageable);

        // 4. 转换为VO
        return checkinPage.map(checkin -> toManagerSafeVO(checkin));
    }

    /** 获取管理者签到概览和已通过报名人员的筛选名单。 */
    public CheckinManagementOverviewVO getActivityCheckinOverview(
            String activityId, String filter, Integer page, Integer size, String userId) {
        Activity activity = activityRepository.findById(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));
        if (!isActivityManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权查看此活动的签到管理信息");
        }

        Pageable pageable = PageRequest.of(page, size, Sort.by(Sort.Direction.ASC, "registeredAt").and(Sort.by(Sort.Direction.ASC, "id")));
        if (Boolean.FALSE.equals(activity.getNeedCheckin())) {
            return CheckinManagementOverviewVO.builder()
                    .activityId(activity.getId())
                    .activityTitle(activity.getTitle())
                    .activityStatus(ActivityStatusUtils.getActivityStatusText(activity))
                    .startTime(activity.getStartTime())
                    .endTime(activity.getEndTime())
                    .needCheckin(false)
                    .participants(new PageImpl<>(Collections.emptyList(), pageable, 0))
                    .build();
        }

        org.springframework.data.domain.Page<Registration> registrationPage =
                registrationRepository.findCheckinManagementPage(activityId, filter, pageable);

        List<String> registrationIds = registrationPage.getContent().stream()
                .map(Registration::getId).filter(id -> id != null && !id.isBlank()).toList();
        List<String> userIds = registrationPage.getContent().stream()
                .map(Registration::getUserId).filter(id -> id != null && !id.isBlank()).distinct().toList();
        Map<String, Checkin> checkinsByRegistrationId = registrationIds.isEmpty() ? Collections.emptyMap()
                : checkinRepository.findByActivityIdAndRegistrationIdIn(activityId, registrationIds).stream()
                    .collect(Collectors.toMap(Checkin::getRegistrationId, Function.identity(), (first, ignored) -> first));
        Map<String, User> usersById = userIds.isEmpty() ? Collections.emptyMap()
                : userRepository.findAllById(userIds).stream().collect(Collectors.toMap(User::getId, Function.identity()));

        List<CheckinManagementParticipantVO> participants = registrationPage.getContent().stream().map(registration -> {
            Checkin checkin = checkinsByRegistrationId.get(registration.getId());
            User user = usersById.get(registration.getUserId());
            return CheckinManagementParticipantVO.builder()
                    .registrationId(registration.getId())
                    .userId(registration.getUserId())
                    .registrationName(registration.getName())
                    .visibleFields(participantVisibleFieldsResolver.resolve(activity, registration))
                    .userNickname(user != null ? user.getNickname() : null)
                    .userAvatar(user != null ? avatarUrlResolver.toDisplayUrl(user.getAvatar()) : "")
                    .checkinTime(checkin != null ? checkin.getCheckinTime() : null)
                    .isLate(checkin != null && Boolean.TRUE.equals(checkin.getIsLate()))
                    .isValid(checkin != null ? checkin.getIsValid() : null)
                    .distance(checkin != null ? checkin.getDistance() : null)
                    .build();
        }).toList();

        org.springframework.data.domain.Page<CheckinManagementParticipantVO> participantPage = new PageImpl<>(
                participants, pageable, registrationPage.getTotalElements());
        long approved = registrationRepository.countByActivityIdAndStatus(activityId, "approved");
        return CheckinManagementOverviewVO.builder()
                .activityId(activity.getId())
                .activityTitle(activity.getTitle())
                .activityStatus(ActivityStatusUtils.getActivityStatusText(activity))
                .startTime(activity.getStartTime())
                .endTime(activity.getEndTime())
                .needCheckin(activity.getNeedCheckin())
                .locationVerificationConfigured(activity.getLatitude() != null && activity.getLongitude() != null)
                .checkinRadius(activity.getCheckinRadius())
                .approvedCount(approved)
                .checkedCount(registrationRepository.countApprovedWithCheckin(activityId))
                .uncheckedCount(registrationRepository.countApprovedWithoutCheckin(activityId))
                .lateCount(registrationRepository.countApprovedLateCheckins(activityId))
                .outOfRangeCount(registrationRepository.countApprovedOutOfRangeCheckins(activityId))
                .participants(participantPage)
                .build();
    }

    /**
     * 查询我的签到记录
     *
     * @param userId 用户ID
     * @param page   页码
     * @param size   每页数量
     * @return 签到记录分页列表
     */
    public Page<CheckinVO> getMyCheckins(String userId, Integer page, Integer size) {
        log.info("查询我的签到记录，用户: {}", userId);

        // 查询签到记录（按签到时间倒序）
        Pageable pageable = PageRequest.of(page, size, Sort.by(Sort.Direction.DESC, "checkinTime"));
        Page<Checkin> checkinPage = checkinRepository.findByUserId(userId, pageable);

        // 转换为VO
        return checkinPage.map(checkinMapper::toVO);
    }

    /**
     * 查询签到详情
     *
     * @param id     签到ID
     * @param userId 当前用户ID
     * @return 签到详情
     */
    public CheckinVO getCheckinDetail(String id, String userId) {
        log.info("查询签到详情，签到ID: {}, 用户: {}", id, userId);

        // 查询签到记录
        Checkin checkin = checkinRepository.findById(id)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "签到记录不存在"));

        // 验证权限（只有本人或组织者可以查看）
        boolean isOwner = checkin.getUserId().equals(userId);
        if (!isOwner) {
            Activity activity = activityRepository.findById(checkin.getActivityId())
                    .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));
            if (!isActivityManager(activity, userId)) {
                throw new BusinessException(PERMISSION_DENIED, "无权查看此签到记录");
            }
        }

        return isOwner ? checkinMapper.toVO(checkin) : toManagerSafeVO(checkin);
    }

    private CheckinVO toManagerSafeVO(Checkin checkin) {
        CheckinVO vo = checkinMapper.toVO(checkin);
        vo.setLatitude(null);
        vo.setLongitude(null);
        vo.setAddress(null);
        return vo;
    }

    private boolean isActivityManager(Activity activity, String userId) {
        if (activity == null || userId == null || userId.isBlank()) return false;
        if (userId.equals(activity.getOrganizerId())) return true;
        String administrators = activity.getAdministrators();
        if (administrators == null || administrators.isBlank() || "null".equals(administrators.trim())) return false;
        try {
            Set<String> administratorIds = objectMapper.readValue(administrators, new TypeReference<>() {});
            return administratorIds != null && administratorIds.contains(userId);
        } catch (Exception exception) {
            log.warn("解析活动管理员列表失败，activityId={}", activity.getId());
            return false;
        }
    }
}
