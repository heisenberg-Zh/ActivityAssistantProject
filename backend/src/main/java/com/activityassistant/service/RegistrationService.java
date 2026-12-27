package com.activityassistant.service;

import com.activityassistant.dto.request.ApproveRegistrationRequest;
import com.activityassistant.dto.request.CreateRegistrationRequest;
import com.activityassistant.dto.request.ManualArrivalRequest;
import com.activityassistant.dto.response.ManualArrivalVO;
import com.activityassistant.dto.request.SupplementRegistrationRequest;
import com.activityassistant.dto.request.UpdateRegistrationRequest;
import com.activityassistant.dto.response.RegistrationVO;
import com.activityassistant.dto.response.ActivityParticipantVO;
import com.activityassistant.dto.response.ParticipantFieldVO;
import com.activityassistant.dto.response.SupplementCodeVO;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.exception.NotFoundException;
import com.activityassistant.mapper.RegistrationMapper;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Checkin;
import com.activityassistant.model.Registration;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.CheckinRepository;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.UserRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

import static com.activityassistant.constant.ErrorCode.*;

/**
 * 报名业务逻辑层
 *
 * @author Claude
 * @since 2025-11-11
 */
@Slf4j
@Service
public class RegistrationService {

    @Autowired
    private RegistrationRepository registrationRepository;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ActivityRepository activityRepository;

    @Autowired
    private CheckinRepository checkinRepository;
    @Autowired
    private com.activityassistant.repository.CheckinVerificationRepository verifications;
    @Autowired
    private CheckinService checkinService;

    @Autowired
    private RegistrationMapper registrationMapper;

    @Autowired
    private AvatarUrlResolver avatarUrlResolver;

    @Autowired
    private ParticipantVisibleFieldsResolver participantVisibleFieldsResolver;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private MessageService messageService;

    @Autowired
    private IdGeneratorService idGeneratorService;

    @Autowired
    private RegistrationCapacity capacity;

    @Autowired
    private PrivateActivityAccessChecker privateAccess;

    private Activity lockActivity(String id) {
        return activityRepository.findByIdAndIsDeletedFalseForUpdate(id)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
    }

    // 先查标量，不在等待活动锁之前将旧的报名实体放入持久化上下文。
    private Activity lockForRegistration(String registrationId) {
        return lockActivity(registrationRepository.findActivityIdByRegistrationId(registrationId)
                .orElseThrow(() -> new NotFoundException("报名记录不存在")));
    }

    /**
     * 创建报名
     */
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public RegistrationVO createRegistration(CreateRegistrationRequest request, String userId) {
        log.debug("创建报名");

        Activity activity = lockActivity(request.getActivityId());
        if (Boolean.FALSE.equals(activity.getIsPublic())) {
            privateAccess.checkCanRegister(activity, userId, request.getShareToken());
        }

        if (Boolean.TRUE.equals(activity.getIsHidden())) {
            throw new BusinessException(INVALID_OPERATION, "活动已下架，无法报名");
        }

        if ("cancelled".equals(activity.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "活动已取消，无法报名");
        }
        if ("finished".equals(activity.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "活动已结束，无法报名");
        }
        if (!"published".equals(activity.getStatus()) && !"ongoing".equals(activity.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "活动未发布，无法报名");
        }

        // 黑名单校验（userId维度；不联动移除既有报名）
        if (isUserBlacklisted(activity.getBlacklist(), userId)) {
            throw new BusinessException(PERMISSION_DENIED, "您已被禁止报名此活动");
        }

        Registration existingRegistration = registrationRepository
                .findByActivityIdAndUserId(request.getActivityId(), userId)
                .orElse(null);
        if (existingRegistration != null) {
            String existingStatus = existingRegistration.getStatus();
            boolean canReapply = "rejected".equals(existingStatus) || "cancelled".equals(existingStatus);
            if (!canReapply) {
                throw new BusinessException(CONFLICT, "您已报名此活动，不能重复报名");
            }
        }

        if (activity.getRegisterDeadline() != null && LocalDateTime.now().isAfter(activity.getRegisterDeadline())) {
            throw new BusinessException(INVALID_OPERATION, "报名已截止");
        }

        if (activity.getEndTime() != null && !LocalDateTime.now().isBefore(activity.getEndTime())) {
            throw new BusinessException(INVALID_OPERATION, "活动已结束，无法报名");
        }
        request.setGroupId(toNullableTrimmed(request.getGroupId()));
        RegistrationCapacity.Counts counts = capacity.load(activity);
        counts.requireSpace(request.getGroupId());

        boolean isReapply = existingRegistration != null;
        Registration registration;
        if (isReapply) {
            registration = existingRegistration;
            registration.setGroupId(request.getGroupId());
            registration.setName(request.getName());
            registration.setMobile(request.getMobile());
            registration.setCustomData(request.getCustomData());
            registration.setRegisteredAt(LocalDateTime.now());
            registration.setApprovedAt(null);
            // 同一活动取消后再报名仍沿用原报名 ID，保留已发生的有效签到。
            registration.setCheckinStatus(existingRegistration.getEffectiveTime() == null
                    ? "pending" : existingRegistration.getEffectiveStatus());
            registration.setCheckinTime(existingRegistration.getEffectiveTime());
            registration.setStatus("pending");
        } else {
            registration = registrationMapper.toEntity(request, userId);
        }

        boolean needReview = Boolean.TRUE.equals(activity.getNeedReview());
        boolean isWhitelisted = needReview && userId != null && parseJsonList(activity.getWhitelist()).contains(userId);
        boolean autoApprove = !needReview || isWhitelisted;

        if (autoApprove) {
            registration.setStatus("approved");
            registration.setApprovedAt(LocalDateTime.now());
        }

        Registration savedRegistration = registrationRepository.save(registration);

        if (autoApprove) {
            counts.change(savedRegistration.getGroupId(), 1);
            counts.apply();
            activityRepository.save(activity);
        }

        log.info("报名创建成功，报名ID: {}, 状态 {}", savedRegistration.getId(), savedRegistration.getStatus());
        return registrationMapper.toVO(savedRegistration);
    }

    /**
     * 取消/移除报名
     *
     * @return cancelled 或 removed
     */
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public String cancelRegistration(String registrationId, String userId) {
        Activity activity = lockForRegistration(registrationId);
        Registration registration = registrationRepository.findById(registrationId)
                .orElseThrow(() -> new NotFoundException("报名记录不存在"));

        if ("finished".equals(activity.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "活动已结束，无法取消/移除报名");
        }

        boolean isOwner = registration.getUserId().equals(userId);
        boolean isManager = isActivityManager(activity, userId);
        if (!isOwner && !isManager) {
            throw new BusinessException(PERMISSION_DENIED, "无权限操作此报名");
        }

        String targetStatus = isOwner ? "cancelled" : "removed";
        if (!"approved".equals(registration.getStatus()) && !"pending".equals(registration.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "该报名已失效，无需重复操作");
        }

        String oldStatus = registration.getStatus();

        verifications.findByRegistrationIdAndStatus(registrationId, "pending").ifPresent(v ->
                v.close("cancelled", userId, LocalDateTime.now(StatisticsPeriod.ZONE).withNano(0)));
        registration.setStatus(targetStatus);
        registrationRepository.save(registration);

        if ("approved".equals(oldStatus)) {
            // JPA 在聚合查询前刷新本次取消，直接按剩余有效记录回写。
            registrationRepository.flush();
            capacity.load(activity).apply();
            activityRepository.save(activity);
        }

        log.info("报名状态已更新，报名ID: {}, oldStatus={}, newStatus={}, operatorId={}", registrationId, oldStatus, targetStatus, userId);
        return targetStatus;
    }

    public SupplementCodeVO getSupplementCode(String activityId, String userId) {
        Activity activity = loadActivity(activityId);
        if (!isActivityManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权获取补录码");
        }
        if (!isActivityOngoing(activity)) {
            throw new BusinessException(INVALID_OPERATION, getSupplementCodeUnavailableMessage(activity));
        }
        String code = buildSupplementCode(activityId);
        return SupplementCodeVO.builder()
                .activityId(activityId)
                .code(code)
                .valid(true)
                .message("补录码仅活动进行中有效")
                .build();
    }

    public SupplementCodeVO verifySupplementCode(String activityId, String code, String userId) {
        Activity activity = loadActivity(activityId);
        if (Boolean.TRUE.equals(activity.getIsHidden())) {
            throw new BusinessException(INVALID_OPERATION, "活动已下架，无法补报");
        }
        ensureNotRegistered(activityId, userId);
        boolean valid = isActivityOngoing(activity) && buildSupplementCode(activityId).equals(normalizeCode(code));
        return SupplementCodeVO.builder()
                .activityId(activityId)
                .code(null)
                .valid(valid)
                .message(valid ? "补录码校验通过" : "补录码无效或活动未在进行中")
                .build();
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public RegistrationVO createManualSupplementRegistration(String activityId, SupplementRegistrationRequest request, String userId) {
        return registrationMapper.toVO(saveManual(lockActivity(activityId), request, userId), true);
    }

    // 独立入口避免新客户端连到旧服务时只保存了报名。活动锁覆盖名额更新、签到和操作记录。
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public ManualArrivalVO createManualSupplementWithArrival(
            String activityId, ManualArrivalRequest request, String userId) {
        Activity activity = lockActivity(activityId);
        Registration registration = saveManual(activity, request.registration(), userId);
        return checkinService.recordSupplementArrival(activity, registration, request.arrivalTime(), userId);
    }

    private Registration saveManual(Activity activity, SupplementRegistrationRequest request, String userId) {
        if (!isActivityManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权手动补录报名");
        }
        return saveApprovedSupplementRegistration(activity, request, buildOfflineUserId(), "manual", userId, false);
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public RegistrationVO createCodeSupplementRegistration(String activityId, SupplementRegistrationRequest request, String userId) {
        Activity activity = lockActivity(activityId);
        if (Boolean.TRUE.equals(activity.getIsHidden())) {
            throw new BusinessException(INVALID_OPERATION, "活动已下架，无法补报");
        }
        ensureNotRegistered(activityId, userId);
        if (!isActivityOngoing(activity)) {
            throw new BusinessException(INVALID_OPERATION, "仅活动进行中可使用补录码补报");
        }
        if (!buildSupplementCode(activityId).equals(normalizeCode(request.getCode()))) {
            throw new BusinessException(PERMISSION_DENIED, "补录码不正确");
        }
        Registration savedRegistration = saveApprovedSupplementRegistration(activity, request, userId, "code", userId, true);
        return registrationMapper.toVO(savedRegistration, true);
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public RegistrationVO updateRegistration(String registrationId, UpdateRegistrationRequest request, String userId) {
        Activity activity = lockForRegistration(registrationId);
        Registration registration = registrationRepository.findById(registrationId)
                .orElseThrow(() -> new NotFoundException("报名记录不存在"));

        boolean isManager = isActivityManager(activity, userId);
        boolean isOwner = userId != null && userId.equals(registration.getUserId());
        if (!isManager && !isOwner) {
            throw new BusinessException(PERMISSION_DENIED, "无权修改此报名信息");
        }

        boolean activityEnded = "finished".equals(activity.getStatus())
                || (activity.getEndTime() != null && LocalDateTime.now().isAfter(activity.getEndTime()));
        if (activityEnded && !isManager) {
            throw new BusinessException(PERMISSION_DENIED, "活动已结束，仅组织者或管理员可修改报名信息");
        }

        String status = registration.getStatus();
        boolean inactive = "cancelled".equals(status) || "removed".equals(status) || "rejected".equals(status);
        if (inactive && !isManager) {
            throw new BusinessException(INVALID_OPERATION, "当前报名状态不可修改");
        }

        registration.setName(request.getName() == null ? "" : request.getName().trim());
        registration.setMobile(toNullableTrimmed(request.getMobile()));
        registration.setCustomData(request.getCustomData());

        Registration savedRegistration = registrationRepository.save(registration);
        log.info("报名信息已更新，报名ID: {}, operatorId={}", registrationId, userId);
        return registrationMapper.toVO(savedRegistration, true);
    }

    /**
     * 查询某系列活动下当前用户最近一次报名记录
     */
    public RegistrationVO getLatestRegistrationBySeries(String seriesId, String userId) {
        if (userId == null || userId.trim().isEmpty()) {
            throw new BusinessException(PERMISSION_DENIED, "请先登录");
        }
        if (seriesId == null || seriesId.trim().isEmpty()) {
            return null;
        }

        List<String> statuses = List.of("approved", "pending");
        List<Registration> registrations = registrationRepository.findLatestBySeriesIdAndUserId(
                seriesId,
                userId,
                statuses,
                PageRequest.of(0, 1)
        );

        if (registrations == null || registrations.isEmpty()) {
            return null;
        }

        return registrationMapper.toVO(registrations.get(0), true);
    }

    /**
     * 查询活动报名列表（分页）
     *
     * - 管理者（创建者/活动内管理员）：可查看所有报名记录（含敏感字段）
     * - 非管理者/未登录：仅可查看已通过的报名记录（且不返回敏感字段）
     */
    public Page<RegistrationVO> getActivityRegistrations(String activityId, String status, Integer page, Integer size, String userId, String shareToken) {
        log.debug("查询活动报名列表");

        Activity activity = activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        boolean isManager = isActivityManager(activity, userId);
        if (Boolean.TRUE.equals(activity.getIsHidden()) && !isManager) {
            throw new BusinessException(PERMISSION_DENIED, "活动已下架，暂不可查看报名信息");
        }
        Sort sort = Sort.by(Sort.Direction.DESC, "registeredAt").and(Sort.by("id"));
        Pageable pageable = PageRequest.of(page, size, sort);

        // 老版客户端会并行请求详情和名单，未验证入口时返回空名单。
        if (Boolean.FALSE.equals(activity.getIsPublic()) && !privateAccess.canReadMembers(activity, userId, shareToken)) {
            return Page.empty(pageable);
        }
        Page<Registration> registrationPage;
        if (isManager) {
            if (status != null && !status.isEmpty()) {
                registrationPage = registrationRepository.findByActivityIdAndStatus(activityId, status, pageable);
            } else {
                registrationPage = registrationRepository.findByActivityId(activityId, pageable);
            }
        } else {
            registrationPage = registrationRepository.findByActivityIdAndStatus(activityId, "approved", pageable);
        }

        boolean includeSensitive = isManager;

        boolean activityHasCoords = activity.getLatitude() != null && activity.getLongitude() != null;
        List<String> checkedUserIds = registrationPage.getContent().stream()
                .filter(r -> r.attendanceTime() != null)
                .map(Registration::getUserId)
                .distinct()
                .collect(Collectors.toList());

        Map<String, Checkin> checkinByUserId = Collections.emptyMap();
        if (!checkedUserIds.isEmpty()) {
            checkinByUserId = checkinRepository.findByActivityIdAndUserIdIn(activityId, checkedUserIds).stream()
                    .filter(c -> Boolean.TRUE.equals(c.getIsValid()))
                    .collect(Collectors.toMap(Checkin::getUserId, c -> c, Checkin::preferred));
        }

        Map<String, Checkin> finalCheckinByUserId = checkinByUserId;
        return registrationPage.map(reg -> {
            RegistrationVO vo = registrationMapper.toVO(reg, includeSensitive);
            Checkin checkin = finalCheckinByUserId.get(reg.getUserId());
            if (checkin != null && reg.getId().equals(checkin.getRegistrationId())) {
                vo.setCheckinValid(checkin.getIsValid());
                vo.setCheckinDistance(activityHasCoords ? checkin.getDistance() : null);
            }
            return vo;
        });
    }

    /**
     * 参与成员列表仅返回活动明确开放给成员查看的自定义字段。
     */
    public List<ActivityParticipantVO> getActivityParticipants(String activityId, String userId) {
        return getActivityParticipants(activityId, userId, null);
    }

    public List<ActivityParticipantVO> getActivityParticipants(String activityId, String userId, String shareToken) {
        Activity activity = activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
        boolean isManager = isActivityManager(activity, userId);
        if (Boolean.TRUE.equals(activity.getIsHidden()) && !isManager) {
            throw new BusinessException(PERMISSION_DENIED, "活动已下架，暂不可查看参与成员");
        }
        if (Boolean.FALSE.equals(activity.getIsPublic()) && !privateAccess.canReadMembers(activity, userId, shareToken)) {
            return Collections.emptyList();
        }
        boolean canViewMemberFields = isManager || (userId != null
                && registrationRepository.existsByActivityIdAndUserIdAndStatus(activityId, userId, "approved"));
        Page<Registration> approved = registrationRepository.findByActivityIdAndStatus(
                activityId, "approved", PageRequest.of(0, 1000, Sort.by(Sort.Direction.DESC, "registeredAt")));
        Map<String, String> avatarByUserId = userRepository.findAllById(approved.getContent().stream()
                        .map(Registration::getUserId).distinct().collect(Collectors.toList()))
                .stream().filter(user -> user.getAvatar() != null)
                .collect(Collectors.toMap(User::getId, User::getAvatar, (first, second) -> first));

        return approved.getContent().stream().map(registration -> {
            List<ParticipantFieldVO> visibleFields = canViewMemberFields
                    ? participantVisibleFieldsResolver.resolve(activity, registration)
                    : Collections.emptyList();
            return ActivityParticipantVO.builder()
                    .id(registration.getId())
                    .name(registration.getName())
                    .avatar(avatarUrlResolver.toDisplayUrl(avatarByUserId.get(registration.getUserId())))
                    .groupId(registration.getGroupId())
                    .registeredAt(registration.getRegisteredAt())
                    .visibleFields(visibleFields)
                    .build();
        }).collect(Collectors.toList());
    }

    /**
     * 查询用户的报名列表（分页）
     */
    public Page<RegistrationVO> getUserRegistrations(String userId, String status, Integer page, Integer size) {
        log.debug("查询用户报名列表");

        Sort sort = Sort.by(Sort.Direction.DESC, "registeredAt").and(Sort.by("id"));
        Pageable pageable = PageRequest.of(page, size, sort);

        Page<Registration> registrationPage;
        if (status != null && !status.isEmpty()) {
            registrationPage = registrationRepository.findByUserIdAndStatus(userId, status, pageable);
        } else {
            registrationPage = registrationRepository.findByUserId(userId, pageable);
        }

        if (registrationPage.isEmpty()) return Page.empty(pageable);
        var user = userRepository.findById(userId).orElse(null);
        var ids = registrationPage.getContent().stream().map(Registration::getActivityId).distinct().toList();
        Map<String, Activity> activities = new HashMap<>();
        activityRepository.findAllById(ids).forEach(a -> activities.put(a.getId(), a));
        LocalDateTime now = LocalDateTime.now(StatisticsPeriod.ZONE);
        return registrationPage.map(reg -> registrationMapper.toPersonalVO(
                reg, user, activities.get(reg.getActivityId()), now));
    }

    /**
     * 查询报名详情
     */
    public RegistrationVO getRegistrationDetail(String registrationId, String userId) {
        Registration registration = registrationRepository.findById(registrationId)
                .orElseThrow(() -> new NotFoundException("报名记录不存在"));

        Activity activity = activityRepository.findById(registration.getActivityId())
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        boolean isOwner = registration.getUserId().equals(userId);
        boolean isManager = isActivityManager(activity, userId);
        if (!isOwner && !isManager) {
            throw new BusinessException(PERMISSION_DENIED, "无权查看此报名详情");
        }

        RegistrationVO vo = registrationMapper.toVO(registration, true);

        Checkin checkin = checkinRepository.findFirstByRegistrationIdAndActivityIdAndUserIdOrderByIsValidDescCheckinTimeAscIdAsc(
                registration.getId(), activity.getId(), registration.getUserId()).orElse(null);
        if (checkin != null) {
            vo.setCheckinValid(checkin.getIsValid());
            boolean activityHasCoords = activity.getLatitude() != null && activity.getLongitude() != null;
            vo.setCheckinDistance(activityHasCoords ? checkin.getDistance() : null);
        }

        return vo;
    }

    /**
     * 审核报名（创建者/活动内管理员）
     */
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public RegistrationVO approveRegistration(String registrationId, ApproveRegistrationRequest request, String userId) {
        log.info("审核报名，报名ID: {}, 审核结果: {}", registrationId, request.getApproved());

        Activity activity = lockForRegistration(registrationId);
        Registration registration = registrationRepository.findById(registrationId)
                .orElseThrow(() -> new NotFoundException("报名记录不存在"));

        if (!isActivityManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权审核此报名");
        }

        if (!"pending".equals(registration.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "只能审核待审核状态的报名");
        }

        if (request.getApproved()) {
            if (Boolean.TRUE.equals(activity.getIsHidden()) || "cancelled".equals(activity.getStatus())
                    || "finished".equals(activity.getStatus())
                    || (activity.getEndTime() != null && !LocalDateTime.now().isBefore(activity.getEndTime()))) {
                throw new BusinessException(INVALID_OPERATION, "当前活动不可通过报名");
            }
            RegistrationCapacity.Counts counts = capacity.load(activity);
            counts.requireSpace(registration.getGroupId());
            registration.setStatus("approved");
            registration.setApprovedAt(LocalDateTime.now());
            counts.change(registration.getGroupId(), 1);
            counts.apply();
            activityRepository.save(activity);
        } else {
            registration.setStatus("rejected");
        }

        Registration updatedRegistration = registrationRepository.save(registration);
        log.info("报名审核完成，报名ID: {}, 新状态 {}", registrationId, registration.getStatus());
        // 审核结果消息通知（不受 notifyUsers 开关影响）
        try {
            boolean approved = Boolean.TRUE.equals(request.getApproved());
            String type = approved ? "signup_approved" : "signup_rejected";
            String title = approved ? "报名审核通过" : "报名审核未通过";

            String checkinPart = Boolean.TRUE.equals(activity.getNeedCheckin())
                    ? "如需签到：开始前30分钟开放，至活动结束。"
                    : "本活动无需签到。";

            String notePart = "";
            if (!approved) {
                String note = request.getNote();
                if (note != null && !note.isBlank()) {
                    notePart = "\n原因：" + note.trim();
                }
            }

            String content = String.format(
                    "活动《%s》报名审核结果：%s。\n时间：%s - %s\n地点：%s%s\n%s%s",
                    activity.getTitle(),
                    approved ? "已通过" : "未通过",
                    activity.getStartTime(),
                    activity.getEndTime(),
                    activity.getPlace() == null ? "" : activity.getPlace(),
                    activity.getAddress() == null ? "" : ("（" + activity.getAddress() + "）"),
                    checkinPart,
                    notePart
            );

            messageService.createMessage(registration.getUserId(), type, title, content, activity.getId());
        } catch (Exception e) {
            log.warn("send audit result message failed: {}", e.getMessage());
        }

        return registrationMapper.toVO(updatedRegistration);
    }

    /**
     * 检查用户是否已报名活动
     */
    public boolean isUserRegistered(String activityId, String userId) {
        return registrationRepository.existsByActivityIdAndUserId(activityId, userId);
    }

    private String toNullableTrimmed(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private Activity loadActivity(String activityId) {
        return activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
    }

    private void ensureNotRegistered(String activityId, String userId) {
        if (userId == null || userId.trim().isEmpty()) {
            throw new BusinessException(PERMISSION_DENIED, "请先登录");
        }
        Registration existingRegistration = registrationRepository.findByActivityIdAndUserId(activityId, userId).orElse(null);
        if (existingRegistration != null && !"cancelled".equals(existingRegistration.getStatus()) && !"rejected".equals(existingRegistration.getStatus())) {
            throw new BusinessException(CONFLICT, "您已报名此活动，不能重复补报");
        }
    }

    private boolean isActivityOngoing(Activity activity) {
        LocalDateTime now = LocalDateTime.now();
        return activity != null
                && !"cancelled".equals(activity.getStatus())
                && activity.getStartTime() != null
                && activity.getEndTime() != null
                && !now.isBefore(activity.getStartTime())
                && now.isBefore(activity.getEndTime());
    }

    private String getSupplementCodeUnavailableMessage(Activity activity) {
        if (activity == null) {
            return "活动不存在，无法获取补录码";
        }
        if ("cancelled".equals(activity.getStatus())) {
            return "活动已取消，无法获取补录码";
        }
        LocalDateTime now = LocalDateTime.now();
        if (activity.getStartTime() == null || activity.getEndTime() == null) {
            return "活动时间配置不完整，无法获取补录码";
        }
        if ("finished".equals(activity.getStatus()) || !now.isBefore(activity.getEndTime())) {
            return "活动已结束，补录码已失效，可使用手动补录";
        }
        if (now.isBefore(activity.getStartTime())) {
            return "活动尚未开始，补录码仅活动进行中可获取";
        }
        return "活动未在进行中，补录码暂不可用";
    }

    private String buildSupplementCode(String activityId) {
        int value = Math.abs((activityId + LocalDateTime.now().toLocalDate()).hashCode()) % 10000;
        return String.format("%04d", value);
    }

    private String normalizeCode(String code) {
        return code == null ? "" : code.trim();
    }

    private String buildOfflineUserId() {
        return "offline-" + UUID.randomUUID().toString().replace("-", "").substring(0, 24);
    }

    private Registration saveApprovedSupplementRegistration(Activity activity, SupplementRegistrationRequest request, String participantUserId, String source, String operatorId, boolean countCapacity) {
        String groupId = toNullableTrimmed(request.getGroupId());
        RegistrationCapacity.Counts counts = capacity.load(activity);
        if (countCapacity) counts.requireSpace(groupId);
        else counts.requireGroup(groupId); // 手动补录允许超额，仍纳入后续人数统计
        Registration registration = Registration.builder()
                .id(idGeneratorService.generateRegistrationId())
                .activityId(activity.getId())
                .groupId(toNullableTrimmed(request.getGroupId()))
                .userId(participantUserId)
                .name(request.getName() == null ? "" : request.getName().trim())
                .mobile(toNullableTrimmed(request.getMobile()))
                .customData(mergeSupplementMeta(request.getCustomData(), source, operatorId))
                .status("approved")
                .approvedAt(LocalDateTime.now())
                .checkinStatus("pending")
                .build();

        Registration savedRegistration = registrationRepository.save(registration);
        counts.change(groupId, 1);
        counts.apply();
        activityRepository.save(activity);
        log.debug("补录报名待提交，activityId={}, registrationId={}, source={}", activity.getId(), savedRegistration.getId(), source);
        return savedRegistration;
    }

    private String mergeSupplementMeta(String customDataJson, String source, String operatorId) {
        Map<String, Object> data = new HashMap<>();
        if (customDataJson != null && !customDataJson.trim().isEmpty()) {
            try {
                data.putAll(objectMapper.readValue(customDataJson, new TypeReference<Map<String, Object>>() {}));
            } catch (Exception e) {
                log.warn("补录customData解析失败，将仅保存补录元数据，异常类型={}", e.getClass().getSimpleName());
            }
        }
        data.put("_supplementSource", source);
        data.put("_supplementOperatorId", operatorId);
        data.put("_supplementedAt", LocalDateTime.now().toString());
        try {
            return objectMapper.writeValueAsString(data);
        } catch (JsonProcessingException e) {
            throw new BusinessException(INVALID_OPERATION, "补录信息保存失败");
        }
    }

    private boolean isActivityManager(Activity activity, String userId) {
        if (userId == null || userId.trim().isEmpty()) {
            return false;
        }
        if (activity.getOrganizerId() != null && activity.getOrganizerId().equals(userId)) {
            return true;
        }
        return parseJsonList(activity.getAdministrators()).contains(userId);
    }

    private List<String> parseJsonList(String json) {
        if (json == null || json.trim().isEmpty() || "null".equalsIgnoreCase(json.trim())) {
            return new ArrayList<>();
        }
        try {
            return objectMapper.readValue(json, new TypeReference<List<String>>() {});
        } catch (JsonProcessingException e) {
            log.warn("JSON解析失败，返回空列表，json={}", json);
            return new ArrayList<>();
        }
    }

    /**
     * 判断用户是否在黑名单中（userId维度；考虑过期与启用状态）
     */
    private boolean isUserBlacklisted(String blacklistJson, String userId) {
        if (userId == null || userId.trim().isEmpty()) {
            return false;
        }
        if (blacklistJson == null || blacklistJson.trim().isEmpty() || "null".equalsIgnoreCase(blacklistJson.trim())) {
            return false;
        }

        try {
            var root = objectMapper.readTree(blacklistJson);
            if (!root.isArray()) {
                return false;
            }

            LocalDateTime now = LocalDateTime.now();

            for (var node : root) {
                if (node == null || node.isNull() || !node.isObject()) {
                    continue;
                }

                String uid = node.hasNonNull("userId") ? node.get("userId").asText(null) : null;
                if (uid == null || !uid.equals(userId)) {
                    continue;
                }

                boolean isActive = !node.has("isActive") || node.get("isActive").asBoolean(true);
                if (!isActive) {
                    continue;
                }

                String expiresAt = null;
                if (node.hasNonNull("expiresAt")) {
                    expiresAt = node.get("expiresAt").asText(null);
                } else if (node.hasNonNull("expiryTime")) {
                    expiresAt = node.get("expiryTime").asText(null);
                }

                if (expiresAt != null && !expiresAt.isBlank()) {
                    try {
                        LocalDateTime expiry = LocalDateTime.parse(expiresAt);
                        if (now.isAfter(expiry)) {
                            continue;
                        }
                    } catch (Exception ignored) {
                        // 解析失败则不按过期处理（保守：仍视为生效）
                    }
                }

                return true;
            }
        } catch (Exception e) {
            log.warn("黑名单JSON解析失败，忽略黑名单校验，err={}", e.getMessage());
        }

        return false;
    }
}
