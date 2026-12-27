package com.activityassistant.mapper;

import com.activityassistant.dto.request.CreateActivityRequest;
import com.activityassistant.dto.request.UpdateActivityRequest;
import com.activityassistant.dto.response.ActivityVO;
import com.activityassistant.dto.response.UserSimpleVO;
import com.activityassistant.model.Activity;
import com.activityassistant.model.User;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.UserRepository;
import com.activityassistant.service.IdGeneratorService;
import com.activityassistant.util.ActivityStatusUtils;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * 活动实体和VO转换工具
 *
 * @author Claude
 * @since 2025-11-10
 */
@Slf4j
@Component
public class ActivityMapper {

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private RegistrationRepository registrationRepository;

    @Autowired
    private IdGeneratorService idGeneratorService;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private com.activityassistant.service.ActivityPermissions permissions;

    /**
     * Activity转ActivityVO
     *
     * @param activity  活动实体
     * @param userId    当前用户ID（用于判断是否为组织者/管理员）
     * @return ActivityVO
     */
    public ActivityVO toVO(Activity activity, String userId) {
        if (activity == null) {
            return null;
        }

        // 获取组织者信息
        User organizer = userRepository.findById(activity.getOrganizerId()).orElse(null);

        // 解析管理员列表
        List<UserSimpleVO> administratorList = parseAdministrators(activity.getAdministrators());

        // 【修复】确保total和joined字段不为null,防止前端校验失败
        Integer total = activity.getTotal();
        Integer joined = activity.getJoined();

        // 防御性处理:如果total为null或<=0,使用默认值1
        if (total == null || total <= 0) {
            log.warn("活动ID={} 的total值异常: {}, 使用默认值1", activity.getId(), total);
            total = 1;
        }

        // 防御性处理:如果joined为null,使用默认值0
        if (joined == null) {
            joined = 0;
        }

        // 【动态计算活动状态】
        // 使用工具类动态计算活动的实际状态，而不是直接使用数据库中的status字段
        // 这样确保前端获取到的状态总是准确的，解决了前后端状态不一致的问题
        String dynamicStatus = ActivityStatusUtils.calculateActivityStatus(activity);
        log.debug("活动 {} 状态：数据库={}, 动态计算={}", activity.getId(), activity.getStatus(), dynamicStatus);

        ActivityVO.ActivityVOBuilder builder = ActivityVO.builder()
                .serverTime(java.time.LocalDateTime.now(java.time.ZoneId.of("Asia/Shanghai")))
                .id(activity.getId())
                .title(activity.getTitle())
                .desc(activity.getDesc())
                .seriesId(activity.getSeriesId())
                .sourceActivityId(activity.getSourceActivityId())
                .description(activity.getDescription())
                .requirements(activity.getRequirements())
                .organizerId(activity.getOrganizerId())
                .image(activity.getImage())
                .hasGroups(activity.getHasGroups())
                .type(activity.getType())
                .status(dynamicStatus)  // 使用动态计算的状态，而不是 activity.getStatus()
                .startTime(activity.getStartTime())
                .endTime(activity.getEndTime())
                .registerDeadline(activity.getRegisterDeadline())
                .place(activity.getPlace())
                .address(activity.getAddress())
                .latitude(activity.getLatitude())
                .longitude(activity.getLongitude())
                .checkinRadius(activity.getCheckinRadius())
                .needCheckin(activity.getNeedCheckin())
                .total(total) // 使用验证后的total
                .joined(joined) // 使用验证后的joined
                .minParticipants(activity.getMinParticipants())
                .fee(activity.getFee())
                .feeType(activity.getFeeType())
                .needReview(activity.getNeedReview())
                .notifyUsers(activity.getNotifyUsers())
                .isPublic(activity.getIsPublic())
                .isHidden(activity.getIsHidden())
                .isDeleted(activity.getIsDeleted())
                .groups(activity.getGroups())
                .administrators(administratorList)
                .customFields(activity.getCustomFields())
                .descriptionFields(activity.getDescriptionFields())
                .scheduledPublishTime(activity.getScheduledPublishTime())
                .actualPublishTime(activity.getActualPublishTime())
                .isRecurring(activity.getIsRecurring())
                .recurringConfig(activity.getRecurringConfig())
                .createdAt(activity.getCreatedAt())
                .updatedAt(activity.getUpdatedAt());

        // 设置组织者信息
        if (organizer != null) {
            builder.organizerName(organizer.getNickname())
                    .organizerAvatar(organizer.getAvatar());
        }

        // 设置当前用户与活动的关系
        if (userId != null) {
            boolean organizerUser = userId.equals(activity.getOrganizerId());
            boolean admin = isUserInAdminList(activity.getAdministrators(), userId);
            builder.isOrganizer(organizerUser).isAdmin(admin);
            // “已报名”口径：只认审核通过（pending 不算已报名）
            var mine = registrationRepository.findByActivityIdAndUserId(activity.getId(), userId).orElse(null);
            boolean approved = mine != null && "approved".equals(mine.getStatus());
            builder.isRegistered(approved);
            if (organizerUser || (admin && permissions.access(activity, userId).lists())) {
                builder.whitelist(activity.getWhitelist()).blacklist(activity.getBlacklist());
            }
            if (organizerUser || admin || approved) {
                builder.organizerPhone(activity.getOrganizerPhone()).organizerWechat(activity.getOrganizerWechat());
            }
            if (mine != null) {
                builder.registrationStatus(mine.getStatus());
                builder.myRegistration(new ActivityVO.MyRegistration(mine.getId(), activity.getId(),
                        mine.getGroupId(), mine.getStatus(), mine.attendanceStatus(), mine.attendanceTime(),
                        approved && Boolean.TRUE.equals(activity.getNeedCheckin())
                                ? mine.getVerificationStatus() : null));
            }
        }

        return builder.build();
    }

    /**
     * Activity转ActivityVO（不带用户关系）
     *
     * @param activity 活动实体
     * @return ActivityVO
     */
    public ActivityVO toVO(Activity activity) {
        return toVO(activity, null);
    }

    /**
     * CreateActivityRequest转Activity实体
     *
     * @param request     创建活动请求
     * @param organizerId 组织者ID
     * @return Activity
     */
    public Activity toEntity(CreateActivityRequest request, String organizerId) {
        if (request == null) {
            return null;
        }

        // 【修复1】：支持前端传递的status字段
        // 如果前端传递了status，使用前端的值；否则默认为pending
        String status = request.getStatus() != null ? request.getStatus() : "pending";

        // 【修复2】：验证并修正total值
        // 确保total至少为1，防止出现"满员"误判
        Integer total = request.getTotal();
        if (total == null || total <= 0) {
            log.warn("活动total值异常：{}, 已自动修正为1", total);
            total = 1; // 默认最少1人
        }

        return Activity.builder()
                .id(idGeneratorService.generateActivityId())
                .title(request.getTitle())
                .desc(request.getDesc())
                .sourceActivityId(request.getSourceActivityId())
                .description(request.getDescription())
                .requirements(request.getRequirements())
                .organizerId(organizerId)
                .organizerPhone(request.getOrganizerPhone())
                .organizerWechat(request.getOrganizerWechat())
                .image(request.getImage())
                .hasGroups(request.getHasGroups() != null ? request.getHasGroups() : false)
                .type(request.getType())
                .status(status) // 使用前端传递的status或默认值
                .startTime(request.getStartTime())
                .endTime(request.getEndTime())
                .registerDeadline(request.getRegisterDeadline())
                .place(request.getPlace())
                .address(request.getAddress())
                .latitude(request.getLatitude())
                .longitude(request.getLongitude())
                .checkinRadius(request.getCheckinRadius() != null ? request.getCheckinRadius() : 500)
                .needCheckin(request.getNeedCheckin() != null ? request.getNeedCheckin() : true)
                .total(total) // 使用验证后的total值
                .joined(0) // 初始已报名人数为0
                .minParticipants(request.getMinParticipants() != null ? request.getMinParticipants() : 1)
                .fee(request.getFee() != null ? request.getFee() : java.math.BigDecimal.ZERO)
                .feeType(request.getFeeType() != null ? request.getFeeType() : "free")
                .needReview(request.getNeedReview() != null ? request.getNeedReview() : false)
                .notifyUsers(request.getNotifyUsers() != null ? request.getNotifyUsers() : false)
                .isPublic(request.getIsPublic() != null ? request.getIsPublic() : true)
                .isHidden(false)
                .isDeleted(false)
                // 新创建/复制的活动初始无人报名：确保 groups 内每个分组 joined=0，避免出现“3/12”或“/12”
                .groups(sanitizeGroupsForCreate(request.getGroups()))
                .administrators(null) // 初始管理员为空
                .whitelist(request.getWhitelist())
                .blacklist(request.getBlacklist())
                .customFields(request.getCustomFields())
                .descriptionFields(validateDescriptions(request.getDescriptionFields()))
                .scheduledPublishTime(request.getScheduledPublishTime())
                .actualPublishTime(null)
                .isRecurring(request.getIsRecurring() != null ? request.getIsRecurring() : false)
                .recurringGroupId(null)
                .recurringConfig(request.getRecurringConfig())
                .build();
    }

    /**
     * 创建活动时清洗 groups JSON：强制每个分组 joined=0
     *
     * 说明：joined 会随着报名/取消/审核动态变化，新活动不应带入旧数据；同时 joined 缺失会导致前端展示为“/12”。
     */
    private String sanitizeGroupsForCreate(String groupsJson) {
        if (groupsJson == null) {
            return null;
        }
        String trimmed = groupsJson.trim();
        if (trimmed.isEmpty() || "null".equalsIgnoreCase(trimmed)) {
            return groupsJson;
        }

        try {
            List<Map<String, Object>> groups = objectMapper.readValue(
                    groupsJson,
                    new TypeReference<List<Map<String, Object>>>() {}
            );

            if (groups == null || groups.isEmpty()) {
                return groupsJson;
            }

            for (Map<String, Object> group : groups) {
                if (group == null) {
                    continue;
                }
                group.put("joined", 0);
            }

            return objectMapper.writeValueAsString(groups);
        } catch (Exception e) {
                    log.warn("创建活动时清洗分组失败，保留原值，异常类型={}", e.getClass().getSimpleName());
            return groupsJson;
        }
    }

    /**
     * 用UpdateActivityRequest更新Activity实体
     *
     * @param activity 原活动实体
     * @param request  更新请求
     */
    public void updateEntity(Activity activity, UpdateActivityRequest request) {
        if (request == null || activity == null) {
            return;
        }

        if (request.getTitle() != null) {
            activity.setTitle(request.getTitle());
        }
        if (request.getDesc() != null) {
            activity.setDesc(request.getDesc());
        }
        if (request.getDescription() != null) {
            activity.setDescription(request.getDescription());
        }
        if (request.getRequirements() != null) {
            activity.setRequirements(request.getRequirements());
        }
        if (request.getOrganizerPhone() != null) {
            activity.setOrganizerPhone(request.getOrganizerPhone());
        }
        if (request.getOrganizerWechat() != null) {
            activity.setOrganizerWechat(request.getOrganizerWechat());
        }
        if (request.getImage() != null) {
            activity.setImage(request.getImage());
        }
        if (request.getHasGroups() != null) {
            activity.setHasGroups(request.getHasGroups());
        }
        if (request.getType() != null) {
            activity.setType(request.getType());
        }
        if (request.getStartTime() != null) {
            activity.setStartTime(request.getStartTime());
        }
        if (request.getEndTime() != null) {
            activity.setEndTime(request.getEndTime());
        }
        if (request.getRegisterDeadline() != null) {
            activity.setRegisterDeadline(request.getRegisterDeadline());
        }
        if (request.getPlace() != null) {
            activity.setPlace(request.getPlace());
        }
        if (request.getAddress() != null) {
            activity.setAddress(request.getAddress());
        }
        if (request.getLatitude() != null) {
            activity.setLatitude(request.getLatitude());
        }
        if (request.getLongitude() != null) {
            activity.setLongitude(request.getLongitude());
        }
        if (request.getCheckinRadius() != null) {
            activity.setCheckinRadius(request.getCheckinRadius());
        }
        if (request.getNeedCheckin() != null) {
            activity.setNeedCheckin(request.getNeedCheckin());
        }
        if (request.getTotal() != null) {
            activity.setTotal(request.getTotal());
        }
        if (request.getMinParticipants() != null) {
            activity.setMinParticipants(request.getMinParticipants());
        }
        if (request.getFee() != null) {
            activity.setFee(request.getFee());
        }
        if (request.getFeeType() != null) {
            activity.setFeeType(request.getFeeType());
        }
        if (request.getNeedReview() != null) {
            activity.setNeedReview(request.getNeedReview());
        }
        if (request.getNotifyUsers() != null) {
            activity.setNotifyUsers(request.getNotifyUsers());
        }
        if (request.getIsPublic() != null) {
            activity.setIsPublic(request.getIsPublic());
        }
        if (Boolean.FALSE.equals(request.getHasGroups())) {
            activity.setGroups(null);
        } else if (request.getGroups() != null) {
            activity.setGroups(request.getGroups());
        }
        if (request.getDescriptionFields() != null) {
            activity.setDescriptionFields(validateDescriptions(request.getDescriptionFields()));
        }
        if (request.getWhitelist() != null) {
            activity.setWhitelist(request.getWhitelist());
        }
        if (request.getBlacklist() != null) {
            activity.setBlacklist(request.getBlacklist());
        }
        if (request.getCustomFields() != null) {
            activity.setCustomFields(request.getCustomFields());
        }
    }

    private String validateDescriptions(String json) {
        if (json == null) return null;
        try {
            var fields = objectMapper.readTree(json);
            if (fields.isArray()) {
                for (var field : fields) {
                    if (!field.path("label").isTextual() || !field.path("value").isTextual()) {
                        throw invalidDescriptions();
                    }
                }
                return fields.toString();
            }
        } catch (JsonProcessingException ignored) {
            // 与结构错误统一提示。
        }
        throw invalidDescriptions();
    }

    private com.activityassistant.exception.BusinessException invalidDescriptions() {
        return new com.activityassistant.exception.BusinessException(
                com.activityassistant.constant.ErrorCode.INVALID_OPERATION, "自定义报名说明格式不正确");
    }

    /**
     * 解析管理员JSON字符串为UserSimpleVO列表
     *
     * @param administratorsJson 管理员ID列表的JSON字符串
     * @return UserSimpleVO列表
     */
    private List<UserSimpleVO> parseAdministrators(String administratorsJson) {
        if (administratorsJson == null || administratorsJson.trim().isEmpty() || "null".equals(administratorsJson)) {
            return Collections.emptyList();
        }

        try {
            // 解析JSON字符串为用户ID列表
            List<String> adminIds = objectMapper.readValue(administratorsJson, new TypeReference<List<String>>() {});

            if (adminIds == null || adminIds.isEmpty()) {
                return Collections.emptyList();
            }

            // 查询用户信息并转换为UserSimpleVO
            List<User> users = userRepository.findAllById(adminIds);

            return users.stream()
                    .map(user -> UserSimpleVO.builder()
                            .id(user.getId())
                            .nickname(user.getNickname())
                            .avatar(user.getAvatar())
                            .phone(user.getPhone())
                            .build())
                    .collect(Collectors.toList());
        } catch (JsonProcessingException e) {
            log.warn("解析管理员列表JSON失败，异常类型={}", e.getClass().getSimpleName());
            return Collections.emptyList();
        }
    }

    /**
     * 判断 userId 是否在 administrators JSON 列表中
     * administrators 字段存储格式：["userId1","userId2",...]
     */
    private boolean isUserInAdminList(String administratorsJson, String userId) {
        if (userId == null || administratorsJson == null || administratorsJson.trim().isEmpty() || "null".equals(administratorsJson)) {
            return false;
        }
        try {
            List<String> adminIds = objectMapper.readValue(administratorsJson, new TypeReference<List<String>>() {});
            return adminIds != null && adminIds.contains(userId);
        } catch (JsonProcessingException e) {
            log.warn("解析administrators JSON失败，异常类型={}", e.getClass().getSimpleName());
            return false;
        }
    }
}
