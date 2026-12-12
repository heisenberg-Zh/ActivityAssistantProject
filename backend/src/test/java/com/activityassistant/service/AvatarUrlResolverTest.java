package com.activityassistant.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AvatarUrlResolverTest {

    private final AvatarUrlResolver resolver = new AvatarUrlResolver("https://hdjl-api.openlink.net.cn/");

    @Test
    void legacyHostIsDetectedAndNeverRewritten() {
        String legacyUrl = "https://aap.hngsj.com/uploads/avatar/user.jpg";

        assertTrue(resolver.isLegacyAvatar(legacyUrl));
        assertEquals("", resolver.toDisplayUrl(legacyUrl));
    }

    @Test
    void currentHostAndOtherHostsRemainUnchanged() {
        String currentUrl = "https://hdjl-api.openlink.net.cn/uploads/avatar/user.jpg";
        String externalUrl = "https://third-party.example/avatar.jpg";

        assertFalse(resolver.isLegacyAvatar(currentUrl));
        assertEquals(currentUrl, resolver.toDisplayUrl(currentUrl));
        assertEquals(externalUrl, resolver.toDisplayUrl(externalUrl));
    }

    @Test
    void systemAvatarsUseCurrentPublicBaseUrlAndRelativeUploadsKeepTheirStoredForm() {
        assertEquals("/uploads/avatar/user.jpg", resolver.toDisplayUrl("/uploads/avatar/user.jpg"));
        assertEquals("https://hdjl-api.openlink.net.cn/system-avatars/avatar_001.jpg",
                resolver.toDisplayUrl("/images/system-avatars/avatar_001.jpg"));
    }

    @Test
    void blankOrMalformedValuesDoNotCreateLegacyWarnings() {
        assertEquals("", resolver.toDisplayUrl(" "));
        assertFalse(resolver.isLegacyAvatar("not a url"));
    }
}
