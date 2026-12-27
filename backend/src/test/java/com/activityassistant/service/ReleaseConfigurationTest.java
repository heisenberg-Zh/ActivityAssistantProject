package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import com.activityassistant.exception.GlobalExceptionHandler;
import com.activityassistant.model.Activity;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

import java.time.LocalDateTime;

import static org.junit.jupiter.api.Assertions.*;

class ReleaseConfigurationTest {
    private final ApplicationContextRunner context = new ApplicationContextRunner()
            .withBean(ObjectMapper.class, () -> new ObjectMapper())
            .withBean(ActivityPermissions.class);

    private Activity event() {
        return Activity.builder().id("test").organizerId("owner").administrators("[\"admin\"]")
                .endTime(LocalDateTime.now().plusDays(1)).build();
    }

    @Test
    void compatibilityModePreservesExistingAdminAccessAndDoesNotCreateGrants() {
        context.run(ctx -> {
            ActivityPermissions rights = ctx.getBean(ActivityPermissions.class);
            Activity event = event();
            var admin = rights.access(event, "admin");
            assertFalse(admin.scoped());
            assertTrue(admin.manageAdmins() && admin.lists() && admin.export());
            assertFalse(rights.access(event, "member").export());
            assertThrows(BusinessException.class, () ->
                    rights.change(event, "owner", "admin", ActivityPermissions.Right.EXPORT, true));
            assertNull(event.getManagementGrants());
        });
    }

    @Test
    void scopedModeRequiresExplicitGrantAndSupportsImmediateRevocation() {
        context.withPropertyValues("activity.management.scoped-permissions-enabled=true").run(ctx -> {
            ActivityPermissions rights = ctx.getBean(ActivityPermissions.class);
            Activity event = event();
            var admin = rights.access(event, "admin");
            assertTrue(admin.scoped());
            assertFalse(admin.manageAdmins() || admin.export() || admin.lists() || admin.schedule());
            assertTrue(rights.access(event, "owner").manageAdmins());
            rights.change(event, "owner", "admin", ActivityPermissions.Right.SCHEDULE, true);
            assertTrue(rights.access(event, "admin").schedule());
            assertFalse(rights.access(event, "admin").export());
            rights.change(event, "owner", "admin", ActivityPermissions.Right.SCHEDULE, false);
            assertFalse(rights.access(event, "admin").schedule());
        });
    }

    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void exceptionLogsKeepCodesAndTypesWithoutPayloads(CapturedOutput output) {
        var handler = new GlobalExceptionHandler();
        handler.handleBusinessException(new BusinessException(4003, "sample-private-input"));
        handler.handleException(new IllegalArgumentException("sample-private-input"));
        assertTrue(output.getAll().contains("4003"));
        assertTrue(output.getAll().contains("IllegalArgumentException"));
        assertFalse(output.getAll().contains("sample-private-input"));
    }
}
