package com.activityassistant.service;

import com.activityassistant.dto.request.ActivityQueryRequest;
import com.activityassistant.dto.request.HomeActivityQueryRequest;
import com.activityassistant.dto.request.CreateActivityRequest;
import com.activityassistant.dto.request.UpdateActivityRequest;
import com.activityassistant.dto.response.ActivityVO;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.exception.NotFoundException;
import com.activityassistant.mapper.ActivityMapper;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Registration;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.CheckinRepository;
import com.activityassistant.repository.FavoriteRepository;
import com.activityassistant.repository.MessageRepository;
import com.activityassistant.repository.ReviewRepository;
import com.activityassistant.repository.UserRepository;
import com.activityassistant.security.SystemAdminAccessChecker;
import com.activityassistant.util.ActivityStatusUtils;
import jakarta.persistence.criteria.Predicate;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.time.LocalDate;
import java.util.Base64;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

import static com.activityassistant.constant.ErrorCode.*;

/**
 * 活动业务逻辑层
 *
 * @author Claude
 * @since 2025-11-10
 */
@Slf4j
@Service
public class ActivityService {

    private static final SecureRandom SHARE_TOKEN_RANDOM = new SecureRandom();

    @Autowired
    private ActivityRepository activityRepository;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ActivityMapper activityMapper;

    @Autowired
    private com.activityassistant.repository.RegistrationRepository registrationRepository;

    @Autowired
    private CheckinRepository checkinRepository;
    @Autowired
    private com.activityassistant.repository.CheckinVerificationRepository verifications;

    @Autowired
    private FavoriteRepository favoriteRepository;

    @Autowired
    private MessageRepository messageRepository;

    @Autowired
    private ReviewRepository reviewRepository;

    @Autowired
    private PrivateActivityAccessChecker privateActivityAccessChecker;

    @Autowired
    private RegistrationCapacity capacity;

    @Autowired
    private ActivityPermissions permissions;

    @Autowired
    private MessageService messageService;

    @Autowired
    private SystemAdminAccessChecker systemAdminAccessChecker;

    @Autowired
    private AppFeatureConfigService appFeatureConfigService;

    @Autowired
    private CreateActivityIdempotencyService createActivityIdempotencyService;

    @Autowired
    private ActivityRecapService activityRecapService;

    /**
     * 创建活动
     *
     * @param request     创建活动请求
     * @param organizerId 组织者ID
     * @return 活动详情
     */
    @Transactional
    public ActivityVO createActivity(CreateActivityRequest request, String organizerId) {
        String clientRequestId = request.getClientRequestId();
        ActivityVO cachedActivity = createActivityIdempotencyService.checkDuplicateOrMarkProcessing(organizerId, clientRequestId);
        if (cachedActivity != null) {
            log.info("命中创建活动幂等缓存，organizerId={}, clientRequestId={}, activityId={}",
                    organizerId, clientRequestId, cachedActivity.getId());
            return cachedActivity;
        }

        try {
            if (appFeatureConfigService.isCreateActivityAdminOnlyEnabled()
                    && !systemAdminAccessChecker.isSystemAdmin(organizerId)) {
                throw new BusinessException(PERMISSION_DENIED, "当前仅系统管理员可创建活动");
            }
            log.debug("创建活动");

            // 验证用户是否存在
            if (!userRepository.existsById(organizerId)) {
                throw new NotFoundException("用户不存在");
            }

            // 验证时间有效性
            validateActivityTime(request.getStartTime(), request.getEndTime(), request.getRegisterDeadline());

            // 创建活动实体
            Activity activity = activityMapper.toEntity(request, organizerId);

            String sourceActivityId = request.getSourceActivityId();
            if (sourceActivityId != null && !sourceActivityId.trim().isEmpty()) {
                Activity sourceActivity = activityRepository.findByIdAndIsDeletedFalse(sourceActivityId)
                        .orElseThrow(() -> new NotFoundException("复制来源活动不存在"));

                String seriesId = sourceActivity.getSeriesId();
                if (seriesId == null || seriesId.isBlank()) {
                    seriesId = sourceActivity.getId();
                    sourceActivity.setSeriesId(seriesId);
                    activityRepository.save(sourceActivity);
                }

                activity.setSeriesId(seriesId);
                activity.setSourceActivityId(sourceActivity.getId());
            }

            // 私密活动生成分享token（公开活动不需要）
            if (Boolean.FALSE.equals(activity.getIsPublic()) && (activity.getShareToken() == null || activity.getShareToken().isBlank())) {
                activity.setShareToken(generateShareToken());
            }

            // 保存活动
            Activity savedActivity = activityRepository.save(activity);

            log.info("活动创建成功，活动ID: {}", savedActivity.getId());

            // 转换为VO返回
            ActivityVO activityVO = activityMapper.toVO(savedActivity, organizerId);
            createActivityIdempotencyService.markSuccess(organizerId, clientRequestId, activityVO);
            return activityVO;
        } catch (RuntimeException ex) {
            createActivityIdempotencyService.clear(organizerId, clientRequestId);
            throw ex;
        }
    }

    /**
     * 获取私密活动的分享token（仅相关人可获取，不暴露在ActivityVO中）
     */
    @Transactional
    public String getOrCreatePrivateShareToken(String activityId, String userId) {
        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        if (Boolean.TRUE.equals(activity.getIsHidden()) && !canManageHiddenActivity(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "活动已下架，分享链接不可用");
        }

        if (Boolean.TRUE.equals(activity.getIsPublic())) {
            throw new BusinessException(INVALID_OPERATION, "公开活动无需分享口令");
        }

        if (!privateActivityAccessChecker.isRelatedUser(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权获取该私密活动的分享口令");
        }

        if (activity.getShareToken() == null || activity.getShareToken().isBlank()) {
            activity.setShareToken(generateShareToken());
            activityRepository.save(activity);
        }

        return activity.getShareToken();
    }

    /**
     * 查询与当前用户有关的私密活动列表（组织者/管理员/已报名）
     *
     * 注：白名单仅用于“需要审核的活动自动通过”，不再作为私密活动可见条件。
     */
    public Page<ActivityVO> getRelatedPrivateActivities(ActivityQueryRequest queryRequest, String userId) {
        if (userId == null) {
            throw new BusinessException(PERMISSION_DENIED, "请先登录");
        }
        final ActivityQueryRequest qr = (queryRequest != null) ? queryRequest : new ActivityQueryRequest();

        Sort sort = buildSort(qr.getSortBy(), qr.getSortDirection());
        Pageable pageable = PageRequest.of(qr.getPage(), qr.getSize(), sort);

        // administrators: JSON 字符串数组（用户ID）
        String quotedUserId = "\"" + userId + "\"";
        Specification<Activity> directRelatedSpec = (root, query, criteriaBuilder) -> {
            List<jakarta.persistence.criteria.Predicate> predicates = new ArrayList<>();

            predicates.add(criteriaBuilder.isFalse(root.get("isDeleted")));
            predicates.add(criteriaBuilder.isFalse(root.get("isPublic")));
            predicates.add(criteriaBuilder.isFalse(root.get("isHidden")));

            jakarta.persistence.criteria.Predicate organizer = criteriaBuilder.equal(root.get("organizerId"), userId);

            // MySQL JSON 列不支持直接 LIKE（Hibernate 6 会触发 cast_as_json，导致 3141 Invalid JSON）
            // 这里改为 JSON_CONTAINS
            jakarta.persistence.criteria.Expression<Integer> administratorsContains = criteriaBuilder.function(
                    "JSON_CONTAINS",
                    Integer.class,
                    root.get("administrators"),
                    criteriaBuilder.literal(quotedUserId)
            );
            jakarta.persistence.criteria.Predicate isAdministrator = criteriaBuilder.equal(administratorsContains, 1);
            predicates.add(criteriaBuilder.or(organizer, isAdministrator));

            if (qr.getType() != null && !qr.getType().isEmpty()) {
                predicates.add(criteriaBuilder.equal(root.get("type"), qr.getType()));
            }
            if (qr.getStatus() != null && !qr.getStatus().isEmpty()) {
                predicates.add(criteriaBuilder.equal(root.get("status"), qr.getStatus()));
            }
            if (qr.getKeyword() != null && !qr.getKeyword().isEmpty()) {
                String keyword = "%" + qr.getKeyword() + "%";
                jakarta.persistence.criteria.Predicate titleLike = criteriaBuilder.like(root.get("title"), keyword);
                jakarta.persistence.criteria.Predicate descLike = criteriaBuilder.like(root.get("description"), keyword);
                jakarta.persistence.criteria.Predicate placeLike = criteriaBuilder.like(root.get("place"), keyword);
                predicates.add(criteriaBuilder.or(titleLike, descLike, placeLike));
            }

            return criteriaBuilder.and(predicates.toArray(new jakarta.persistence.criteria.Predicate[0]));
        };

        List<Activity> directRelated = activityRepository.findAll(directRelatedSpec);

        List<Registration> relatedRegistrations = registrationRepository.findByUserIdAndStatusIn(userId, List.of("approved", "pending"));
        Set<String> registrationActivityIds = relatedRegistrations.stream()
                .map(Registration::getActivityId)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());

        List<Activity> registeredPrivateActivities = activityRepository.findAllById(registrationActivityIds).stream()
                .filter(a -> a != null
                        && Boolean.FALSE.equals(a.getIsDeleted())
                        && Boolean.FALSE.equals(a.getIsHidden())
                        && Boolean.FALSE.equals(a.getIsPublic()))
                .filter(a -> matchesActivityFilters(a, qr))
                .toList();

        Map<String, Activity> merged = new HashMap<>();
        for (Activity activity : directRelated) {
            if (activity != null) {
                merged.put(activity.getId(), activity);
            }
        }
        for (Activity activity : registeredPrivateActivities) {
            if (activity != null) {
                merged.put(activity.getId(), activity);
            }
        }

        Comparator<Activity> comparator = buildComparator(qr.getSortBy(), qr.getSortDirection());
        List<Activity> sorted = merged.values().stream()
                .sorted(comparator.thenComparing(Activity::getId))
                .toList();

        int fromIndex = (int) pageable.getOffset();
        int toIndex = Math.min(fromIndex + pageable.getPageSize(), sorted.size());
        List<Activity> pageContent = fromIndex >= sorted.size() ? List.of() : sorted.subList(fromIndex, toIndex);

        List<ActivityVO> vos = pageContent.stream()
                .map(a -> activityMapper.toVO(a, userId))
                .toList();

        return new PageImpl<>(vos, pageable, sorted.size());
    }

    /**
     * 首页活动列表（仅返回首页需要展示的数据）
     */
    public Page<ActivityVO> getHomeActivities(HomeActivityQueryRequest queryRequest, String userId) {
        HomeActivityQueryRequest qr = (queryRequest != null) ? queryRequest : new HomeActivityQueryRequest();

        int safePage = qr.getPage() != null ? qr.getPage() : 0;
        int safeSize = qr.getSize() != null ? qr.getSize() : 20;
        if (safeSize < 1) {
            safeSize = 20;
        }
        if (safeSize > 50) {
            safeSize = 50;
        }

        Pageable pageable = PageRequest.of(safePage, safeSize);

        boolean includePrivate = Boolean.TRUE.equals(qr.getIncludePrivate()) && userId != null;
        LocalDateTime endAfter = Boolean.TRUE.equals(qr.getShowEndedToday())
                ? LocalDate.now().atStartOfDay()
                : LocalDateTime.now();

        String status = "published";

        Page<Activity> activityPage = includePrivate
                ? activityRepository.findHomeActivities(userId, status, endAfter, pageable)
                : activityRepository.findHomePublicActivities(status, endAfter, pageable);

        List<Activity> activities = activityPage.getContent();
        List<ActivityVO> vos = activities.stream()
                .map(activity -> activityMapper.toVO(activity, userId))
                .collect(Collectors.toList());

        return new PageImpl<>(vos, pageable, activityPage.getTotalElements());
    }

    /**
     * 查询活动列表（支持筛选、搜索、分页）
     *
     * @param queryRequest 查询条件
     * @param userId       当前用户ID
     * @return 活动列表（分页）
     */
    public Page<ActivityVO> getActivityList(ActivityQueryRequest queryRequest, String userId) {
        log.info("查询活动列表");

        // 构建分页和排序
        Sort sort = buildSort(queryRequest.getSortBy(), queryRequest.getSortDirection());
        Pageable pageable = PageRequest.of(queryRequest.getPage(), queryRequest.getSize(), sort.and(Sort.by("id")));

        // 构建查询条件
        Specification<Activity> spec = buildSpecification(queryRequest, userId);

        // 查询数据
        Page<Activity> activityPage = activityRepository.findAll(spec, pageable);

        // 转换为VO
        return activityPage.map(activity -> activityMapper.toVO(activity, userId));
    }

    /**
     * 系统管理员查询活动列表（不含草稿/待发布）
     */
    public Page<ActivityVO> getSystemAdminActivityList(ActivityQueryRequest queryRequest, String userId) {
        log.info("系统管理员查询活动列表");

        ActivityQueryRequest qr = (queryRequest != null) ? queryRequest : new ActivityQueryRequest();

        Sort sort = buildSort(qr.getSortBy(), qr.getSortDirection());
        Pageable pageable = PageRequest.of(qr.getPage(), qr.getSize(), sort.and(Sort.by("id")));

        Specification<Activity> spec = (root, query, criteriaBuilder) -> {
            List<Predicate> predicates = new ArrayList<>();
            LocalDateTime now = LocalDateTime.now();

            // 排除已删除
            predicates.add(criteriaBuilder.isFalse(root.get("isDeleted")));

            // 不包含草稿/待发布
            predicates.add(criteriaBuilder.not(root.get("status").in("draft", "pending")));

            // 按状态筛选（支持中文状态标签与底层状态值）
            if (qr.getStatus() != null && !qr.getStatus().isEmpty()) {
                String status = qr.getStatus().trim();
                switch (status) {
                    case "cancelled":
                    case "已取消":
                        predicates.add(criteriaBuilder.equal(root.get("status"), "cancelled"));
                        break;
                    case "finished":
                    case "已结束":
                        predicates.add(criteriaBuilder.notEqual(root.get("status"), "cancelled"));
                        predicates.add(criteriaBuilder.lessThanOrEqualTo(root.get("endTime"), now));
                        break;
                    case "ongoing":
                    case "进行中":
                        predicates.add(criteriaBuilder.notEqual(root.get("status"), "cancelled"));
                        predicates.add(criteriaBuilder.lessThanOrEqualTo(root.get("startTime"), now));
                        predicates.add(criteriaBuilder.greaterThan(root.get("endTime"), now));
                        break;
                    case "upcoming":
                    case "即将开始":
                        predicates.add(criteriaBuilder.equal(root.get("status"), "published"));
                        predicates.add(criteriaBuilder.lessThanOrEqualTo(root.get("registerDeadline"), now));
                        predicates.add(criteriaBuilder.greaterThan(root.get("startTime"), now));
                        break;
                    case "registering":
                    case "报名中":
                        predicates.add(criteriaBuilder.equal(root.get("status"), "published"));
                        predicates.add(criteriaBuilder.greaterThan(root.get("registerDeadline"), now));
                        break;
                    case "published":
                    case "已发布":
                        predicates.add(criteriaBuilder.equal(root.get("status"), "published"));
                        break;
                    default:
                        predicates.add(criteriaBuilder.equal(root.get("status"), status));
                        break;
                }
            }

            // 按类型筛选
            if (qr.getType() != null && !qr.getType().isEmpty()) {
                predicates.add(criteriaBuilder.equal(root.get("type"), qr.getType()));
            }

            // 关键字搜索（标题、描述、地点）
            if (qr.getKeyword() != null && !qr.getKeyword().isEmpty()) {
                String keyword = "%" + qr.getKeyword() + "%";
                Predicate titleLike = criteriaBuilder.like(root.get("title"), keyword);
                Predicate descLike = criteriaBuilder.like(root.get("description"), keyword);
                Predicate placeLike = criteriaBuilder.like(root.get("place"), keyword);
                predicates.add(criteriaBuilder.or(titleLike, descLike, placeLike));
            }

            return criteriaBuilder.and(predicates.toArray(new Predicate[0]));
        };

        Page<Activity> activityPage = activityRepository.findAll(spec, pageable);
        return activityPage.map(activity -> activityMapper.toVO(activity, userId));
    }

    /**
     * 查询“我管理的”活动（当前用户在 administrators JSON 数组中）
     */
    public Page<ActivityVO> getManagedActivities(Integer page, Integer size, String userId) {
        int safePage = page != null ? page : 0;
        int safeSize = size != null ? size : 10;

        if (userId == null) {
            return new PageImpl<>(java.util.Collections.emptyList(), PageRequest.of(safePage, safeSize), 0);
        }
        // Native SQL uses snake_case columns; avoid Spring Data appending "order by a.createdAt" which breaks in MySQL.
        // Sorting is handled in the native query (ORDER BY a.created_at DESC).
        Pageable pageable = PageRequest.of(safePage, safeSize);

        Page<Activity> activityPage = activityRepository.findManagedActivities(userId, pageable);
        return activityPage.map(activity -> activityMapper.toVO(activity, userId));
    }

    /**
     * 查询活动详情
     *
     * @param activityId 活动ID
     * @param userId     当前用户ID
     * @return 活动详情
     */
    public ActivityVO getActivityDetail(String activityId, String userId, String shareToken, boolean fromShare) {
        log.debug("查询活动详情");

        // 查询活动
        Activity activity = activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        if (Boolean.TRUE.equals(activity.getIsHidden()) && !canManageHiddenActivity(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "活动已下架，暂不可查看");
        }

        // 检查私密活动的访问权限
        if (Boolean.FALSE.equals(activity.getIsPublic())) {
            privateActivityAccessChecker.checkCanView(activity, userId, shareToken, fromShare);
        }

        ActivityVO result = activityMapper.toVO(activity, userId);
        // 旧记录中可能保留过期的 joined。读取时只修正返回值，避免 GET 写入历史数据。
        capacity.load(activity).applyToView(result);
        return result;
    }

    /**
     * 更新活动
     *
     * @param activityId 活动ID
     * @param request    更新请求
     * @param userId     当前用户ID
     * @return 活动详情
     */
    @Transactional
    public ActivityVO updateActivity(String activityId, UpdateActivityRequest request, String userId) {
        log.debug("更新活动");

        // 查询活动
        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        permissions.requireEdit(activity, userId, request);

        // 验证时间有效性（如果有更新时间）
        LocalDateTime startTime = request.getStartTime() != null ? request.getStartTime() : activity.getStartTime();
        LocalDateTime endTime = request.getEndTime() != null ? request.getEndTime() : activity.getEndTime();
        LocalDateTime registerDeadline = request.getRegisterDeadline() != null ?
                request.getRegisterDeadline() : activity.getRegisterDeadline();
        validateActivityTime(startTime, endTime, registerDeadline);

        // 更新活动信息
        // 记录关键字段旧值，用于判断是否需要通知已报名用户
        LocalDateTime oldStartTime = activity.getStartTime();
        LocalDateTime oldEndTime = activity.getEndTime();
        LocalDateTime oldRegisterDeadline = activity.getRegisterDeadline();
        String oldPlace = activity.getPlace();
        String oldAddress = activity.getAddress();
        var oldLatitude = activity.getLatitude();
        var oldLongitude = activity.getLongitude();
        Boolean oldNeedCheckin = activity.getNeedCheckin();

        boolean wasEnded = ActivityRecapService.normallyEnded(activity);
        activityMapper.updateEntity(activity, request);
        if (wasEnded && !ActivityRecapService.normallyEnded(activity)) {
            activityRecapService.stopForActivity(activityId);
        }
        if (request.getGroups() != null || Boolean.FALSE.equals(request.getHasGroups())) {
            // 编辑表单携带的 joined 可能早于最近的报名或取消。
            capacity.load(activity).apply();
        }
        if (Boolean.FALSE.equals(activity.getIsPublic()) && (activity.getShareToken() == null || activity.getShareToken().isBlank())) {
            activity.setShareToken(generateShareToken());
        }

        // 保存更新
        Activity updatedActivity = activityRepository.save(activity);

        log.info("活动更新成功，活动ID: {}", activityId);

        // 活动关键字段发生变化：通知已通过审核的报名用户（仅在 notifyUsers=true 时）
        try {
            boolean locationChanged = !Objects.equals(oldPlace, updatedActivity.getPlace())
                    || !Objects.equals(oldAddress, updatedActivity.getAddress())
                    || !Objects.equals(oldLatitude, updatedActivity.getLatitude())
                    || !Objects.equals(oldLongitude, updatedActivity.getLongitude());
            boolean changed = !Objects.equals(oldStartTime, updatedActivity.getStartTime())
                    || !Objects.equals(oldEndTime, updatedActivity.getEndTime())
                    || !Objects.equals(oldRegisterDeadline, updatedActivity.getRegisterDeadline())
                    || locationChanged
                    || !Objects.equals(oldNeedCheckin, updatedActivity.getNeedCheckin());

            if (changed) {
                log.info("活动时间或地点等关键设置变更 activityId={} actor={}", activityId, userId);
            }
            if (changed && Boolean.TRUE.equals(updatedActivity.getNotifyUsers())) {
                List<String> changedParts = new ArrayList<>();
                if (!Objects.equals(oldStartTime, updatedActivity.getStartTime()) || !Objects.equals(oldEndTime, updatedActivity.getEndTime())) {
                    changedParts.add("时间");
                }
                if (!Objects.equals(oldRegisterDeadline, updatedActivity.getRegisterDeadline())) {
                    changedParts.add("报名截止时间");
                }
                if (locationChanged) {
                    changedParts.add("地点");
                }
                if (!Objects.equals(oldNeedCheckin, updatedActivity.getNeedCheckin())) {
                    changedParts.add("签到设置");
                }

                String changeLine = changedParts.isEmpty() ? "" : ("变更：" + String.join("、", changedParts) + "。\n");
                String checkinLine = Boolean.TRUE.equals(updatedActivity.getNeedCheckin())
                        ? "签到：开始前30分钟开放，至活动结束。"
                        : "签到：本活动无需签到。";

                String content = String.format(
                        "%s活动《%s》信息已更新。\n时间：%s - %s\n地点：%s%s\n%s",
                        changeLine,
                        updatedActivity.getTitle(),
                        updatedActivity.getStartTime(),
                        updatedActivity.getEndTime(),
                        updatedActivity.getPlace() == null ? "" : updatedActivity.getPlace(),
                        updatedActivity.getAddress() == null ? "" : ("（" + updatedActivity.getAddress() + "）"),
                        checkinLine
                );

                List<String> approvedUserIds = registrationRepository.findUserIdsByActivityIdAndStatus(updatedActivity.getId(), "approved");
                if (approvedUserIds != null) {
                    for (String uid : approvedUserIds) {
                        if (uid == null || uid.isBlank()) continue;
                        messageService.createMessage(uid, "activity_updated", "活动信息更新", content, updatedActivity.getId());
                    }
                }
            }
        } catch (Exception e) {
            log.warn("send activity updated messages failed: {}", e.getMessage());
        }

        return activityMapper.toVO(updatedActivity, userId);
    }

    /**
     * 删除活动（软删除）
     *
     * @param activityId 活动ID
     * @param userId     当前用户ID
     */
    @Transactional
    public void deleteActivity(String activityId, String userId) {
        log.debug("删除活动");

        // 查询活动
        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        boolean isOrganizer = activity.getOrganizerId().equals(userId);
        boolean isSystemAdmin = systemAdminAccessChecker.isSystemAdmin(userId);
        if (!isOrganizer && !isSystemAdmin) {
            throw new BusinessException(PERMISSION_DENIED, "无权删除此活动");
        }

        if (ActivityStatusUtils.isActivityFinished(activity)) {
            throw new BusinessException(INVALID_OPERATION, "活动已结束，无法删除");
        }

        if (!"draft".equals(activity.getStatus()) && !"cancelled".equals(activity.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "仅草稿或已取消活动可删除");
        }

        // 软删除
        activityRecapService.stopForActivity(activityId);
        activity.setIsDeleted(true);
        activityRepository.save(activity);

        log.info("活动删除成功，活动ID: {}", activityId);
    }

    /**
     * 系统管理员更新活动下架状态。
     */
    @Transactional
    public ActivityVO updateActivityHidden(String activityId, boolean hidden, String userId) {
        systemAdminAccessChecker.checkIsSystemAdmin(userId);

        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        activity.setIsHidden(hidden);
        if (hidden) {
            activityRecapService.stopForActivity(activityId);
        }
        Activity savedActivity = activityRepository.save(activity);
        log.warn("系统管理员更新活动下架状态，userId={}, activityId={}, hidden={}", userId, activityId, hidden);
        return activityMapper.toVO(savedActivity, userId);
    }

    /**
     * 系统管理员物理删除活动及其关联数据。
     */
    @Transactional
    public void physicalDeleteActivity(String activityId, String confirmTitle, String userId) {
        systemAdminAccessChecker.checkIsSystemAdmin(userId);

        Activity activity = activityRepository.findForPhysicalDeletion(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        String expectedTitle = activity.getTitle() != null ? activity.getTitle().trim() : "";
        String actualTitle = confirmTitle != null ? confirmTitle.trim() : "";
        if (expectedTitle.isEmpty() || !expectedTitle.equals(actualTitle)) {
            throw new BusinessException(INVALID_PARAM, "确认标题与活动标题不一致");
        }

        activityRecapService.stopForActivity(activityId);
        activityRecapService.deleteForActivity(activityId);

        verifications.deleteByActivityId(activityId);
        checkinRepository.deleteByActivityId(activityId);
        registrationRepository.deleteByActivityId(activityId);
        reviewRepository.deleteByActivityId(activityId);
        favoriteRepository.deleteByActivityId(activityId);
        messageRepository.deleteByActivityId(activityId);
        activityRepository.delete(activity);

        log.warn("系统管理员物理删除活动完成，userId={}, activityId={}", userId, activityId);
    }

    /**
     * 发布活动
     *
     * @param activityId 活动ID
     * @param userId     当前用户ID
     * @return 活动详情
     */
    @Transactional
    public ActivityVO publishActivity(String activityId, String userId) {
        log.debug("发布活动");

        // 查询活动
        Activity activity = activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        // 权限校验
        if (!activity.getOrganizerId().equals(userId)) {
            throw new BusinessException(PERMISSION_DENIED, "无权发布此活动");
        }

        // 检查状态
        if ("published".equals(activity.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "活动已发布");
        }

        // 更新状态
        activity.setStatus("published");
        activity.setActualPublishTime(LocalDateTime.now());
        activityRepository.save(activity);

        log.info("活动发布成功，活动ID: {}", activityId);

        return activityMapper.toVO(activity, userId);
    }

    /**
     * 取消活动
     *
     * @param activityId 活动ID
     * @param userId     当前用户ID
     * @return 活动详情
     */
    @Transactional
    public ActivityVO cancelActivity(String activityId, String userId) {
        log.debug("取消活动");

        // 查询活动
        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));

        boolean isOrganizer = activity.getOrganizerId().equals(userId);
        boolean isSystemAdmin = systemAdminAccessChecker.isSystemAdmin(userId);
        if (!isOrganizer && !isSystemAdmin) {
            throw new BusinessException(PERMISSION_DENIED, "无权取消此活动");
        }

        // 检查状态
        if ("cancelled".equals(activity.getStatus())) {
            throw new BusinessException(INVALID_OPERATION, "活动已取消");
        }
        if (ActivityStatusUtils.isActivityFinished(activity)) {
            throw new BusinessException(INVALID_OPERATION, "活动已结束，无法取消");
        }

        // 更新状态
        activityRecapService.stopForActivity(activityId);
        activity.setStatus("cancelled");
        Activity savedActivity = activityRepository.save(activity);

        log.info("活动取消成功，活动ID: {}", activityId);

        try {
            List<String> userIds = registrationRepository.findUserIdsByActivityIdAndStatusIn(
                    savedActivity.getId(),
                    List.of("approved", "pending")
            );
            if (userIds != null && !userIds.isEmpty()) {
                String timePart = String.format("%s - %s",
                        savedActivity.getStartTime(),
                        savedActivity.getEndTime());
                String placePart = savedActivity.getPlace() == null ? "" : savedActivity.getPlace();
                String addressPart = savedActivity.getAddress() == null ? "" : "（" + savedActivity.getAddress() + "）";

                String title = savedActivity.getTitle() == null ? "" : savedActivity.getTitle();
                String content = String.format(
                        "很抱歉，您报名的活动《%s》已被取消。\n时间：%s\n地点：%s%s\n如有疑问请联系活动组织者。",
                        title,
                        timePart,
                        placePart,
                        addressPart
                );

                for (String uid : userIds) {
                    if (uid == null || uid.isBlank()) {
                        continue;
                    }
                    messageService.createMessage(uid, "activity_cancelled", "活动取消通知", content, savedActivity.getId());
                }
            }
        } catch (Exception e) {
            log.warn("send activity cancelled messages failed: {}", e.getMessage());
        }

        return activityMapper.toVO(savedActivity, userId);
    }

    /**
     * 验证活动时间的有效性
     *
     * @param startTime        开始时间
     * @param endTime          结束时间
     * @param registerDeadline 报名截止时间
     */
    private void validateActivityTime(LocalDateTime startTime, LocalDateTime endTime, LocalDateTime registerDeadline) {
        if (startTime == null || endTime == null) {
            throw new BusinessException(INVALID_PARAMETER, "活动开始时间和结束时间不能为空");
        }

        // 结束时间必须晚于开始时间
        if (!endTime.isAfter(startTime)) {
            throw new BusinessException(INVALID_PARAMETER, "活动结束时间必须晚于开始时间");
        }

        // 报名截止时间必须早于开始时间
        if (registerDeadline != null && !registerDeadline.isBefore(startTime)) {
            throw new BusinessException(INVALID_PARAMETER, "报名截止时间必须早于活动开始时间");
        }
    }

    /**
     * 构建排序规则
     *
     * @param sortBy        排序字段
     * @param sortDirection 排序方向
     * @return Sort对象
     */
    private Sort buildSort(String sortBy, String sortDirection) {
        Sort.Direction direction = "desc".equalsIgnoreCase(sortDirection) ?
                Sort.Direction.DESC : Sort.Direction.ASC;

        // 映射排序字段
        String field = switch (sortBy) {
            case "createdAt" -> "createdAt";
            case "joined" -> "joined";
            default -> "startTime";
        };

        return Sort.by(direction, field);
    }

    /**
     * 构建查询条件
     *
     * @param queryRequest 查询请求
     * @param userId       当前用户ID
     * @return Specification
     */
    private Specification<Activity> buildSpecification(ActivityQueryRequest queryRequest, String userId) {
        return (root, query, criteriaBuilder) -> {
            List<Predicate> predicates = new ArrayList<>();

            // 排除已删除
            predicates.add(criteriaBuilder.isFalse(root.get("isDeleted")));

            // 仅本人查询自己发起的活动时开放管理视图。不能靠指定组织者或 isPublic=false 查看私密活动。
            boolean own = userId != null && !userId.isBlank() && userId.equals(queryRequest.getOrganizerId());
            if (!own) {
                predicates.add(criteriaBuilder.isFalse(root.get("isHidden")));
                predicates.add(criteriaBuilder.isTrue(root.get("isPublic")));
                predicates.add(root.get("status").in("published", "ongoing", "finished", "ended"));
            }

            // 按类型筛选
            if (queryRequest.getType() != null && !queryRequest.getType().isEmpty()) {
                predicates.add(criteriaBuilder.equal(root.get("type"), queryRequest.getType()));
            }

            // 按状态筛选
            if (queryRequest.getStatus() != null && !queryRequest.getStatus().isEmpty()) {
                predicates.add(criteriaBuilder.equal(root.get("status"), queryRequest.getStatus()));
            }

            // 按公开/私密筛选
            if (queryRequest.getIsPublic() != null) {
                predicates.add(criteriaBuilder.equal(root.get("isPublic"), queryRequest.getIsPublic()));
            }

            // 按组织者筛选
            if (queryRequest.getOrganizerId() != null && !queryRequest.getOrganizerId().isEmpty()) {
                predicates.add(criteriaBuilder.equal(root.get("organizerId"), queryRequest.getOrganizerId()));
            }

            // 关键字搜索（标题、描述、地点）
            if (queryRequest.getKeyword() != null && !queryRequest.getKeyword().isEmpty()) {
                String keyword = "%" + queryRequest.getKeyword() + "%";
                Predicate titleLike = criteriaBuilder.like(root.get("title"), keyword);
                Predicate descLike = criteriaBuilder.like(root.get("description"), keyword);
                Predicate placeLike = criteriaBuilder.like(root.get("place"), keyword);
                predicates.add(criteriaBuilder.or(titleLike, descLike, placeLike));
            }

            return criteriaBuilder.and(predicates.toArray(new Predicate[0]));
        };
    }

    private boolean matchesActivityFilters(Activity activity, ActivityQueryRequest queryRequest) {
        if (activity == null || queryRequest == null) {
            return true;
        }

        if (queryRequest.getType() != null && !queryRequest.getType().isEmpty()
                && !Objects.equals(queryRequest.getType(), activity.getType())) {
            return false;
        }

        if (queryRequest.getStatus() != null && !queryRequest.getStatus().isEmpty()
                && !Objects.equals(queryRequest.getStatus(), activity.getStatus())) {
            return false;
        }

        if (queryRequest.getKeyword() != null && !queryRequest.getKeyword().isEmpty()) {
            String keyword = queryRequest.getKeyword();
            boolean matched = (activity.getTitle() != null && activity.getTitle().contains(keyword))
                    || (activity.getDescription() != null && activity.getDescription().contains(keyword))
                    || (activity.getPlace() != null && activity.getPlace().contains(keyword));
            if (!matched) {
                return false;
            }
        }

        return true;
    }

    private boolean canManageHiddenActivity(Activity activity, String userId) {
        if (activity == null || userId == null || userId.isBlank()) {
            return false;
        }
        if (systemAdminAccessChecker.isSystemAdmin(userId)) {
            return true;
        }
        if (userId.equals(activity.getOrganizerId())) {
            return true;
        }
        String administrators = activity.getAdministrators();
        return administrators != null && administrators.contains("\"" + userId + "\"");
    }

    private Comparator<Activity> buildComparator(String sortBy, String sortDirection) {
        Comparator<Activity> comparator = switch (sortBy) {
            case "createdAt" -> Comparator.comparing(Activity::getCreatedAt, Comparator.nullsLast(LocalDateTime::compareTo));
            case "joined" -> Comparator.comparing(Activity::getJoined, Comparator.nullsLast(Integer::compareTo));
            default -> Comparator.comparing(Activity::getStartTime, Comparator.nullsLast(LocalDateTime::compareTo));
        };

        boolean desc = "desc".equalsIgnoreCase(sortDirection);
        return desc ? comparator.reversed() : comparator;
    }

    private String generateShareToken() {
        byte[] bytes = new byte[24];
        SHARE_TOKEN_RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
}
