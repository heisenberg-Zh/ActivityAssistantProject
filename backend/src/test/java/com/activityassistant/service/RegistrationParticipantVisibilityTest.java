package com.activityassistant.service;

import com.activityassistant.mapper.RegistrationMapper;
import com.activityassistant.service.AvatarUrlResolver;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Registration;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.UserRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class RegistrationParticipantVisibilityTest {

    @Mock private RegistrationRepository registrationRepository;
    @Mock private ActivityRepository activityRepository;
    @Mock private UserRepository userRepository;
    @Mock private RegistrationMapper registrationMapper;
    @InjectMocks private RegistrationService registrationService;

    private final ObjectMapper objectMapper = new ObjectMapper();

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(registrationService, "objectMapper", objectMapper);
        ReflectionTestUtils.setField(registrationService, "avatarUrlResolver",
                new AvatarUrlResolver("https://hdjl-api.openlink.net.cn"));
        ReflectionTestUtils.setField(registrationService, "participantVisibleFieldsResolver",
                new ParticipantVisibleFieldsResolver(objectMapper));
    }

    @Test
    void approvedParticipantSeesOnlyExplicitlyVisibleCustomFields() {
        Activity activity = activity("[{\"id\":\"custom_1\",\"label\":\"真实姓名\",\"isCustom\":true,\"participantVisible\":true},{\"id\":\"custom_2\",\"label\":\"手机号\",\"isCustom\":true,\"participantVisible\":false},{\"id\":\"name\",\"label\":\"昵称\",\"isCustom\":true,\"participantVisible\":true}]");
        Registration registration = registration("{\"custom_1\":\"张三\",\"custom_2\":\"13800000000\",\"name\":\"私人昵称\"}");
        stubList(activity, registration, "member-1", true);

        var result = registrationService.getActivityParticipants("activity-1", "member-1");

        assertEquals(1, result.size());
        assertEquals(1, result.get(0).getVisibleFields().size());
        assertEquals("真实姓名", result.get(0).getVisibleFields().get(0).getLabel());
        assertEquals("张三", result.get(0).getVisibleFields().get(0).getValue());
    }

    @Test
    void legacyFieldsWithoutVisibilitySettingRemainHidden() {
        Activity activity = activity("[{\"id\":\"custom_1\",\"label\":\"真实姓名\",\"isCustom\":true}]");
        Registration registration = registration("{\"custom_1\":\"张三\"}");
        stubList(activity, registration, "member-1", true);

        var result = registrationService.getActivityParticipants("activity-1", "member-1");

        assertEquals(0, result.get(0).getVisibleFields().size());
    }

    @Test
    void nonMemberReceivesNoVisibleCustomFieldValues() {
        Activity activity = activity("[{\"id\":\"custom_1\",\"label\":\"真实姓名\",\"isCustom\":true,\"participantVisible\":true}]");
        Registration registration = registration("{\"custom_1\":\"张三\"}");
        stubList(activity, registration, "visitor", false);

        var result = registrationService.getActivityParticipants("activity-1", "visitor");

        assertEquals(0, result.get(0).getVisibleFields().size());
    }

    @Test
    void participantAvatarUsesPublicSystemAvatarUrl() {
        Activity activity = activity("[]");
        Registration registration = registration("{}");
        when(activityRepository.findByIdAndIsDeletedFalse("activity-1")).thenReturn(Optional.of(activity));
        when(registrationRepository.existsByActivityIdAndUserIdAndStatus("activity-1", "member-1", "approved"))
                .thenReturn(true);
        when(registrationRepository.findByActivityIdAndStatus(anyString(), anyString(), any()))
                .thenReturn(new PageImpl<>(List.of(registration)));
        when(userRepository.findAllById(any())).thenReturn(List.of(User.builder().id("member-1")
                .avatar("/images/system-avatars/avatar_001.jpg").build()));

        var result = registrationService.getActivityParticipants("activity-1", "member-1");

        assertEquals("https://hdjl-api.openlink.net.cn/system-avatars/avatar_001.jpg", result.get(0).getAvatar());
    }

    @Test
    void legacyHostAvatarIsOmittedFromParticipantResponse() {
        Activity activity = activity("[]");
        Registration registration = registration("{}");
        when(activityRepository.findByIdAndIsDeletedFalse("activity-1")).thenReturn(Optional.of(activity));
        when(registrationRepository.existsByActivityIdAndUserIdAndStatus("activity-1", "member-1", "approved"))
                .thenReturn(true);
        when(registrationRepository.findByActivityIdAndStatus(anyString(), anyString(), any()))
                .thenReturn(new PageImpl<>(List.of(registration)));
        when(userRepository.findAllById(any())).thenReturn(List.of(User.builder().id("member-1")
                .avatar("https://aap.hngsj.com/uploads/avatar/old.jpg").build()));

        var result = registrationService.getActivityParticipants("activity-1", "member-1");

        assertEquals("", result.get(0).getAvatar());
    }

    private void stubList(Activity activity, Registration registration, String viewerId, boolean approvedMember) {
        when(activityRepository.findByIdAndIsDeletedFalse("activity-1")).thenReturn(Optional.of(activity));
        when(registrationRepository.existsByActivityIdAndUserIdAndStatus("activity-1", viewerId, "approved"))
                .thenReturn(approvedMember);
        when(registrationRepository.findByActivityIdAndStatus(anyString(), anyString(), any()))
                .thenReturn(new PageImpl<>(List.of(registration)));
        when(userRepository.findAllById(any())).thenReturn(List.of(User.builder().id("member-1").avatar("avatar").build()));
    }

    private Activity activity(String customFields) {
        return Activity.builder().id("activity-1").organizerId("organizer")
                .isHidden(false).customFields(customFields).build();
    }

    private Registration registration(String customData) {
        return Registration.builder().id("registration-1").activityId("activity-1")
                .userId("member-1").name("昵称").customData(customData).status("approved").build();
    }
}
