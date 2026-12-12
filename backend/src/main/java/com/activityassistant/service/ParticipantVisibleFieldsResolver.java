package com.activityassistant.service;

import com.activityassistant.dto.response.ParticipantFieldVO;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Registration;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Resolves only non-empty custom registration fields explicitly visible to activity participants. */
@Slf4j
@Component
@RequiredArgsConstructor
public class ParticipantVisibleFieldsResolver {

    private final ObjectMapper objectMapper;

    public List<ParticipantFieldVO> resolve(Activity activity, Registration registration) {
        if (activity == null || registration == null) return Collections.emptyList();
        try {
            JsonNode customData = objectMapper.readTree(
                    registration.getCustomData() == null ? "{}" : registration.getCustomData());
            JsonNode fields = resolveFieldDefinitions(activity, registration);
            if (fields == null || !fields.isArray()) return Collections.emptyList();

            List<ParticipantFieldVO> result = new ArrayList<>();
            for (JsonNode field : fields) {
                String id = field.path("id").asText("");
                if ("name".equals(id) || "mobile".equals(id)
                        || !field.path("isCustom").asBoolean(false)
                        || !field.path("participantVisible").asBoolean(false)) continue;

                String label = field.path("label").asText("");
                JsonNode valueNode = customData.get(id);
                if (id.isBlank() || label.isBlank() || valueNode == null || valueNode.isNull()) continue;
                String value = valueNode.isValueNode() ? valueNode.asText("").trim() : "";
                if (value.isBlank()) continue;
                result.add(ParticipantFieldVO.builder().id(id).label(label).value(value).build());
            }
            return result;
        } catch (Exception exception) {
            log.warn("解析参与成员可见字段失败，activityId={}, registrationId={}", activity.getId(), registration.getId());
            return Collections.emptyList();
        }
    }

    private JsonNode resolveFieldDefinitions(Activity activity, Registration registration) throws Exception {
        if (registration.getGroupId() != null && activity.getGroups() != null) {
            JsonNode groups = objectMapper.readTree(activity.getGroups());
            if (groups.isArray()) {
                for (JsonNode group : groups) {
                    if (registration.getGroupId().equals(group.path("id").asText())) {
                        JsonNode fields = group.path("customFields");
                        if (fields.isArray()) return fields;
                        break;
                    }
                }
            }
        }

        if (activity.getCustomFields() == null) return null;
        return objectMapper.readTree(activity.getCustomFields());
    }
}
