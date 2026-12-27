package com.activityassistant.controller;

import com.activityassistant.dto.request.SaveActivityRecapRequest;
import com.activityassistant.dto.request.UpdateActivityRecapLikeRequest;
import com.activityassistant.dto.response.ActivityRecapVO;
import com.activityassistant.dto.response.ApiResponse;
import com.activityassistant.security.SecurityUtils;
import com.activityassistant.service.ActivityRecapService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class ActivityRecapController {
    private final ActivityRecapService recapService;

    @GetMapping("/activities/{activityId}/recap/manage")
    public ApiResponse<ActivityRecapVO> manage(@PathVariable String activityId) {
        return ApiResponse.success(recapService.getOrCreateForManager(activityId, SecurityUtils.getCurrentUserId()));
    }

    @PutMapping("/activities/{activityId}/recap/manage")
    public ApiResponse<ActivityRecapVO> save(@PathVariable String activityId,
                                             @Valid @RequestBody SaveActivityRecapRequest request) {
        return ApiResponse.success(recapService.save(activityId, SecurityUtils.getCurrentUserId(), request));
    }

    @PostMapping("/activities/{activityId}/recap/manage/publish")
    public ApiResponse<ActivityRecapVO> publish(@PathVariable String activityId) {
        return ApiResponse.success(recapService.publish(activityId, SecurityUtils.getCurrentUserId()));
    }

    @PostMapping("/activities/{activityId}/recap/manage/stop")
    public ApiResponse<ActivityRecapVO> stop(@PathVariable String activityId) {
        return ApiResponse.success(recapService.stop(activityId, SecurityUtils.getCurrentUserId()));
    }

    @GetMapping("/activity-recaps/{token}")
    public ApiResponse<ActivityRecapVO> view(@PathVariable String token) {
        return ApiResponse.success(recapService.view(token, SecurityUtils.getCurrentUserId()));
    }

    @PutMapping("/activity-recaps/{token}/like")
    public ApiResponse<ActivityRecapVO> like(@PathVariable String token,
                                             @Valid @RequestBody UpdateActivityRecapLikeRequest request) {
        return ApiResponse.success(recapService.setLiked(token, SecurityUtils.getCurrentUserId(), request.getLiked()));
    }

    @GetMapping("/activity-recaps/{token}/photos/{photoId}/image")
    public ResponseEntity<Resource> image(@PathVariable String token, @PathVariable String photoId) {
        ActivityRecapService.ProtectedPhoto photo = recapService.getPublishedPhoto(
                token, photoId, SecurityUtils.getCurrentUserId());
        return ResponseEntity.ok().contentType(MediaType.parseMediaType(photo.mediaType()))
                .cacheControl(CacheControl.noStore().cachePrivate())
                .header("X-Content-Type-Options", "nosniff")
                .body(new FileSystemResource(photo.path()));
    }
}
