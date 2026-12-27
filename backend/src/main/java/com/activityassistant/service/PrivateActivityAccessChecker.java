package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import com.activityassistant.model.Activity;
import com.activityassistant.security.SystemAdminAccessChecker;
import com.activityassistant.repository.RegistrationRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.time.LocalDateTime;
import java.util.List;

import static com.activityassistant.constant.ErrorCode.PERMISSION_DENIED;

/**
 * 私密活动访问校验（前后端一致的“凭分享可访问”规则）
 */
@Component
@RequiredArgsConstructor
public class PrivateActivityAccessChecker {

    private static final List<String> RELATED_REGISTRATION_STATUSES = List.of("approved", "pending");

    private final RegistrationRepository registrationRepository;
    private final SystemAdminAccessChecker systemAdminAccessChecker;

    public boolean isRelatedUser(Activity activity, String userId) {
        if (activity == null || userId == null) {
            return false;
        }

        // 系统管理员：可视为“相关”
        if (systemAdminAccessChecker.isSystemAdmin(userId)) {
            return true;
        }

        // 1) 组织者
        if (userId.equals(activity.getOrganizerId())) {
            return true;
        }

        // 2) 管理员（JSON字符串包含）
        if (activity.getAdministrators() != null && activity.getAdministrators().contains("\"" + userId + "\"")) {
            return true;
        }

        // 3) 已报名用户（pending/approved）
        return registrationRepository.existsByActivityIdAndUserIdAndStatusIn(
                activity.getId(), userId, RELATED_REGISTRATION_STATUSES
        );
    }

    // 旧版小程序提交时没有邀请参数。同一登录会话验证过的入口短期有效，
    // 不保存原始登录凭据；单机重启后需要重新打开邀请。
    private record Session(String activityId, String userId, String login) {}
    private record Grant(String invitation, Instant expires) {}
    private final Map<Session, Grant> grants = new LinkedHashMap<>();

    private Session session(Activity activity, String userId) {
        if (!(RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attrs)) return null;
        String auth = attrs.getRequest().getHeader("Authorization");
        if (auth == null || auth.isBlank()) return null;
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(auth.getBytes(StandardCharsets.UTF_8));
            return new Session(activity.getId(), userId, HexFormat.of().formatHex(digest));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private boolean ended(Activity activity) {
        return "finished".equals(activity.getStatus()) || "cancelled".equals(activity.getStatus())
                || activity.getEndTime() == null || !LocalDateTime.now().isBefore(activity.getEndTime());
    }

    private boolean valid(Activity activity, String token) {
        return token != null && !token.isBlank() && token.equals(activity.getShareToken())
                && !ended(activity) && !Boolean.TRUE.equals(activity.getIsHidden())
                && !Boolean.TRUE.equals(activity.getIsDeleted())
                && ("published".equals(activity.getStatus()) || "ongoing".equals(activity.getStatus()));
    }

    private synchronized void remember(Session key, String token) {
        if (key == null) return;
        if (token == null) {
            grants.remove(key);
            return;
        }
        if (grants.size() >= 4096) grants.remove(grants.keySet().iterator().next());
        grants.put(key, new Grant(token, Instant.now().plusSeconds(900)));
    }

    private synchronized boolean hasGrant(Activity activity, Session key) {
        Grant grant = grants.get(key);
        if (grant == null) return false;
        if (Instant.now().isBefore(grant.expires()) && valid(activity, grant.invitation())) return true;
        grants.remove(key);
        return false;
    }

    public void checkCanView(Activity activity, String userId, String shareToken, boolean fromShare) {
        if (userId == null || userId.isBlank()) throw new BusinessException(PERMISSION_DENIED, "请先登录后查看该活动");
        if (isRelatedUser(activity, userId)) return;
        Session key = session(activity, userId);
        if (!valid(activity, shareToken)) {
            remember(key, null);
            if (ended(activity)) {
                throw new BusinessException(PERMISSION_DENIED, fromShare
                        ? "该活动已结束，当前分享链接已失效。" : "该私密活动已结束，仅活动相关人员可继续查看。");
            }
            throw new BusinessException(PERMISSION_DENIED, "分享链接无效，请联系活动组织者确认入口。");
        }
        remember(key, shareToken);
    }

    public void checkCanRegister(Activity activity, String userId, String token) {
        if (userId == null || userId.isBlank()) throw new BusinessException(PERMISSION_DENIED, "请先登录");
        if (isRelatedUser(activity, userId)) return;
        Session key = session(activity, userId);
        // 只有完全省略口令的旧请求可以使用凭据，显式传入旧口令时不能回退。
        if (token == null ? hasGrant(activity, key) : valid(activity, token)) return;
        remember(key, null);
        throw new BusinessException(PERMISSION_DENIED, "活动入口已失效，请重新打开邀请后报名");
    }

    public boolean canReadMembers(Activity activity, String userId, String token) {
        if (!Boolean.FALSE.equals(activity.getIsPublic())) return true;
        if (userId == null || userId.isBlank()) return false;
        return isRelatedUser(activity, userId) || (token != null
                ? valid(activity, token) : hasGrant(activity, session(activity, userId)));
    }
}
