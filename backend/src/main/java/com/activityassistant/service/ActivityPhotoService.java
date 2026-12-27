package com.activityassistant.service;

import com.activityassistant.dto.response.ActivityPhotoListVO;
import com.activityassistant.dto.response.ActivityPhotoVO;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.exception.NotFoundException;
import com.activityassistant.model.Activity;
import com.activityassistant.model.ActivityPhoto;
import com.activityassistant.model.Registration;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityPhotoRepository;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.UserRepository;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

import java.time.LocalDateTime;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import static com.activityassistant.constant.ErrorCode.INVALID_OPERATION;
import static com.activityassistant.constant.ErrorCode.PERMISSION_DENIED;

@Slf4j
@Service
@RequiredArgsConstructor
public class ActivityPhotoService {

    public static final int PHOTO_LIMIT = 10;

    private final ActivityRepository activityRepository;
    private final ActivityPhotoRepository photoRepository;
    private final RegistrationRepository registrationRepository;
    private final UserRepository userRepository;
    private final ActivityPhotoStorageService storageService;
    private final ObjectMapper objectMapper;
    private final ActivityRecapService recapService;

    @Transactional(readOnly = true)
    public ActivityPhotoListVO list(String activityId, String userId) {
        Activity activity = getActivity(activityId);
        boolean canManage = isManager(activity, userId);
        boolean isApprovedParticipant = userId != null
                && registrationRepository.existsByActivityIdAndUserIdAndStatus(activityId, userId, "approved");
        if (!canManage && !isApprovedParticipant) {
            throw new BusinessException(PERMISSION_DENIED, "仅活动创建者、管理员和已通过报名的参与者可查看活动记录");
        }

        List<ActivityPhotoVO> photos = photoRepository.findByActivityIdAndDeletedFalseOrderByCreatedAtAsc(activityId)
                .stream().map(this::toVO).collect(Collectors.toList());
        return ActivityPhotoListVO.builder().photos(photos).count(photos.size()).limit(PHOTO_LIMIT).canManage(canManage).build();
    }

    @Transactional
    public ActivityPhotoVO upload(String activityId, String userId, MultipartFile file) {
        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
        if (!isManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "仅活动创建者或管理员可上传活动记录");
        }
        long count = photoRepository.countByActivityIdAndDeletedFalse(activityId);
        if (count >= PHOTO_LIMIT) {
            throw new BusinessException(INVALID_OPERATION, "活动记录最多可保存10张图片，请删除旧图片后再上传");
        }

        String photoId = UUID.randomUUID().toString();
        ActivityPhotoStorageService.StoredPhoto stored = storageService.store(file, activityId, photoId);
        try {
            ActivityPhoto photo = photoRepository.save(ActivityPhoto.builder()
                    .id(photoId)
                    .activityId(activityId)
                    .imageUrl(imageUrl(activityId, photoId))
                    .storageKey(stored.storageKey())
                    .uploaderId(userId)
                    .fileSize(stored.fileSize())
                    .width(stored.width())
                    .height(stored.height())
                    .mediaType(stored.mediaType())
                    .deleted(false)
                    .build());
            return toVO(photo);
        } catch (RuntimeException e) {
            storageService.delete(activityId, stored.storageKey());
            throw e;
        }
    }

    @Transactional
    public void delete(String activityId, String photoId, String userId) {
        Activity activity = activityRepository.findByIdAndIsDeletedFalseForUpdate(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
        if (!isManager(activity, userId)) {
            throw new BusinessException(PERMISSION_DENIED, "仅活动创建者或管理员可删除活动记录");
        }
        ActivityPhoto photo = photoRepository.findByIdAndActivityIdAndDeletedFalse(photoId, activityId)
                .orElseThrow(() -> new NotFoundException("活动记录图片不存在或已删除"));
        photo.setDeleted(true);
        photo.setDeletedAt(LocalDateTime.now());
        photoRepository.save(photo);
        recapService.photoDeleted(activityId, photoId);
        storageService.delete(activityId, photo.getStorageKey());
    }

    @Transactional(readOnly = true)
    public ProtectedPhoto getImage(String activityId, String photoId, String userId) {
        Activity activity = getActivity(activityId);
        requireViewPermission(activity, activityId, userId);
        ActivityPhoto photo = photoRepository.findByIdAndActivityIdAndDeletedFalse(photoId, activityId)
                .orElseThrow(() -> new NotFoundException("活动记录图片不存在或已删除"));
        Path path = storageService.resolve(activityId, photo.getStorageKey());
        if (path == null || !Files.isRegularFile(path)) {
            throw new NotFoundException("活动记录图片文件不存在");
        }
        return new ProtectedPhoto(path, photo.getMediaType());
    }

    private void requireViewPermission(Activity activity, String activityId, String userId) {
        boolean canManage = isManager(activity, userId);
        boolean isApprovedParticipant = userId != null
                && registrationRepository.existsByActivityIdAndUserIdAndStatus(activityId, userId, "approved");
        if (!canManage && !isApprovedParticipant) {
            throw new BusinessException(PERMISSION_DENIED, "仅活动创建者、管理员和已通过报名的参与者可查看活动记录");
        }
    }

    private Activity getActivity(String activityId) {
        return activityRepository.findByIdAndIsDeletedFalse(activityId)
                .orElseThrow(() -> new NotFoundException("活动不存在"));
    }

    private boolean isManager(Activity activity, String userId) {
        if (userId == null || userId.isBlank()) return false;
        if (userId.equals(activity.getOrganizerId())) return true;
        try {
            List<String> ids = activity.getAdministrators() == null || activity.getAdministrators().isBlank()
                    ? new ArrayList<>()
                    : objectMapper.readValue(activity.getAdministrators(), new TypeReference<>() {});
            return ids.contains(userId);
        } catch (Exception e) {
            log.warn("解析活动管理员列表失败，activityId={}", activity.getId());
            return false;
        }
    }

    private ActivityPhotoVO toVO(ActivityPhoto photo) {
        User uploader = userRepository.findById(photo.getUploaderId()).orElse(null);
        return ActivityPhotoVO.builder()
                .id(photo.getId()).activityId(photo.getActivityId()).imageUrl(imageUrl(photo.getActivityId(), photo.getId()))
                .uploaderId(photo.getUploaderId()).uploaderName(uploader == null ? "活动成员" : uploader.getNickname())
                .fileSize(photo.getFileSize()).width(photo.getWidth()).height(photo.getHeight())
                .mediaType(photo.getMediaType()).createdAt(photo.getCreatedAt()).build();
    }

    private String imageUrl(String activityId, String photoId) {
        return "/api/activities/" + activityId + "/photos/" + photoId + "/image";
    }

    public record ProtectedPhoto(Path path, String mediaType) {}
}
