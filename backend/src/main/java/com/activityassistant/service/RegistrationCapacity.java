package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import com.activityassistant.model.Activity;
import com.activityassistant.dto.response.ActivityVO;
import com.activityassistant.repository.RegistrationRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;

import static com.activityassistant.constant.ErrorCode.INVALID_OPERATION;

/** 写操作先锁定活动行，再读取已通过的报名。每次操作只在当前事务中使用一份计数。 */
@Component
@RequiredArgsConstructor
public class RegistrationCapacity {
    private final RegistrationRepository registrations;
    private final ObjectMapper mapper;

    public Counts load(Activity activity) {
        Counts counts = new Counts(activity);
        for (RegistrationRepository.GroupCount row : registrations.approvedCounts(activity.getId())) {
            counts.change(row.getGroupId(), Math.toIntExact(row.getApprovedCount()));
        }
        return counts;
    }

    public final class Counts {
        private final Activity activity;
        private final JsonNode groups;
        private final Map<String, ObjectNode> options = new LinkedHashMap<>();
        private final Map<String, Integer> joined = new HashMap<>();
        private int totalJoined;

        private Counts(Activity activity) {
            this.activity = activity;
            String json = activity.getGroups();
            try {
                groups = json == null || json.isBlank() ? null : mapper.readTree(json);
            } catch (JsonProcessingException e) {
                throw invalidGroups();
            }
            if (groups == null || groups.isNull()) return;
            if (!groups.isArray()) throw invalidGroups();
            for (JsonNode node : groups) {
                String id = node.path("id").asText("").trim();
                if (!(node instanceof ObjectNode group) || id.isEmpty() || options.put(id, group) != null) {
                    throw invalidGroups();
                }
            }
        }

        private BusinessException invalidGroups() {
            return new BusinessException(INVALID_OPERATION, "活动分组配置异常，请联系组织者");
        }

        public void requireGroup(String id) {
            if (options.isEmpty()) {
                if (id != null || Boolean.TRUE.equals(activity.getHasGroups())) throw invalidGroups();
            } else if (id == null) {
                throw new BusinessException(INVALID_OPERATION, "请先选择报名分组");
            } else if (!options.containsKey(id)) {
                throw new BusinessException(INVALID_OPERATION, "报名分组不存在，请重新选择");
            }
        }

        public void requireSpace(String id) {
            requireGroup(id);
            if (activity.getTotal() == null || activity.getTotal() <= 0) {
                throw new BusinessException(INVALID_OPERATION, "活动人数配置异常，请联系组织者");
            }
            if (totalJoined >= activity.getTotal()) {
                throw new BusinessException(INVALID_OPERATION, "活动人数已满");
            }
            if (id != null) {
                int limit = options.get(id).path("total").asInt();
                if (limit <= 0) throw invalidGroups();
                if (joined.getOrDefault(id, 0) >= limit) {
                    throw new BusinessException(INVALID_OPERATION, "该分组人数已满，请选择其他组");
                }
            }
        }

        public void change(String id, int delta) {
            totalJoined += delta;
            if (id != null) joined.merge(id.trim(), delta, Integer::sum);
        }

        private String updatedGroups() {
            if (options.isEmpty()) return activity.getGroups();
            options.forEach((id, group) -> group.put("joined", joined.getOrDefault(id, 0)));
            return groups.toString();
        }

        public void apply() {
            activity.setJoined(totalJoined);
            activity.setGroups(updatedGroups());
        }

        public void applyToView(ActivityVO view) {
            view.setJoined(totalJoined);
            view.setGroups(updatedGroups());
        }
    }
}
