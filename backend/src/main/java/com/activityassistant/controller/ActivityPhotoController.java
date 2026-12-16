package com.activityassistant.controller;

import com.activityassistant.dto.response.ActivityPhotoListVO;
import com.activityassistant.dto.response.ActivityPhotoVO;
import com.activityassistant.dto.response.ApiResponse;
import com.activityassistant.security.SecurityUtils;
import com.activityassistant.service.ActivityPhotoService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

@RestController
@RequestMapping("/api/activities/{activityId}/photos")
@RequiredArgsConstructor
public class ActivityPhotoController {

    private final ActivityPhotoService activityPhotoService;

    @GetMapping
    public ApiResponse<ActivityPhotoListVO> list(@PathVariable String activityId) {
        return ApiResponse.success(activityPhotoService.list(activityId, SecurityUtils.getCurrentUserId()));
    }

    @GetMapping("/{photoId}/image")
    public ResponseEntity<Resource> image(@PathVariable String activityId, @PathVariable String photoId) {
        ActivityPhotoService.ProtectedPhoto photo = activityPhotoService.getImage(
                activityId, photoId, SecurityUtils.getCurrentUserId());
        MediaType mediaType = MediaType.parseMediaType(photo.mediaType());
        return ResponseEntity.ok()
                .contentType(mediaType)
                .cacheControl(CacheControl.noStore().cachePrivate())
                .header("X-Content-Type-Options", "nosniff")
                .body(new FileSystemResource(photo.path()));
    }

    @PostMapping(consumes = "multipart/form-data")
    public ApiResponse<ActivityPhotoVO> upload(
            @PathVariable String activityId,
            @RequestParam("file") MultipartFile file) {
        return ApiResponse.success(activityPhotoService.upload(activityId, SecurityUtils.getCurrentUserId(), file));
    }

    @DeleteMapping("/{photoId}")
    public ApiResponse<Void> delete(@PathVariable String activityId, @PathVariable String photoId) {
        activityPhotoService.delete(activityId, photoId, SecurityUtils.getCurrentUserId());
        return ApiResponse.success("图片已删除", null);
    }
}
