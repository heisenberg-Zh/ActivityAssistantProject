package com.activityassistant.service;

import com.activityassistant.dto.request.SaveActivityRecapRequest;
import com.activityassistant.dto.response.ActivityRecapPhotoVO;
import com.activityassistant.dto.response.ActivityRecapVO;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.exception.NotFoundException;
import com.activityassistant.model.Activity;
import com.activityassistant.model.ActivityPhoto;
import com.activityassistant.model.ActivityRecap;
import com.activityassistant.model.ActivityRecapLike;
import com.activityassistant.repository.ActivityPhotoRepository;
import com.activityassistant.repository.ActivityRecapLikeRepository;
import com.activityassistant.repository.ActivityRecapRepository;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.service.ActivityPhotoStorageService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static com.activityassistant.constant.ErrorCode.INVALID_OPERATION;
import static com.activityassistant.constant.ErrorCode.INVALID_PARAM;
import static com.activityassistant.constant.ErrorCode.PERMISSION_DENIED;

@Slf4j
@Service
@RequiredArgsConstructor
public class ActivityRecapService {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int MAX_PHOTOS = 10;
    private static final int MAX_TITLE_LENGTH = 100;

    private final ActivityRepository activityRepository;
    private final ActivityPhotoRepository photoRepository;
    private final ActivityRecapRepository recapRepository;
    private final ActivityRecapLikeRepository likeRepository;
    private final ActivityPhotoStorageService storageService;
    private final ObjectMapper objectMapper;
    private final AppFeatureConfigService appFeatureConfigService;

    @Transactional
    public ActivityRecapVO getOrCreateForManager(String activityId, String userId) {
        ensureFeatureAvailable();
        Activity activity = requireEditable(activityId, userId);
        ActivityRecap recap = recapRepository.findByActivityId(activityId).orElseGet(() ->
                recapRepository.save(ActivityRecap.builder()
                        .id(UUID.randomUUID().toString())
                        .activityId(activityId)
                        .title(defaultRecapTitle(activity.getTitle()))
                        .summary("")
                        .photoIds("[]")
                        .status("DRAFT")
                        .createdBy(userId)
                        .build()));
        return toVO(activity, recap, userId, true);
    }

    private String defaultRecapTitle(String activityTitle) {
        String title = activityTitle == null || activityTitle.isBlank() ? "活动回顾" : activityTitle.trim();
        String suffix = "】精彩回顾";
        int maxSourceLength = MAX_TITLE_LENGTH - 1 - suffix.length();
        if (title.length() <= maxSourceLength) return "【" + title + suffix;

        int maxPrefixLength = maxSourceLength - 1;
        StringBuilder prefix = new StringBuilder();
        for (int offset = 0; offset < title.length();) {
            int codePoint = title.codePointAt(offset);
            int codePointLength = Character.charCount(codePoint);
            if (prefix.length() + codePointLength > maxPrefixLength) break;
            prefix.appendCodePoint(codePoint);
            offset += codePointLength;
        }
        return "【" + prefix + "…" + suffix;
    }

    @Transactional
    public ActivityRecapVO save(String activityId, String userId, SaveActivityRecapRequest request) {
        ensureFeatureAvailable();
        Activity activity = requireEditable(activityId, userId);
        if (request.getPhotoIds() == null || request.getPhotoIds().size() > MAX_PHOTOS) {
            throw new BusinessException(INVALID_PARAM, "活动回顾最多选择10张照片");
        }
        Set<String> uniqueIds = new HashSet<>(request.getPhotoIds());
        if (uniqueIds.size() != request.getPhotoIds().size()) {
            throw new BusinessException(INVALID_PARAM, "照片不能重复选择");
        }
        for (String photoId : uniqueIds) {
            photoRepository.findByIdAndActivityIdAndDeletedFalse(photoId, activityId)
                    .orElseThrow(() -> new BusinessException(INVALID_PARAM, "所选照片已不存在，请重新选择"));
        }
        ActivityRecap recap = recapRepository.findByActivityId(activityId).orElseGet(() ->
                ActivityRecap.builder().id(UUID.randomUUID().toString()).activityId(activityId)
                        .status("DRAFT").createdBy(userId).build());
        if ("PUBLISHED".equals(recap.getStatus()) && request.getPhotoIds().isEmpty()) {
            throw new BusinessException(INVALID_OPERATION, "已发布的活动回顾至少保留一张照片");
        }
        recap.setTitle(request.getTitle().trim());
        recap.setSummary(request.getSummary() == null ? "" : request.getSummary().trim());
        recap.setPhotoIds(writePhotoIds(request.getPhotoIds()));
        if (!"PUBLISHED".equals(recap.getStatus())) recap.setStatus("DRAFT");
        return toVO(activity, recapRepository.save(recap), userId, true);
    }

    @Transactional
    public ActivityRecapVO publish(String activityId, String userId) {
        ensureFeatureAvailable();
        Activity activity = requireEditable(activityId, userId);
        ActivityRecap recap = recapRepository.findByActivityId(activityId)
                .orElseThrow(() -> new BusinessException(INVALID_OPERATION, "请先编辑活动回顾"));
        List<String> ids = readPhotoIds(recap);
        if (ids.isEmpty() || ids.size() > MAX_PHOTOS || new HashSet<>(ids).size() != ids.size()) {
            throw new BusinessException(INVALID_OPERATION, "发布活动回顾请选择 1 至 10 张不同的照片");
        }
        for (String id : ids) {
            if (photoRepository.findByIdAndActivityIdAndDeletedFalse(id, activityId).isEmpty()) {
                throw new BusinessException(INVALID_OPERATION, "所选照片已删除，请重新选择");
            }
        }
        // 重试发布不应使已经发出的链接失效。
        if ("PUBLISHED".equals(recap.getStatus()) && recap.getShareToken() != null) {
            return toVO(activity, recap, userId, true);
        }
        recap.setStatus("PUBLISHED");
        recap.setShareToken(newShareToken());
        recap.setPublishedAt(java.time.LocalDateTime.now());
        return toVO(activity, recapRepository.save(recap), userId, true);
    }

    @Transactional
    public ActivityRecapVO stop(String activityId, String userId) {
        // 允许管理人员在活动延期或旧版提前发布后紧急停止。
        Activity activity = lockActivity(activityId);
        requireManager(activity, userId);
        ActivityRecap recap = recapRepository.findByActivityId(activityId)
                .orElseThrow(() -> new NotFoundException("活动回顾不存在"));
        recap.setStatus("STOPPED");
        recap.setShareToken(null);
        recapRepository.save(recap);
        if (!normallyEnded(activity)) {
            return ActivityRecapVO.builder().status("STOPPED").canManage(true).photos(List.of()).build();
        }
        return toVO(activity, recap, userId, true);
    }

    @Transactional(readOnly = true)
    public ActivityRecapVO view(String token, String userId) {
        ActivityRecap recap = published(token, userId);
        Activity activity = requirePublishedActivity(recap);
        return toVO(activity, recap, userId, false);
    }

    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.READ_COMMITTED)
    public ActivityRecapVO setLiked(String token, String userId, boolean liked) {
        requireViewer(token, userId);
        String activityId = recapRepository.publishedActivityId(token)
                .orElseThrow(() -> new NotFoundException("活动回顾链接已失效"));
        lockActivity(activityId);
        ActivityRecap recap = published(token, userId);
        Activity activity = requirePublishedActivity(recap);
        boolean existing = likeRepository.existsByRecapIdAndUserId(recap.getId(), userId);
        if (liked && !existing) {
            ActivityRecapLike like = new ActivityRecapLike();
            like.setRecapId(recap.getId());
            like.setUserId(userId);
            likeRepository.save(like);
        } else if (!liked && existing) {
            likeRepository.deleteByRecapIdAndUserId(recap.getId(), userId);
        }
        return toVO(activity, recap, userId, false);
    }

    @Transactional(readOnly = true)
    public ProtectedPhoto getPublishedPhoto(String token, String photoId, String userId) {
        ActivityRecap recap = published(token, userId);
        Activity activity = requirePublishedActivity(recap);
        if (!readPhotoIds(recap).contains(photoId)) throw new NotFoundException("照片不属于此活动回顾");
        ActivityPhoto photo = photoRepository.findByIdAndActivityIdAndDeletedFalse(photoId, activity.getId())
                .orElseThrow(() -> new NotFoundException("活动照片不存在或已删除"));
        Path path = storageService.resolve(activity.getId(), photo.getStorageKey());
        if (path == null || !Files.isRegularFile(path)) throw new NotFoundException("活动照片文件不存在");
        return new ProtectedPhoto(path, photo.getMediaType());
    }

    @Transactional
    public void photoDeleted(String activityId, String photoId) {
        recapRepository.findByActivityId(activityId).ifPresent(recap -> {
            List<String> ids = readPhotoIds(recap);
            if (!ids.remove(photoId)) return;
            recap.setPhotoIds(writePhotoIds(ids));
            if ("PUBLISHED".equals(recap.getStatus()) && ids.isEmpty()) {
                recap.setStatus("STOPPED");
                recap.setShareToken(null);
            }
            recapRepository.save(recap);
        });
    }

    @Transactional
    public void stopForActivity(String activityId) {
        recapRepository.findByActivityId(activityId).ifPresent(recap -> {
            if ("PUBLISHED".equals(recap.getStatus())) {
                recap.setStatus("STOPPED");
                recap.setShareToken(null);
                recapRepository.save(recap);
            }
        });
    }

    @Transactional
    public void deleteForActivity(String activityId) {
        recapRepository.findByActivityId(activityId).ifPresent(recap -> {
            likeRepository.deleteByRecapId(recap.getId());
            recapRepository.delete(recap);
        });
    }

    private ActivityRecapVO toVO(Activity activity, ActivityRecap recap, String userId, boolean canManage) {
        List<ActivityRecapPhotoVO> photos = new ArrayList<>();
        for (String photoId : readPhotoIds(recap)) {
            photoRepository.findByIdAndActivityIdAndDeletedFalse(photoId, activity.getId()).ifPresent(photo -> {
                String imageUrl = canManage
                        ? "/api/activities/" + activity.getId() + "/photos/" + photoId + "/image"
                        : "/api/activity-recaps/" + recap.getShareToken() + "/photos/" + photoId + "/image";
                photos.add(ActivityRecapPhotoVO.builder().id(photoId).imageUrl(imageUrl).mediaType(photo.getMediaType()).build());
            });
        }
        boolean liked = userId != null && likeRepository.existsByRecapIdAndUserId(recap.getId(), userId);
        return ActivityRecapVO.builder().activityId(activity.getId()).activityTitle(activity.getTitle())
                .title(recap.getTitle()).summary(recap.getSummary()).status(recap.getStatus())
                .shareToken(canManage ? recap.getShareToken() : null)
                .activityStartTime(activity.getStartTime()).activityEndTime(activity.getEndTime())
                .publishedAt(recap.getPublishedAt()).likeCount((int) likeRepository.countByRecapId(recap.getId()))
                .liked(liked).canManage(canManage).photos(photos).build();
    }

    private Activity lockActivity(String id) {
        return activityRepository.findByIdAndIsDeletedFalseForUpdate(id)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
    }

    static boolean normallyEnded(Activity activity) {
        return !Boolean.TRUE.equals(activity.getIsHidden()) && !Boolean.TRUE.equals(activity.getIsDeleted())
                && ("published".equals(activity.getStatus()) || "ongoing".equals(activity.getStatus())
                    || "finished".equals(activity.getStatus()))
                && activity.getEndTime() != null && !java.time.LocalDateTime.now().isBefore(activity.getEndTime());
    }

    private Activity requireEditable(String id, String userId) {
        Activity activity = lockActivity(id);
        requireManager(activity, userId);
        if (!normallyEnded(activity)) {
            throw new BusinessException(INVALID_OPERATION, "活动正常结束后才可制作和发布回顾");
        }
        return activity;
    }

    private void requireViewer(String token, String userId) {
        ensureFeatureAvailable();
        if (userId == null || userId.isBlank()) throw new BusinessException(PERMISSION_DENIED, "请先登录");
        if (token == null || token.isBlank()) throw new NotFoundException("活动回顾链接已失效");
    }

    private ActivityRecap published(String token, String userId) {
        requireViewer(token, userId);
        return recapRepository.findByShareTokenAndStatus(token, "PUBLISHED")
                .orElseThrow(() -> new NotFoundException("该活动回顾已停止分享或链接已失效"));
    }

    private Activity requirePublishedActivity(ActivityRecap recap) {
        Activity activity = requireActivity(recap.getActivityId());
        if (!normallyEnded(activity) || readPhotoIds(recap).isEmpty()) {
            throw new NotFoundException("该活动回顾暂不可访问");
        }
        return activity;
    }

    private Activity requireActivity(String activityId) {
        return activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
    }

    private void requireManager(Activity activity, String userId) {
        if (userId == null || userId.isBlank()) throw new BusinessException(PERMISSION_DENIED, "请先登录");
        boolean manager = userId.equals(activity.getOrganizerId());
        if (!manager && activity.getAdministrators() != null && !activity.getAdministrators().isBlank()) {
            try {
                manager = objectMapper.readValue(activity.getAdministrators(), new TypeReference<List<String>>() {}).contains(userId);
            } catch (Exception e) {
                log.warn("解析活动管理员列表失败，activityId={}", activity.getId());
            }
        }
        if (!manager) throw new BusinessException(PERMISSION_DENIED, "仅活动发起人和管理员可管理活动回顾");
    }

    private List<String> readPhotoIds(ActivityRecap recap) {
        try {
            return objectMapper.readValue(recap.getPhotoIds(), new TypeReference<>() {});
        } catch (Exception e) {
            log.warn("解析活动回顾照片列表失败，recapId={}", recap.getId());
            return new ArrayList<>();
        }
    }

    private String writePhotoIds(List<String> ids) {
        try { return objectMapper.writeValueAsString(ids); }
        catch (Exception e) { throw new BusinessException(INVALID_PARAM, "照片数据处理失败"); }
    }

    private String newShareToken() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private void ensureFeatureAvailable() {
        if (appFeatureConfigService.isReviewModeEnabled()) {
            throw new BusinessException(PERMISSION_DENIED, "审核模式下暂不支持活动回顾功能");
        }
    }

    public record ProtectedPhoto(Path path, String mediaType) {}
}
