package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import com.activityassistant.dto.response.CheckinVO;
import com.activityassistant.mapper.CheckinMapper;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Checkin;
import com.activityassistant.model.Registration;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.CheckinRepository;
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

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class CheckinManagementServiceTest {

    @Mock private CheckinRepository checkinRepository;
    @Mock private com.activityassistant.repository.CheckinVerificationRepository verifications;
    @Mock private ActivityRepository activityRepository;
    @Mock private RegistrationRepository registrationRepository;
    @Mock private CheckinMapper checkinMapper;
    @Mock private IdGeneratorService idGeneratorService;
    @Mock private UserRepository userRepository;
    @Mock private AvatarUrlResolver avatarUrlResolver;
    @InjectMocks private CheckinService checkinService;

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(checkinService, "objectMapper", new ObjectMapper());
        ReflectionTestUtils.setField(checkinService, "participantVisibleFieldsResolver",
                new ParticipantVisibleFieldsResolver(new ObjectMapper()));
    }

    @Test
    void nonManagerCannotReadManagementOverview() {
        when(activityRepository.findById("activity-1")).thenReturn(Optional.of(activity("[]")));

        assertThrows(BusinessException.class,
                () -> checkinService.getActivityCheckinOverview("activity-1", "all", 0, 20, "visitor"));

        verify(registrationRepository, never()).findCheckinManagementPage(any(), any(), any());
    }

    @Test
    void disabledCheckinReturnsUnavailableStateWithoutQueryingRosterOrStatistics() {
        Activity activity = activity("[\"manager-1\"]");
        activity.setNeedCheckin(false);
        when(activityRepository.findById("activity-1")).thenReturn(Optional.of(activity));

        var overview = checkinService.getActivityCheckinOverview("activity-1", "all", 0, 20, "manager-1");

        assertFalse(overview.getNeedCheckin());
        assertEquals(0, overview.getParticipants().getTotalElements());
        assertEquals(0, overview.getParticipants().getContent().size());
        org.junit.jupiter.api.Assertions.assertNull(overview.getApprovedCount());
        org.junit.jupiter.api.Assertions.assertNull(overview.getCheckedCount());
        org.junit.jupiter.api.Assertions.assertNull(overview.getUncheckedCount());
        verify(registrationRepository, never()).findCheckinManagementPage(any(), any(), any());
        verify(registrationRepository, never()).countByActivityIdAndStatus(any(), any());
        verify(registrationRepository, never()).countApprovedWithCheckin(any());
        verify(registrationRepository, never()).countApprovedWithoutCheckin(any());
        verify(registrationRepository, never()).countApprovedLateCheckins(any());
        verify(registrationRepository, never()).countApprovedOutOfRangeCheckins(any());
        verify(checkinRepository, never()).findByActivityIdAndRegistrationIdIn(any(), anyList());
        verify(userRepository, never()).findAllById(anyList());
    }

    @Test
    void activityAdministratorCanReadPaginatedApprovedRosterWithoutCoordinates() {
        Activity activity = activity("[\"manager-1\"]");
        activity.setCustomFields("[{\"id\":\"custom_1\",\"label\":\"所属部门\",\"isCustom\":true,\"participantVisible\":true},{\"id\":\"custom_2\",\"label\":\"手机号\",\"isCustom\":true,\"participantVisible\":false}]");
        Registration registration = Registration.builder().id("registration-1").activityId("activity-1")
                .userId("member-1").name("报名姓名").customData("{\"custom_1\":\"研发部\",\"custom_2\":\"13800000000\"}")
                .status("approved").build();
        Checkin checkin = Checkin.builder().id("checkin-1").activityId("activity-1")
                .registrationId("registration-1").userId("member-1")
                .latitude(new BigDecimal("31.2300000")).longitude(new BigDecimal("121.4700000"))
                .distance(620).isLate(true).isValid(false).checkinTime(LocalDateTime.of(2026, 12, 9, 9, 15)).build();
        when(activityRepository.findById("activity-1")).thenReturn(Optional.of(activity));
        when(registrationRepository.findCheckinManagementPage(eq("activity-1"), eq("all"), any()))
                .thenReturn(new PageImpl<>(List.of(registration)));
        when(checkinRepository.findByActivityIdAndRegistrationIdIn(eq("activity-1"), anyList()))
                .thenReturn(List.of(checkin));
        when(userRepository.findAllById(anyList())).thenReturn(List.of(User.builder()
                .id("member-1").nickname("账号昵称").avatar("avatar.jpg").build()));
        when(avatarUrlResolver.toDisplayUrl("avatar.jpg")).thenReturn("avatar.jpg");
        when(registrationRepository.countByActivityIdAndStatus("activity-1", "approved")).thenReturn(1L);
        when(registrationRepository.countApprovedWithCheckin("activity-1")).thenReturn(0L);
        when(registrationRepository.countApprovedWithoutCheckin("activity-1")).thenReturn(1L);
        when(registrationRepository.countApprovedLateCheckins("activity-1")).thenReturn(0L);
        when(registrationRepository.countApprovedOutOfRangeCheckins("activity-1")).thenReturn(1L);

        var overview = checkinService.getActivityCheckinOverview("activity-1", "all", 0, 20, "manager-1");

        assertEquals(1L, overview.getApprovedCount());
        assertEquals(0L, overview.getCheckedCount());
        assertEquals(1L, overview.getUncheckedCount());
        assertEquals(0L, overview.getLateCount());
        assertEquals(1L, overview.getOutOfRangeCount());
        assertEquals("报名姓名", overview.getParticipants().getContent().get(0).getRegistrationName());
        assertEquals(1, overview.getParticipants().getContent().get(0).getVisibleFields().size());
        assertEquals("所属部门", overview.getParticipants().getContent().get(0).getVisibleFields().get(0).getLabel());
        assertEquals("研发部", overview.getParticipants().getContent().get(0).getVisibleFields().get(0).getValue());
        assertFalse(overview.getParticipants().getContent().get(0).getIsValid());
        assertEquals(620, overview.getParticipants().getContent().get(0).getDistance());
    }

    @Test
    void checkinRosterUsesGroupSpecificParticipantVisibleFields() {
        Activity activity = activity("[\"manager-1\"]");
        activity.setCustomFields("[{\"id\":\"custom_global\",\"label\":\"全局字段\",\"isCustom\":true,\"participantVisible\":true}]");
        activity.setGroups("[{\"id\":\"group-1\",\"customFields\":[{\"id\":\"custom_group\",\"label\":\"组别\",\"isCustom\":true,\"participantVisible\":true}]}]");
        Registration registration = Registration.builder().id("registration-1").activityId("activity-1")
                .userId("member-1").name("报名姓名").groupId("group-1")
                .customData("{\"custom_group\":\"A组\",\"custom_global\":\"不应覆盖分组字段\"}")
                .status("approved").build();
        when(activityRepository.findById("activity-1")).thenReturn(Optional.of(activity));
        when(registrationRepository.findCheckinManagementPage(eq("activity-1"), eq("all"), any()))
                .thenReturn(new PageImpl<>(List.of(registration)));
        when(registrationRepository.countByActivityIdAndStatus("activity-1", "approved")).thenReturn(1L);
        when(registrationRepository.countApprovedWithCheckin("activity-1")).thenReturn(0L);
        when(registrationRepository.countApprovedWithoutCheckin("activity-1")).thenReturn(1L);
        when(registrationRepository.countApprovedLateCheckins("activity-1")).thenReturn(0L);
        when(registrationRepository.countApprovedOutOfRangeCheckins("activity-1")).thenReturn(0L);

        var overview = checkinService.getActivityCheckinOverview("activity-1", "all", 0, 20, "manager-1");

        var fields = overview.getParticipants().getContent().get(0).getVisibleFields();
        assertEquals(1, fields.size());
        assertEquals("组别", fields.get(0).getLabel());
        assertEquals("A组", fields.get(0).getValue());
    }

    @Test
    void managerCheckinRecordResponsesDoNotExposeExactCoordinates() {
        Activity activity = activity("[\"manager-1\"]");
        Checkin checkin = Checkin.builder().id("checkin-1").activityId("activity-1")
                .registrationId("registration-1").userId("member-1").build();
        when(activityRepository.findById("activity-1")).thenReturn(Optional.of(activity));
        when(checkinRepository.findByActivityId(eq("activity-1"), any())).thenReturn(new PageImpl<>(List.of(checkin)));
        when(checkinRepository.findById("checkin-1")).thenReturn(Optional.of(checkin));
        when(checkinMapper.toVO(checkin)).thenAnswer(ignored -> CheckinVO.builder()
                .latitude(new BigDecimal("31.23")).longitude(new BigDecimal("121.47"))
                .address("精确地址").distance(620).build());

        var listResult = checkinService.getActivityCheckins("activity-1", 0, 20, "manager-1");
        var detailResult = checkinService.getCheckinDetail("checkin-1", "manager-1");

        assertNull(listResult.getContent().get(0).getLatitude());
        assertNull(listResult.getContent().get(0).getLongitude());
        assertNull(listResult.getContent().get(0).getAddress());
        assertNull(detailResult.getLatitude());
        assertNull(detailResult.getLongitude());
        assertNull(detailResult.getAddress());
    }

    private Activity activity(String administrators) {
        return Activity.builder().id("activity-1").title("测试活动").organizerId("organizer-1")
                .administrators(administrators).status("published").isHidden(false).needCheckin(true).checkinRadius(500)
                .startTime(LocalDateTime.of(2026, 12, 9, 9, 0))
                .endTime(LocalDateTime.of(2026, 12, 9, 12, 0)).build();
    }
}
