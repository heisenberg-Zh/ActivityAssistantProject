package com.activityassistant.service;

import com.activityassistant.dto.response.FavoriteVO;
import com.activityassistant.model.Activity;
import com.activityassistant.model.Favorite;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.FavoriteRepository;
import com.activityassistant.repository.UserRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class FavoriteServiceTest {
    @Mock FavoriteRepository favorites;
    @Mock ActivityRepository activities;
    @Mock UserRepository users;
    @InjectMocks FavoriteService service;

    private FavoriteVO load(Activity activity) {
        Favorite row = Favorite.builder().id(1L).activityId("weekly").userId("member")
                .createdAt(LocalDateTime.of(2026, 12, 1, 12, 0)).build();
        when(favorites.findByUserIdOrderByCreatedAtDesc(eq("member"), any(Pageable.class)))
                .thenReturn(new PageImpl<>(List.of(row)));
        when(activities.findById("weekly")).thenReturn(Optional.ofNullable(activity));
        return service.getMyFavorites("member", 0, 100).getContent().get(0);
    }

    @Test
    void sendsDeadlineAndVisibilityWithTheDatesUsedByFavorites() {
        LocalDateTime start = LocalDateTime.of(2026, 12, 23, 19, 0);
        FavoriteVO result = load(Activity.builder().id("weekly").organizerId("owner")
                .startTime(start).endTime(start.plusHours(3)).registerDeadline(start.minusHours(1))
                .isPublic(false).build());
        var json = new ObjectMapper().valueToTree(result);
        assertEquals("2026-12-23T19:00", json.required("startTime").asText());
        assertEquals("2026-12-23T22:00", json.required("endTime").asText());
        assertEquals("2026-12-23T18:00", json.required("registerDeadline").asText());
        assertEquals(Boolean.FALSE, json.required("isPublic").booleanValue());
    }

    @Test
    void missingTimeDoesNotBreakTheFavoritesPage() {
        FavoriteVO result = load(Activity.builder().id("weekly").organizerId("owner").isPublic(true).build());
        assertTrue(result.getIsPublic());
        assertNull(result.getRegisterDeadline());
        assertNull(result.getStartTime());
        assertNull(result.getEndTime());
    }

    @Test
    void unavailableActivitiesCanBeUnfavoritedWithoutExposingTheirDetails() {
        for (Activity activity : new Activity[] { null, Activity.builder().isDeleted(true).build(),
                Activity.builder().isHidden(true).isPublic(false).registerDeadline(LocalDateTime.now()).build() }) {
            FavoriteVO result = load(activity);
            assertEquals("weekly", result.getActivityId());
            assertEquals("deleted", result.getActivityStatus());
            assertNull(result.getRegisterDeadline());
            assertNull(result.getIsPublic());
            assertNull(result.getOrganizerId());
        }
        verifyNoInteractions(users);
    }
}
