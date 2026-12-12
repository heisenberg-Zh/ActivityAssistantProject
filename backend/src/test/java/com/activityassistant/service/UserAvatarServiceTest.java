package com.activityassistant.service;

import com.activityassistant.dto.request.UpdateUserRequest;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.mapper.UserMapper;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.UserRepository;
import com.activityassistant.util.JwtUtil;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.Optional;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class UserAvatarServiceTest {

    @Mock private UserRepository userRepository;
    @Spy private UserMapper userMapper = new UserMapper(new AvatarUrlResolver("https://hdjl-api.openlink.net.cn"));
    @Mock private WeChatService weChatService;
    @Mock private JwtUtil jwtUtil;
    @Mock private ActivityRepository activityRepository;
    @Mock private RegistrationRepository registrationRepository;

    @InjectMocks private UserService userService;

    @Test
    void newUsersReceiveOnePersistedSystemAvatar() {
        when(weChatService.getOpenIdByCode("login-code")).thenReturn("openid");
        when(userRepository.findByOpenid("openid")).thenReturn(Optional.empty());
        when(userRepository.save(any(User.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(jwtUtil.generateToken(anyString(), anyString())).thenReturn("token");

        userService.login("login-code");

        var userCaptor = org.mockito.ArgumentCaptor.forClass(User.class);
        verify(userRepository).save(userCaptor.capture());
        User created = userCaptor.getValue();
        assertTrue(Pattern.matches("https://hdjl-api\\.openlink\\.net\\.cn/system-avatars/avatar_(?:00[1-9]|010)\\.jpg", created.getAvatar()));
        assertEquals("SYSTEM", created.getAvatarSource());
        assertFalse(created.isAvatarNoticePending());
    }

    @Test
    void profileUpdateStoresSystemAvatarAndSourceTogether() {
        User user = User.builder().id("u1").avatar("/uploads/avatars/custom.jpg").avatarSource("LEGACY").build();
        when(userRepository.findById("u1")).thenReturn(Optional.of(user));
        when(userRepository.save(any(User.class))).thenAnswer(invocation -> invocation.getArgument(0));
        UpdateUserRequest request = UpdateUserRequest.builder()
                .avatar("https://hdjl-api.openlink.net.cn/system-avatars/avatar_064.jpg")
                .avatarSource("SYSTEM")
                .build();

        var result = userService.updateUserProfile("u1", request);

        assertEquals("https://hdjl-api.openlink.net.cn/system-avatars/avatar_064.jpg", result.getAvatar());
        assertEquals("SYSTEM", result.getAvatarSource());
    }

    @Test
    void profileUpdateWithoutAvatarKeepsAnExistingUploadedAvatar() {
        String uploadedAvatar = "/uploads/avatars/5db733ec-2f8b-4c20-9bc0-512a.jpg";
        User user = User.builder().id("u1").avatar(uploadedAvatar).avatarSource("LEGACY").build();
        when(userRepository.findById("u1")).thenReturn(Optional.of(user));
        when(userRepository.save(any(User.class))).thenAnswer(invocation -> invocation.getArgument(0));
        UpdateUserRequest request = UpdateUserRequest.builder().nickname("新昵称").build();

        var result = userService.updateUserProfile("u1", request);

        assertEquals(uploadedAvatar, result.getAvatar());
        assertEquals("LEGACY", result.getAvatarSource());
    }

    @Test
    void systemAvatarSourceRejectsPathsOutsideThePublishedCatalog() {
        User user = User.builder().id("u1").avatar("/uploads/avatars/custom.jpg").avatarSource("LEGACY").build();
        when(userRepository.findById("u1")).thenReturn(Optional.of(user));
        UpdateUserRequest request = UpdateUserRequest.builder()
                .avatar("/images/system-avatars/avatar_065.jpg")
                .avatarSource("SYSTEM")
                .build();

        assertThrows(BusinessException.class, () -> userService.updateUserProfile("u1", request));
        verify(userRepository, never()).save(any(User.class));
    }

    @Test
    void acknowledgingUpgradeNoticeClearsItOnce() {
        User user = User.builder().id("u1").avatarNoticePending(true).build();
        when(userRepository.findById("u1")).thenReturn(Optional.of(user));
        when(userRepository.save(any(User.class))).thenAnswer(invocation -> invocation.getArgument(0));

        userService.acknowledgeAvatarNotice("u1");

        assertFalse(user.isAvatarNoticePending());
        verify(userRepository).save(user);
    }

    @Test
    void profileMarksUnrecoverableLegacyAvatarForTheOwner() {
        User user = User.builder().id("u1").nickname("用户一")
                .avatar("https://aap.hngsj.com/uploads/avatar/old.jpg").build();

        var profile = userMapper.toVOWithFullInfo(user);

        assertTrue(profile.getAvatarRefreshRequired());
        assertEquals("", profile.getAvatar());
    }
}
