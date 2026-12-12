package com.activityassistant.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.URISyntaxException;

/** Resolves stored avatar values into safe, displayable public URLs. */
@Component
public class AvatarUrlResolver {

    private static final String LEGACY_HOST = "aap.hngsj.com";
    private static final String SYSTEM_AVATAR_PATTERN = "^/system-avatars/avatar_(?:00[1-9]|0[1-5][0-9]|06[0-4])\\.jpg$";

    private final String publicBaseUrl;

    public AvatarUrlResolver(
            @Value("${app.upload.base-url:https://hdjl-api.openlink.net.cn}") String publicBaseUrl) {
        this.publicBaseUrl = publicBaseUrl == null ? "" : publicBaseUrl.replaceAll("/+$", "");
    }

    public String toDisplayUrl(String avatar) {
        if (avatar == null || avatar.isBlank()) {
            return "";
        }

        String value = avatar.trim();
        if (isLegacyAvatar(value)) {
            return "";
        }

        if (value.startsWith("/images/system-avatars/")) {
            value = value.replaceFirst("^/images/system-avatars/", "/system-avatars/");
        }
        if ("/default_avatar.png".equals(value)) {
            value = "/system-avatars/avatar_001.jpg";
        }
        if (value.matches(SYSTEM_AVATAR_PATTERN)) {
            return publicBaseUrl + value;
        }
        return value;
    }

    public boolean isLegacyAvatar(String avatar) {
        if (avatar == null || avatar.isBlank()) {
            return false;
        }
        try {
            URI uri = new URI(avatar.trim());
            return LEGACY_HOST.equalsIgnoreCase(uri.getHost());
        } catch (URISyntaxException exception) {
            return false;
        }
    }
}
