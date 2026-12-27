package com.activityassistant.service;

import com.activityassistant.dto.request.CreateCheckinRequest;
import com.activityassistant.dto.response.CheckinManagementOverviewVO;
import com.activityassistant.dto.response.ManualArrivalVO;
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
import com.activityassistant.dto.request.VerificationRequest;
import com.activityassistant.dto.response.VerificationVO;
import com.activityassistant.model.CheckinVerification;
import com.activityassistant.repository.CheckinVerificationRepository;
import org.springframework.transaction.annotation.Isolation;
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

    @Autowired
    private CheckinVerificationRepository verifications;

    private LocalDateTime now() {
        // 与生产 DATETIME 字段、校时控件使用相同的秒精度。
        return LocalDateTime.now(StatisticsPeriod.ZONE).withNano(0);
    }

    private Activity lock(String activityId) {
        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));
        if (!ActivityStatusUtils.checkinEnabled(activity)) {
            throw new BusinessException(INVALID_OPERATION, "本场签到不可用");
        }
        return activity;
    }

    private Registration member(Activity activity, String userId, LocalDateTime time) {
        if (!ActivityStatusUtils.canCheckin(activity, time)) {
            throw new BusinessException(INVALID_OPERATION, "当前不在签到时间内");
        }
        Registration r = registrationRepository.findByActivityIdAndUserId(activity.getId(), userId)
                .filter(row -> "approved".equals(row.getStatus()))
                .orElseThrow(() -> new BusinessException(INVALID_OPERATION, "需报名审核通过后才能签到"));
        requireUnchecked(r);
        return r;
    }

    private void requireUnchecked(Registration r) {
        if (checkinRepository.existsByRegistrationIdAndActivityIdAndUserIdAndIsValidTrue(r.getId(), r.getActivityId(), r.getUserId())) {
            throw new BusinessException(CONFLICT, "您已签到，不能重复签到");
        }
    }

    private boolean coordinates(BigDecimal lat, BigDecimal lon) {
        return lat != null && lon != null && DistanceUtil.isValidCoordinate(lat.doubleValue(), lon.doubleValue())
                && (lat.signum() != 0 || lon.signum() != 0);
    }

    private boolean configured(Activity a) {
        return coordinates(a.getLatitude(), a.getLongitude()) && a.getCheckinRadius() != null && a.getCheckinRadius() > 0;
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public CheckinVO createCheckin(CreateCheckinRequest request, String userId) {
        Activity a = lock(request.getActivityId());
        LocalDateTime time = now();
        Registration r = member(a, userId, time);
        if (!configured(a) || !coordinates(request.getLatitude(), request.getLongitude())) {
            throw new BusinessException(INVALID_OPERATION, "无法验证位置，请重新定位或申请现场核实");
        }
        double distance = DistanceUtil.calculateDistance(request.getLatitude().doubleValue(),
                request.getLongitude().doubleValue(), a.getLatitude().doubleValue(), a.getLongitude().doubleValue());
        if (!Double.isFinite(distance) || distance > a.getCheckinRadius()) {
            throw new BusinessException(INVALID_OPERATION, "超出签到范围，请重新定位或申请现场核实");
        }
        Checkin c = recordArrival(a, r, time, request, (int) Math.round(distance));
        verifications.findByRegistrationIdAndStatus(r.getId(), "pending").ifPresent(v -> {
            v.close("closed", userId, time);
            v.setCheckinId(c.getId());
            v.setArrivalTime(time);
        });
        return checkinMapper.toVO(c);
    }

    private Checkin recordArrival(Activity a, Registration r, LocalDateTime time, CreateCheckinRequest gps, Integer distance) {
        boolean late = ActivityStatusUtils.isLate(a, time);
        Checkin c = Checkin.builder().id(idGeneratorService.generateCheckinId())
                .activityId(a.getId()).registrationId(r.getId()).userId(r.getUserId())
                .checkinTime(time).isLate(late).isValid(true).distance(distance).build();
        if (gps == null) {
            c.setNote("人工确认");
        } else {
            c.setLatitude(gps.getLatitude());
            c.setLongitude(gps.getLongitude());
            c.setAddress(gps.getAddress());
        }
        r.setCheckinTime(time);
        r.setCheckinStatus(late ? "late" : "checked");
        return checkinRepository.save(c);
    }

    private void requireArrivalTime(Activity activity, LocalDateTime arrival, LocalDateTime time) {
        if (arrival == null || arrival.getNano() != 0 || arrival.isAfter(time)
                || !ActivityStatusUtils.inCheckinWindow(activity, arrival)) {
            throw new BusinessException(INVALID_OPERATION, "请选择签到窗口内且不晚于当前的时刻");
        }
    }

    // 仅供已锁定活动的补录事务调用。现场直接确认不产生待核实申请，也不伪造定位信息。
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    ManualArrivalVO recordSupplementArrival(Activity activity, Registration registration,
                                             LocalDateTime arrival, String actor) {
        requireManager(activity, actor);
        LocalDateTime time = now();
        if (!ActivityStatusUtils.canCheckin(activity, time)) {
            throw new BusinessException(CHECKIN_OUT_OF_TIME, "当前无法确认到场，本次补录未保存");
        }
        requireArrivalTime(activity, arrival, time);
        requireUnchecked(registration);
        Checkin checkin = recordArrival(activity, registration, arrival, null, null);
        verifications.saveAndFlush(CheckinVerification.builder()
                .registrationId(registration.getId()).activityId(activity.getId()).userId(registration.getUserId())
                .issue("manual_supplement").explanation("管理人员现场补录并确认到场")
                .requestedAt(time).status("approved").reviewedBy(actor).reviewedAt(time)
                .arrivalTime(arrival).checkinId(checkin.getId()).build());
        return new ManualArrivalVO(registration.getId(), arrival, time, Boolean.TRUE.equals(checkin.getIsLate()),
                registrationRepository.countByActivityIdAndStatus(activity.getId(), "approved"),
                registrationRepository.countApprovedWithCheckin(activity.getId()));
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public VerificationVO apply(String activityId, VerificationRequest request, String userId) {
        Activity a = lock(activityId);
        LocalDateTime time = now();
        Registration r = member(a, userId, time);
        if (request.explanation() == null || request.explanation().isBlank() || request.explanation().length() > 120) {
            throw new BusinessException(INVALID_OPERATION, "请填写现场说明，最多120字");
        }
        CheckinVerification v = verifications.findByRegistrationIdAndStatus(r.getId(), "pending")
                .orElseGet(() -> verifications.save(CheckinVerification.builder().activityId(activityId)
                        .registrationId(r.getId()).userId(userId).requestedAt(time).status("pending")
                        .issue(request.issue()).explanation(request.explanation().strip()).build()));
        return VerificationVO.from(v, r.getName());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public VerificationVO review(String activityId, Long id, VerificationRequest.Decision decision, String actor) {
        Activity a = lock(activityId);
        requireManager(a, actor);
        CheckinVerification v = verifications.findById(id)
                .filter(row -> activityId.equals(row.getActivityId()) && "pending".equals(row.getStatus()))
                .orElseThrow(() -> new BusinessException(CONFLICT, "申请已处理或已失效"));
        Registration r = registrationRepository.findById(v.getRegistrationId())
                .filter(row -> activityId.equals(row.getActivityId()) && v.getUserId().equals(row.getUserId())
                        && "approved".equals(row.getStatus()))
                .orElseThrow(() -> new BusinessException(INVALID_OPERATION, "报名已失效"));
        requireUnchecked(r);
        LocalDateTime time = now();
        if (Boolean.TRUE.equals(decision.approve())) {
            LocalDateTime arrival = decision.arrivalTime() == null ? v.getRequestedAt() : decision.arrivalTime();
            requireArrivalTime(a, arrival, time);
            Checkin c = recordArrival(a, r, arrival, null, null);
            v.setCheckinId(c.getId());
            v.setArrivalTime(arrival);
            v.close("approved", actor, time);
        } else {
            if (decision.reason() == null || decision.reason().isBlank() || decision.reason().length() > 80) {
                throw new BusinessException(INVALID_OPERATION, "请填写未通过的原因，最多80字");
            }
            v.setReason(decision.reason().strip());
            v.close("denied", actor, time);
        }
        return VerificationVO.from(v, r.getName());
    }

    private void requireManager(Activity a, String actor) {
        if (!isActivityManager(a, actor)) throw new BusinessException(PERMISSION_DENIED, "无权管理本场签到");
    }

    @Transactional(readOnly = true)
    public Page<VerificationVO> history(String activityId, int page, int size, String actor) {
        Activity a = activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));
        requireManager(a, actor);
        if (page < 0 || size < 1 || size > 100) throw new BusinessException(INVALID_OPERATION, "分页参数无效");
        var rows = verifications.findByActivityIdAndStatusNotOrderByReviewedAtDescSequenceIdDesc(
                activityId, "pending", PageRequest.of(page, size));
        var names = registrationRepository.findAllById(rows.map(CheckinVerification::getRegistrationId).getContent())
                .stream().collect(Collectors.toMap(Registration::getId, Registration::getName));
        return rows.map(v -> VerificationVO.from(v, names.get(v.getRegistrationId())));
    }

    @Transactional(readOnly = true)
    public MyActivityCheckinStatusVO getMyActivityCheckinStatus(String activityId, String userId) {
        Activity activity = activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));
        Registration r = registrationRepository.findByActivityIdAndUserId(activityId, userId)
                .filter(row -> "approved".equals(row.getStatus())).orElse(null);
        Checkin c = r == null ? null : checkinRepository
                .findFirstByRegistrationIdAndActivityIdAndUserIdOrderByIsValidDescCheckinTimeAscIdAsc(
                        r.getId(), activityId, userId).orElse(null);
        boolean checked = c != null && Boolean.TRUE.equals(c.getIsValid());
        LocalDateTime time = now();
        return MyActivityCheckinStatusVO.builder().activityId(activityId)
                .serverTime(time).canCheckin(r != null && !checked && ActivityStatusUtils.canCheckin(activity, time))
                .registrationId(r == null ? null : r.getId()).hasApprovedRegistration(r != null)
                .checked(checked).checkinTime(checked ? c.getCheckinTime() : null)
                .isLate(checked ? c.getIsLate() : null).isValid(c == null ? null : c.getIsValid())
                .distance(c == null ? null : c.getDistance())
                .verification(r == null ? null : verifications.findFirstByRegistrationIdOrderBySequenceIdDesc(r.getId())
                        .map(v -> VerificationVO.from(v, r.getName())).orElse(null))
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
        log.debug("查询活动签到记录");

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
    @Transactional(readOnly = true)
    public CheckinManagementOverviewVO getActivityCheckinOverview(
            String activityId, String filter, Integer page, Integer size, String userId) {
        Activity activity = activityRepository.findById(activityId)
                .orElseThrow(() -> new BusinessException(NOT_FOUND, "活动不存在"));
        if (!isActivityManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权查看此活动的签到管理信息");
        }

        Pageable pageable = PageRequest.of(page, size, Sort.by(Sort.Direction.ASC, "registeredAt").and(Sort.by(Sort.Direction.ASC, "id")));
        if (!ActivityStatusUtils.checkinEnabled(activity)) {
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
                .collect(Collectors.toMap(Checkin::getRegistrationId, Function.identity(), Checkin::preferred));
        Map<String, CheckinVerification> latest = registrationIds.isEmpty() ? Collections.emptyMap()
                : verifications.findByRegistrationIdInOrderBySequenceIdDesc(registrationIds).stream()
                .collect(Collectors.toMap(CheckinVerification::getRegistrationId, Function.identity(), (first, ignored) -> first));
        Map<String, User> usersById = userIds.isEmpty() ? Collections.emptyMap()
                : userRepository.findAllById(userIds).stream().collect(Collectors.toMap(User::getId, Function.identity()));

        List<CheckinManagementParticipantVO> participants = registrationPage.getContent().stream().map(registration -> {
            Checkin checkin = checkinsByRegistrationId.get(registration.getId());
            User user = usersById.get(registration.getUserId());
            if (checkin != null && !registration.getUserId().equals(checkin.getUserId())) checkin = null;
            CheckinVerification verification = latest.get(registration.getId());
            return CheckinManagementParticipantVO.builder()
                    .verification(verification == null ? null : VerificationVO.from(verification, registration.getName()))
                    .registrationId(registration.getId())
                    .userId(registration.getUserId())
                    .registrationName(registration.getName())
                    .visibleFields(participantVisibleFieldsResolver.resolve(activity, registration))
                    .userNickname(user != null ? user.getNickname() : null)
                    .userAvatar(user != null ? avatarUrlResolver.toDisplayUrl(user.getAvatar()) : "")
                    .checkinTime(checkin != null && Boolean.TRUE.equals(checkin.getIsValid()) ? checkin.getCheckinTime() : null)
                    .isLate(checkin != null && Boolean.TRUE.equals(checkin.getIsValid()) && Boolean.TRUE.equals(checkin.getIsLate()))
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
                .locationVerificationConfigured(configured(activity))
                .pendingCount(registrationRepository.countApprovedPending(activityId))
                .manualCount(registrationRepository.countApprovedManual(activityId))
                .manualLateCount(registrationRepository.countApprovedManualLate(activityId))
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
        log.debug("查询我的签到记录");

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
        log.debug("查询签到详情");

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

    boolean isActivityManager(Activity activity, String userId) {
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
