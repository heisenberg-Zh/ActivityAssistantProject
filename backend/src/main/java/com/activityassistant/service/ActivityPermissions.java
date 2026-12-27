package com.activityassistant.service;

import com.activityassistant.dto.request.UpdateActivityRequest;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.model.Activity;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.BeanWrapperImpl;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.*;

import static com.activityassistant.constant.ErrorCode.PERMISSION_DENIED;

/** 授权不跨场次。修改权限、移除管理员和消费授权都需要先锁定同一行活动。 */
@Component
@Slf4j
@RequiredArgsConstructor
public class ActivityPermissions {
    public enum Right { SCHEDULE, LISTS, EXPORT }
    public record Access(boolean scoped, boolean owner, boolean editNotes, boolean schedule,
                         boolean lists, boolean export, boolean manageAdmins, boolean recap, boolean scheduleOpen) {}

    private static final Set<String> NOTES = Set.of("desc", "description", "requirements", "descriptionFields");
    private static final Set<String> SCHEDULE = Set.of("startTime", "endTime", "registerDeadline",
            "place", "address", "latitude", "longitude");
    private final ObjectMapper mapper;

    // 授权入口随小程序发布后再启用，兼容升级期间的旧版管理员。
    @Value("${activity.management.scoped-permissions-enabled:false}")
    private boolean scoped;

    public boolean scoped() { return scoped; }

    private boolean admin(Activity event, String user) {
        if (user == null || user.isBlank() || event.getAdministrators() == null) return false;
        try {
            List<String> admins = mapper.readValue(event.getAdministrators(), new TypeReference<>() {});
            return admins != null && admins.contains(user);
        } catch (com.fasterxml.jackson.core.JsonProcessingException ex) {
            log.warn("无法读取本场管理员，activityId={}", event.getId());
            return false;
        }
    }

    private Map<String, String> grants(Activity event, String user) {
        return event.getManagementGrants() == null ? Map.of()
                : event.getManagementGrants().getOrDefault(user, Map.of());
    }

    private boolean scheduleOpen(Activity event) {
        return !Boolean.TRUE.equals(event.getIsHidden()) && !"cancelled".equals(event.getStatus())
                && event.getEndTime() != null && java.time.LocalDateTime.now().isBefore(event.getEndTime());
    }

    public Access access(Activity event, String user) {
        boolean owner = user != null && user.equals(event.getOrganizerId());
        boolean admin = admin(event, user);
        boolean manager = owner || admin;
        Map<String, String> grants = admin ? grants(event, user) : Map.of();
        return new Access(scoped, owner, owner || scoped && admin && !Boolean.TRUE.equals(event.getIsHidden()),
                owner || scoped && scheduleOpen(event) && grants.containsKey(Right.SCHEDULE.name()),
                owner || admin && (!scoped || grants.containsKey(Right.LISTS.name())),
                owner || admin && (!scoped || grants.containsKey(Right.EXPORT.name())),
                owner || !scoped && admin, manager && ActivityRecapService.normallyEnded(event), manager && scheduleOpen(event));
    }

    public void requireAdminControl(Activity event, String actor) {
        if (!access(event, actor).manageAdmins()) throw denied("仅发起人可任免管理员");
    }

    public void requireLists(Activity event, String actor) {
        if (!access(event, actor).lists()) throw denied("请先取得本场名单管理授权");
    }

    public void requireEdit(Activity event, String actor, UpdateActivityRequest request) {
        Access rights = access(event, actor);
        if (rights.owner()) return;
        if (!rights.editNotes() || Boolean.TRUE.equals(event.getIsHidden())) throw denied("无权修改此活动");
        // 遍历已绑定的非空属性。以后增加的表单项默认仅发起人可改。
        var bean = new BeanWrapperImpl(request);
        for (var property : bean.getPropertyDescriptors()) {
            String key = property.getName();
            if ("class".equals(key) || bean.getPropertyValue(key) == null || NOTES.contains(key)) continue;
            if (!SCHEDULE.contains(key)) throw denied("该设置仅限活动发起人修改");
            if (!scheduleOpen(event)) throw denied("当前活动不能由管理员调整时间地点");
            if (!rights.schedule()) throw denied("请先取得本场时间地点授权");
        }
    }

    public void change(Activity event, String actor, String user, Right right, boolean enabled) {
        if (!scoped || !access(event, actor).owner() || !admin(event, user) || user.equals(actor)) {
            throw denied("仅发起人可对本场现任管理员授权");
        }
        if (enabled && right == Right.SCHEDULE && !scheduleOpen(event)) {
            throw denied("当前活动不能授权调整时间地点");
        }
        Map<String, String> next = new HashMap<>(grants(event, user));
        if (enabled) next.computeIfAbsent(right.name(), k -> UUID.randomUUID().toString());
        else next.remove(right.name());
        replace(event, user, next);
        log.info("本场授权 activityId={} actor={} admin={} right={} enabled={}",
                event.getId(), actor, user, right, enabled);
    }

    public void clear(Activity event, String user) {
        if (event.getManagementGrants() != null) replace(event, user, Map.of());
    }

    private void replace(Activity event, String user, Map<String, String> next) {
        Map<String, Map<String, String>> all = new HashMap<>();
        if (event.getManagementGrants() != null) all.putAll(event.getManagementGrants());
        if (next.isEmpty()) all.remove(user);
        else all.put(user, next);
        event.setManagementGrants(all);
    }

    public String exportVersion(Activity event, String actor) {
        return grants(event, actor).getOrDefault(Right.EXPORT.name(), "");
    }

    public void consumeExport(Activity event, String actor) {
        if (!scoped || actor.equals(event.getOrganizerId())) return;
        if (!access(event, actor).export()) throw denied("导出授权已失效，请重新确认");
        Map<String, String> next = new HashMap<>(grants(event, actor));
        next.remove(Right.EXPORT.name());
        replace(event, actor, next);
        log.info("使用单次导出授权 activityId={} actor={}", event.getId(), actor);
    }

    private BusinessException denied(String reason) {
        return new BusinessException(PERMISSION_DENIED, reason);
    }
}
