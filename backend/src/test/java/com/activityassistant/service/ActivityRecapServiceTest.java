package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import com.activityassistant.model.Activity;
import com.activityassistant.model.ActivityPhoto;
import com.activityassistant.model.ActivityRecap;
import com.activityassistant.repository.ActivityPhotoRepository;
import com.activityassistant.repository.ActivityRecapLikeRepository;
import com.activityassistant.repository.ActivityRecapRepository;
import com.activityassistant.repository.ActivityRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.LocalDateTime;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class ActivityRecapServiceTest {
    @Mock private ActivityRepository activityRepository;
    @Mock private ActivityPhotoRepository photoRepository;
    @Mock private ActivityRecapRepository recapRepository;
    @Mock private ActivityRecapLikeRepository likeRepository;
    @Mock private ActivityPhotoStorageService storageService;
    @Mock private AppFeatureConfigService appFeatureConfigService;
    @InjectMocks private ActivityRecapService service;

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(service, "objectMapper", new ObjectMapper());
        org.mockito.Mockito.lenient().when(appFeatureConfigService.isReviewModeEnabled()).thenReturn(false);
    }

    @Test
    void nonManagerCannotCreateOrReadManagerDraft() {
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(activity("creator-1")));

        assertThrows(BusinessException.class, () -> service.getOrCreateForManager("activity-1", "other-user"));
        verify(recapRepository, never()).save(any());
    }

    @Test
    void newManagerDraftUsesActivityTitleAsRecapTitle() {
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(activity("creator-1")));
        when(recapRepository.findByActivityId("activity-1")).thenReturn(Optional.empty());
        when(recapRepository.save(any(ActivityRecap.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(likeRepository.existsByRecapIdAndUserId(any(), any())).thenReturn(false);

        var result = service.getOrCreateForManager("activity-1", "creator-1");

        assertEquals("【测试活动】精彩回顾", result.getTitle());
    }

    @Test
    void generatedManagerDraftTitleStaysWithinRequestLimit() {
        Activity activity = activity("creator-1");
        activity.setTitle("长活动标题".repeat(30));
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(activity));
        when(recapRepository.findByActivityId("activity-1")).thenReturn(Optional.empty());
        when(recapRepository.save(any(ActivityRecap.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(likeRepository.existsByRecapIdAndUserId(any(), any())).thenReturn(false);

        var result = service.getOrCreateForManager("activity-1", "creator-1");

        assertTrue(result.getTitle().length() <= 100);
        assertTrue(result.getTitle().startsWith("【"));
        assertTrue(result.getTitle().endsWith("】精彩回顾"));
    }

    @Test
    void publishRequiresAtLeastOneSelectedActivityPhoto() {
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(activity("creator-1")));
        ActivityRecap recap = recap("DRAFT", "[]");
        when(recapRepository.findByActivityId("activity-1")).thenReturn(Optional.of(recap));

        assertThrows(BusinessException.class, () -> service.publish("activity-1", "creator-1"));
        verify(recapRepository, never()).save(any());
    }

    @Test
    void publishedRecapStopsWhenItsLastSelectedPhotoIsDeleted() {
        ActivityRecap recap = recap("PUBLISHED", "[\"photo-1\"]");
        when(recapRepository.findByActivityId("activity-1")).thenReturn(Optional.of(recap));

        service.photoDeleted("activity-1", "photo-1");

        assertEquals("STOPPED", recap.getStatus());
        assertEquals(null, recap.getShareToken());
        assertEquals("[]", recap.getPhotoIds());
        verify(recapRepository).save(recap);
    }

    @Test
    void stoppingShareInvalidatesExistingToken() {
        Activity activity = activity("creator-1");
        ActivityRecap recap = recap("PUBLISHED", "[\"photo-1\"]");
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(activity));
        when(recapRepository.findByActivityId("activity-1")).thenReturn(Optional.of(recap));
        when(recapRepository.save(any(ActivityRecap.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(photoRepository.findByIdAndActivityIdAndDeletedFalse("photo-1", "activity-1"))
                .thenReturn(Optional.of(photo("photo-1")));
        when(likeRepository.existsByRecapIdAndUserId("recap-1", "creator-1")).thenReturn(false);
        when(likeRepository.countByRecapId("recap-1")).thenReturn(0L);

        var result = service.stop("activity-1", "creator-1");

        assertEquals("STOPPED", result.getStatus());
        assertEquals(null, result.getShareToken());
    }

    private Activity activity(String organizerId) {
        Activity activity = new Activity();
        activity.setId("activity-1");
        activity.setTitle("测试活动");
        activity.setOrganizerId(organizerId);
        activity.setStatus("published");
        activity.setStartTime(LocalDateTime.now().minusHours(3));
        activity.setEndTime(LocalDateTime.now().minusHours(1));
        activity.setIsHidden(false);
        activity.setIsDeleted(false);
        return activity;
    }

    private ActivityRecap recap(String status, String photoIds) {
        return ActivityRecap.builder().id("recap-1").activityId("activity-1").shareToken("old-random-token")
                .title("活动回顾").summary("").photoIds(photoIds).status(status).createdBy("creator-1").build();
    }

    private ActivityPhoto photo(String id) {
        return ActivityPhoto.builder().id(id).activityId("activity-1").mediaType("image/jpeg").build();
    }

    @Test
    void unfinishedCancelledHiddenAndDraftActivitiesCannotExposeOrEditRecaps() {
        Activity activity = activity("creator-1");
        ActivityRecap existing = recap("PUBLISHED", "[\"photo-1\"]");
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(activity));
        when(activityRepository.findByIdAndIsDeletedFalse("activity-1")).thenReturn(Optional.of(activity));
        when(recapRepository.findByShareTokenAndStatus("old", "PUBLISHED")).thenReturn(Optional.of(existing));
        when(recapRepository.publishedActivityId("old")).thenReturn(Optional.of("activity-1"));
        for (String state : java.util.List.of("early", "cancelled", "draft", "hidden", "pending")) {
            activity.setIsHidden("hidden".equals(state));
            activity.setStatus("early".equals(state) ? "finished" : "hidden".equals(state) ? "published" : state);
            activity.setEndTime(LocalDateTime.now().plusHours("early".equals(state) ? 1 : -1));
            assertThrows(BusinessException.class, () -> service.getOrCreateForManager("activity-1", "creator-1"));
            assertThrows(BusinessException.class, () -> service.save("activity-1", "creator-1", null));
            assertThrows(BusinessException.class, () -> service.publish("activity-1", "creator-1"));
            assertThrows(com.activityassistant.exception.NotFoundException.class, () -> service.view("old", "visitor"));
            assertThrows(com.activityassistant.exception.NotFoundException.class, () -> service.setLiked("old", "visitor", true));
            assertThrows(com.activityassistant.exception.NotFoundException.class,
                    () -> service.getPublishedPhoto("old", "photo-1", "visitor"));
        }
        verify(recapRepository, never()).save(any());
        when(recapRepository.findByActivityId("activity-1")).thenReturn(Optional.of(existing));
        assertEquals("STOPPED", service.stop("activity-1", "creator-1").getStatus());
        assertEquals(null, existing.getShareToken());
    }

    @Test
    void privateRecapAllowsSignedInVisitorOnlySelectedPhotosAndKeepsManagementSeparate() {
        var event = activity("owner");
        event.setIsPublic(false);
        var existing = recap("PUBLISHED", "[\"photo-1\"]");
        when(activityRepository.findByIdAndIsDeletedFalse("activity-1")).thenReturn(Optional.of(event));
        when(recapRepository.findByShareTokenAndStatus("old", "PUBLISHED")).thenReturn(Optional.of(existing));
        when(photoRepository.findByIdAndActivityIdAndDeletedFalse("photo-1", "activity-1"))
                .thenReturn(Optional.of(photo("photo-1")));
        assertThrows(BusinessException.class, () -> service.view("old", null));
        assertThrows(BusinessException.class, () -> service.getPublishedPhoto("old", "photo-1", ""));
        var result = service.view("old", "visitor");
        assertEquals(false, result.isCanManage());
        assertEquals(null, result.getShareToken());
        assertEquals(1, result.getPhotos().size());
        assertTrue(result.getPhotos().get(0).getImageUrl().startsWith("/api/activity-recaps/"));
        assertThrows(com.activityassistant.exception.NotFoundException.class,
                () -> service.getPublishedPhoto("old", "not-selected", "visitor"));
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(event));
        assertThrows(BusinessException.class, () -> service.stop("activity-1", "visitor"));
        assertThrows(BusinessException.class, () -> service.publish("activity-1", "visitor"));
        assertThrows(BusinessException.class, () -> service.save("activity-1", "visitor", null));
    }

    @Test
    void administratorUpdatesLiveContentAndStopThenPublishChangesLink() {
        var event = activity("owner");
        event.setAdministrators("[\"admin\"]");
        event.setEndTime(LocalDateTime.now());
        var existing = recap("PUBLISHED", "[\"photo-1\"]");
        when(activityRepository.findByIdAndIsDeletedFalseForUpdate("activity-1")).thenReturn(Optional.of(event));
        when(recapRepository.findByActivityId("activity-1")).thenReturn(Optional.of(existing));
        when(recapRepository.save(any())).thenAnswer(call -> call.getArgument(0));
        when(photoRepository.findByIdAndActivityIdAndDeletedFalse("photo-1", "activity-1"))
                .thenReturn(Optional.of(photo("photo-1")));
        var request = new com.activityassistant.dto.request.SaveActivityRecapRequest();
        request.setTitle("新标题");
        request.setPhotoIds(java.util.List.of());
        assertThrows(BusinessException.class, () -> service.save("activity-1", "admin", request));
        assertEquals("活动回顾", existing.getTitle());
        request.setPhotoIds(java.util.List.of("photo-1"));
        var online = service.save("activity-1", "admin", request);
        assertEquals("PUBLISHED", online.getStatus());
        assertEquals("新标题", online.getTitle());
        assertEquals("old-random-token", online.getShareToken());
        assertEquals(online.getShareToken(), service.publish("activity-1", "admin").getShareToken());
        service.stop("activity-1", "admin");
        assertEquals(null, existing.getShareToken());
        var next = service.publish("activity-1", "admin");
        assertTrue(next.getShareToken().length() >= 32);
        assertTrue(!next.getShareToken().equals(online.getShareToken()));
    }
}
