package com.activityassistant.mapper;

import com.activityassistant.dto.request.CreateRegistrationRequest;
import com.activityassistant.dto.response.RegistrationVO;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Registration;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.UserRepository;
import com.activityassistant.service.IdGeneratorService;
import com.activityassistant.service.AvatarUrlResolver;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * 报名实体和VO转换工具
 *
 * @author Claude
 * @since 2025-11-11
 */
@Component
public class RegistrationMapper {

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ActivityRepository activityRepository;

    @Autowired
    private IdGeneratorService idGeneratorService;

    @Autowired
    private AvatarUrlResolver avatarUrlResolver;

    /**
     * Registration转RegistrationVO（默认包含敏感信息）
     */
    public RegistrationVO toVO(Registration registration) {
        return toVO(registration, true);
    }

    /**
     * Registration转RegistrationVO（可控制是否包含敏感信息）
     *
     * @param includeSensitive 是否包含手机号/自定义字段等敏感信息
     */
    public RegistrationVO toVO(Registration registration, boolean includeSensitive) {
        if (registration == null) {
            return null;
        }

        User user = userRepository.findById(registration.getUserId()).orElse(null);
        Activity activity = activityRepository.findById(registration.getActivityId()).orElse(null);
        return toVO(registration, includeSensitive, user, activity);
    }

    public RegistrationVO toPersonalVO(Registration registration, User user, Activity activity,
                                        java.time.LocalDateTime now) {
        RegistrationVO vo = toVO(registration, true, user, activity);
        if (activity == null || Boolean.TRUE.equals(activity.getIsDeleted())
                || Boolean.TRUE.equals(activity.getIsHidden())
                || "draft".equals(activity.getStatus()) || "pending".equals(activity.getStatus())
                || !(Boolean.TRUE.equals(activity.getIsPublic()) || "approved".equals(registration.getStatus())
                     || "pending".equals(registration.getStatus()))) {
            return vo;
        }
        vo.setActivitySummary(new RegistrationVO.ActivitySummary(activity.getId(), activity.getTitle(),
                activity.getType(), activity.getImage(), activity.getStatus(), activity.getStartTime(),
                activity.getEndTime(), activity.getRegisterDeadline(), activity.getPlace(), activity.getTotal(),
                activity.getJoined(), activity.getNeedCheckin(), now));
        if ("approved".equals(registration.getStatus()) && Boolean.TRUE.equals(activity.getNeedCheckin())) {
            vo.setVerificationStatus(registration.getVerificationStatus());
        }
        return vo;
    }

    private RegistrationVO toVO(Registration registration, boolean includeSensitive, User user, Activity activity) {
        RegistrationVO.RegistrationVOBuilder builder = RegistrationVO.builder()
                .id(registration.getId())
                .activityId(registration.getActivityId())
                .groupId(registration.getGroupId())
                .userId(registration.getUserId())
                .name(registration.getName())
                .mobile(includeSensitive ? registration.getMobile() : null)
                .customData(includeSensitive ? registration.getCustomData() : null)
                .status(registration.getStatus())
                .registeredAt(registration.getRegisteredAt())
                .approvedAt(registration.getApprovedAt())
                .checkinStatus(registration.attendanceStatus())
                .checkinTime(registration.attendanceTime());

        if (user != null) {
            builder.userNickname(user.getNickname())
                    .userAvatar(avatarUrlResolver.toDisplayUrl(user.getAvatar()));
        }

        if (activity != null) {
            builder.activityTitle(activity.getTitle()).activityStartTime(activity.getStartTime())
                    .activityStatus(activity.getStatus()).activityDeleted(activity.getIsDeleted())
                    .activityType(activity.getType());
        }

        // TODO: 设置分组名称（需要解析activity的groups JSON）
        builder.groupName(null);

        return builder.build();
    }

    /**
     * CreateRegistrationRequest转Registration实体
     */
    public Registration toEntity(CreateRegistrationRequest request, String userId) {
        if (request == null) {
            return null;
        }

        return Registration.builder()
                .id(idGeneratorService.generateRegistrationId())
                .activityId(request.getActivityId())
                .groupId(request.getGroupId())
                .userId(userId)
                .name(request.getName())
                .mobile(request.getMobile())
                .customData(request.getCustomData())
                .status("pending")
                .checkinStatus("pending")
                .build();
    }
}

