package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

import javax.imageio.ImageIO;
import javax.imageio.ImageReader;
import javax.imageio.stream.ImageInputStream;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.util.Iterator;
import java.util.Locale;

import static com.activityassistant.constant.ErrorCode.INVALID_PARAM;

@Slf4j
@Service
public class ActivityPhotoStorageService {

    public static final long MAX_FILE_SIZE = 1024L * 1024L;
    private static final long MAX_PIXEL_COUNT = 20_000_000L;

    @Value("${app.activity-photo.path:./private-activity-photos}")
    private String photoPath;

    public StoredPhoto store(MultipartFile file, String activityId, String photoId) {
        if (file == null || file.isEmpty()) {
            throw new BusinessException(INVALID_PARAM, "请选择要上传的图片");
        }
        if (file.getSize() > MAX_FILE_SIZE) {
            throw new BusinessException(INVALID_PARAM, "单张图片不能超过1MB，请压缩后重试");
        }

        byte[] bytes;
        try {
            bytes = file.getBytes();
        } catch (IOException e) {
            throw new BusinessException(INVALID_PARAM, "读取图片失败，请重新选择");
        }

        ImageInfo imageInfo = inspectImage(bytes);
        String extension = "image/png".equals(imageInfo.mediaType()) ? ".png" : ".jpg";
        String fileName = photoId + extension;
        Path rootDirectory = Paths.get(photoPath).toAbsolutePath().normalize();
        Path activityDirectory = rootDirectory.resolve(activityId).normalize();
        Path target = activityDirectory.resolve(fileName).normalize();
        if (!activityDirectory.startsWith(rootDirectory)) {
            throw new BusinessException(INVALID_PARAM, "活动图片路径无效");
        }
        if (!target.startsWith(activityDirectory)) {
            throw new BusinessException(INVALID_PARAM, "活动图片路径无效");
        }

        try {
            Files.createDirectories(activityDirectory);
            Files.copy(new ByteArrayInputStream(bytes), target, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            log.error("保存活动记录图片失败，activityId={}", activityId, e);
            throw new BusinessException(INVALID_PARAM, "图片保存失败，请稍后重试");
        }

        String storageKey = activityId + "/" + fileName;
        return new StoredPhoto(storageKey, bytes.length, imageInfo.width(), imageInfo.height(), imageInfo.mediaType());
    }

    public Path resolve(String activityId, String storageKey) {
        Path rootDirectory = Paths.get(photoPath).toAbsolutePath().normalize();
        Path imagePath = rootDirectory.resolve(storageKey == null ? "" : storageKey).normalize();
        Path activityDirectory = rootDirectory.resolve(activityId).normalize();
        if (!imagePath.startsWith(activityDirectory) || !imagePath.startsWith(rootDirectory)) return null;
        return imagePath;
    }

    public void delete(String activityId, String storageKey) {
        Path imagePath = resolve(activityId, storageKey);
        if (imagePath == null) {
            log.warn("跳过格式异常的活动记录图片路径，activityId={}", activityId);
            return;
        }
        try {
            Files.deleteIfExists(imagePath);
        } catch (IOException e) {
            log.warn("删除活动记录图片文件失败，activityId={}", activityId, e);
        }
    }

    private ImageInfo inspectImage(byte[] bytes) {
        try (ImageInputStream input = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
            if (input == null) throw new BusinessException(INVALID_PARAM, "文件不是有效图片");
            Iterator<ImageReader> readers = ImageIO.getImageReaders(input);
            if (!readers.hasNext()) throw new BusinessException(INVALID_PARAM, "仅支持JPEG或PNG图片");
            ImageReader reader = readers.next();
            try {
                reader.setInput(input, true, true);
                String format = reader.getFormatName().toLowerCase(Locale.ROOT);
                String mediaType = switch (format) {
                    case "jpeg", "jpg" -> "image/jpeg";
                    case "png" -> "image/png";
                    default -> throw new BusinessException(INVALID_PARAM, "仅支持JPEG或PNG图片");
                };
                int width = reader.getWidth(0);
                int height = reader.getHeight(0);
                if (width <= 0 || height <= 0 || (long) width * height > MAX_PIXEL_COUNT) {
                    throw new BusinessException(INVALID_PARAM, "图片尺寸无效或过大，请压缩后重试");
                }
                return new ImageInfo(width, height, mediaType);
            } finally {
                reader.dispose();
            }
        } catch (IOException e) {
            throw new BusinessException(INVALID_PARAM, "文件不是有效图片");
        }
    }

    public record StoredPhoto(String storageKey, long fileSize, int width, int height, String mediaType) {}
    private record ImageInfo(int width, int height, String mediaType) {}
}
