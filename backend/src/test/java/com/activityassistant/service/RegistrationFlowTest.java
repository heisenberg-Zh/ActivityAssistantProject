package com.activityassistant.service;

import com.activityassistant.util.ActivityStatusUtils;
import com.activityassistant.model.Checkin;
import com.activityassistant.mapper.CheckinMapper;
import com.activityassistant.dto.request.*;
import com.activityassistant.dto.response.RegistrationVO;
import com.activityassistant.exception.BusinessException;
import com.activityassistant.mapper.ActivityMapper;
import com.activityassistant.mapper.RegistrationMapper;
import com.activityassistant.model.Activity;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.security.SystemAdminAccessChecker;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.domain.EntityScan;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.data.jpa.repository.config.EnableJpaRepositories;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.when;

/** 仅使用 Spring 的嵌入式测试库。每个并发调用都经由 Spring 代理在自己的事务内运行。 */
@ActiveProfiles("test")
@DataJpaTest(showSql = false, properties = {
        "activity.management.scoped-permissions-enabled=true",
        "spring.jpa.hibernate.ddl-auto=create-drop", "spring.sql.init.mode=never",
        "spring.flyway.enabled=false", "spring.jpa.database-platform=org.hibernate.dialect.H2Dialect"
})
@ContextConfiguration(classes = RegistrationFlowTest.Config.class)
@Transactional(propagation = Propagation.NOT_SUPPORTED)
public class RegistrationFlowTest {
    @Configuration
    @EnableJpaRepositories(basePackageClasses = ActivityRepository.class)
    @EntityScan("com.activityassistant")
    @Import({RegistrationService.class, ActivityService.class, ActivityManagementService.class, ActivityPermissions.class,
            PrivateActivityAccessChecker.class, RegistrationCapacity.class, ObjectMapper.class,
            CheckinService.class, StatisticsService.class, CheckinMapper.class,
            RegistrationMapper.class, ActivityMapper.class, ActivityExportService.class})
    static class Config {}

    @MockBean IdGeneratorService ids;
    @MockBean MessageService messages;
    @MockBean SystemAdminAccessChecker systemAdmin;
    @MockBean ParticipantVisibleFieldsResolver visibleFields;
    @MockBean AvatarUrlResolver avatarUrls;
    @MockBean AppFeatureConfigService config;
    @MockBean CreateActivityIdempotencyService idempotency;
    @MockBean ActivityRecapService recaps;
    @Autowired ActivityExportService exports;
    @Autowired javax.sql.DataSource dataSource;

    @Autowired RegistrationService service;
    @Autowired ActivityService activities;
    @Autowired ActivityMapper mapper;
    @Autowired ActivityManagementService management;
    @Autowired ActivityRepository events;
    @Autowired RegistrationRepository records;
    @Autowired ObjectMapper json;
    @Autowired CheckinService checkins;
    @Autowired StatisticsService statistics;
    @Autowired com.activityassistant.repository.CheckinRepository arrivals;
    @Autowired com.activityassistant.repository.CheckinVerificationRepository requests;
    @Autowired com.activityassistant.repository.UserRepository users;

    private static final String GROUPS = """
            [{"id":"a","name":"A","total":1,"joined":9},{"id":"b","name":"B","total":2,"joined":0}]
            """;

    @BeforeEach
    void setup() {
        requests.deleteAll();
        arrivals.deleteAll();
        users.deleteAll();
        when(ids.generateCheckinId()).thenAnswer(call -> UUID.randomUUID().toString());
        records.deleteAll();
        events.deleteAll();
        when(ids.generateRegistrationId()).thenAnswer(call -> UUID.randomUUID().toString());
    }

    @AfterEach
    void clearSession() {
        RequestContextHolder.resetRequestAttributes();
    }

    private Activity event(boolean review) {
        return Activity.builder().id("weekly").organizerId("owner").title("周末")
                .status("published").startTime(LocalDateTime.now().plusDays(1))
                .endTime(LocalDateTime.now().plusDays(2)).registerDeadline(LocalDateTime.now().plusHours(1))
                .hasGroups(true).groups(GROUPS).needReview(review).total(3).build();
    }

    private CreateRegistrationRequest request(String group) {
        CreateRegistrationRequest req = new CreateRegistrationRequest();
        req.setActivityId("weekly");
        req.setGroupId(group);
        req.setName("测试");
        return req;
    }

    private void race(Runnable first, Runnable second) throws Exception {
        ExecutorService workers = Executors.newFixedThreadPool(2);
        CyclicBarrier start = new CyclicBarrier(2);
        try {
            List<Future<Boolean>> results = List.of(first, second).stream()
                    .map(job -> workers.submit(() -> {
                        start.await(5, TimeUnit.SECONDS);
                        try {
                            job.run();
                            return true;
                        } catch (BusinessException expected) {
                            assertTrue(expected.getMessage().contains("满") || expected.getMessage().contains("失效")
                            || expected.getMessage().contains("已签到") || expected.getMessage().contains("已报名"), expected.getMessage());
                            return false;
                        }
                    })).toList();
            assertNotEquals(results.get(0).get(10, TimeUnit.SECONDS), results.get(1).get(10, TimeUnit.SECONDS));
        } finally {
            workers.shutdownNow();
        }
    }

    private void checkCounts(int total, int firstGroup) throws Exception {
        Activity current = events.findById("weekly").orElseThrow();
        assertEquals(total, records.countByActivityIdAndStatus("weekly", "approved"));
        assertEquals(total, current.getJoined());
        assertEquals(firstGroup, json.readTree(current.getGroups()).get(0).get("joined").intValue());
    }

    @Test
    void personalPageReturnsOnlyActiveVisibleActivitySummaries() {
        Activity activity = event(true);
        // 旧库的 DATETIME 仅保存整秒，避免驱动对小数秒的舍入改变预期日期。
        activity.setEndTime(activity.getEndTime().withNano(0));
        activity.setPlace("东门");
        events.save(activity);
        service.createRegistration(request("a"), "one");
        var first = service.getUserRegistrations("one", null, 0, 10).getContent().get(0);
        assertEquals("东门", first.getActivitySummary().place());
        assertEquals(activity.getEndTime(), first.getActivitySummary().endTime());
        assertTrue(service.getUserRegistrations("two", null, 0, 10).isEmpty());
        Activity hidden = events.findById("weekly").orElseThrow();
        hidden.setIsHidden(true);
        events.save(hidden);
        assertNull(service.getUserRegistrations("one", null, 0, 10).getContent().get(0).getActivitySummary());
    }

    @Test
    void concurrentGroupSeatAndCancelOnce() throws Exception {
        events.save(event(false));
        race(() -> service.createRegistration(request("a"), "one"), () -> service.createRegistration(request("a"), "two"));
        checkCounts(1, 1);
        var winner = records.findAll().get(0);
        service.createRegistration(request("b"), "three");
        race(() -> service.cancelRegistration(winner.getId(), winner.getUserId()),
             () -> service.cancelRegistration(winner.getId(), winner.getUserId()));
        checkCounts(1, 0);
        service.createRegistration(request("a"), winner.getUserId());
        checkCounts(2, 1);
    }

    @Test
    void concurrentApprovalsLeaveLoserPending() throws Exception {
        events.save(event(true));
        RegistrationVO one = service.createRegistration(request("a"), "one");
        RegistrationVO two = service.createRegistration(request("a"), "two");
        assertEquals(0, events.findById("weekly").orElseThrow().getJoined());
        ApproveRegistrationRequest approval = new ApproveRegistrationRequest();
        approval.setApproved(true);
        race(() -> service.approveRegistration(one.getId(), approval, "owner"),
             () -> service.approveRegistration(two.getId(), approval, "owner"));
        checkCounts(1, 1);
        assertEquals(1, records.countByActivityIdAndStatus("weekly", "pending"));
    }

    @Test
    void lastOverallSeatAndDuplicateSubmission() throws Exception {
        Activity e = event(false);
        e.setTotal(1);
        events.save(e);
        race(() -> service.createRegistration(request("a"), "one"), () -> service.createRegistration(request("b"), "two"));
        assertEquals(1, records.count());
        assertEquals(1, events.findById("weekly").orElseThrow().getJoined());
        records.deleteAll();
        events.save(event(false));
        race(() -> service.createRegistration(request("b"), "same"), () -> service.createRegistration(request("b"), "same"));
        assertEquals(1, records.count());
    }

    @Test
    void whitelistRespectsGroupLimitsAndKeepsOtherGroupsOpen() throws Exception {
        events.save(event(true));
        service.createRegistration(request("a"), "one");
        service.createRegistration(request("a"), "two");
        service.createRegistration(request("b"), "three");
        var result = management.addToWhitelist("weekly", List.of(), List.of("one", "two", "three"), "owner");
        assertEquals(2, result.getAutoApprovedCount());
        assertEquals(1, result.getAutoApproveSkippedBecauseFullCount());
        checkCounts(2, 1);
    }

    @Test
    void invalidGroupsAreRejectedAndManualSupplementStillCounts() throws Exception {
        Activity e = event(false);
        e.setStartTime(LocalDateTime.now().minusMinutes(10));
        events.save(e);
        assertThrows(BusinessException.class, () -> service.createRegistration(request(null), "one"));
        assertThrows(BusinessException.class, () -> service.createRegistration(request("deleted"), "one"));
        SupplementRegistrationRequest req = new SupplementRegistrationRequest();
        req.setName("现场");
        req.setGroupId("a");
        req.setCode(service.getSupplementCode("weekly", "owner").getCode());
        service.createCodeSupplementRegistration("weekly", req, "one");
        assertThrows(BusinessException.class, () -> service.createCodeSupplementRegistration("weekly", req, "two"));
        service.createManualSupplementRegistration("weekly", req, "owner");
        checkCounts(2, 2);
    }

    @Test
    void ungroupedActivitiesUseApprovedRecordsAndRequireNoGroupId() throws Exception {
        Activity e = event(false);
        e.setHasGroups(false);
        e.setGroups(null);
        e.setJoined(55);
        e.setTotal(1);
        events.save(e);
        assertEquals(0, activities.getActivityDetail("weekly", "one", null, false).getJoined());
        assertThrows(BusinessException.class, () -> service.createRegistration(request("old-id"), "one"));
        var reg = service.createRegistration(request(null), "one");
        assertEquals(1, events.findById("weekly").orElseThrow().getJoined());
        assertThrows(BusinessException.class, () -> service.createRegistration(request(null), "two"));
        service.cancelRegistration(reg.getId(), "one");
        assertEquals(0, events.findById("weekly").orElseThrow().getJoined());
    }

    @Test
    void editingCannotRestoreStaleCountsAndPendingCannotReadContact() throws Exception {
        Activity e = event(true);
        e.setOrganizerPhone("13800000000");
        events.save(e);
        var reg = service.createRegistration(request("a"), "one");
        assertNull(activities.getActivityDetail("weekly", "one", null, false).getOrganizerPhone());
        var approve = new ApproveRegistrationRequest();
        approve.setApproved(true);
        service.approveRegistration(reg.getId(), approve, "owner");
        assertEquals(e.getOrganizerPhone(), activities.getActivityDetail("weekly", "one", null, false).getOrganizerPhone());
        var edit = new UpdateActivityRequest();
        edit.setGroups(GROUPS);
        activities.updateActivity("weekly", edit, "owner");
        checkCounts(1, 1);
    }

    @Test
    void invalidInvitationClearsPreviousLegacyGrantAndBlocksPrivateRoster() {
        privateEvent();
        login("one");
        activities.getActivityDetail("weekly", "visitor", "current", true);
        assertThrows(BusinessException.class, () -> activities.getActivityDetail("weekly", "visitor", "invalid", true));
        assertThrows(BusinessException.class, () -> service.createRegistration(request("a"), "visitor"));
        var req = request("a");
        req.setShareToken("current");
        service.createRegistration(req, "visitor");
        assertEquals(0, service.getActivityRegistrations("weekly", null, 0, 10, "other", null).getTotalElements());
        assertEquals(1, service.getActivityRegistrations("weekly", null, 0, 10, "other", "current").getTotalElements());
        assertTrue(service.getActivityParticipants("weekly", "other").isEmpty());
        assertTrue(service.getActivityParticipants("weekly", "other", "old").isEmpty());
        var participants = service.getActivityParticipants("weekly", "other", "current");
        assertEquals(1, participants.size());
        assertTrue(participants.get(0).getVisibleFields().isEmpty());
    }

    private void login(String session) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader("Authorization", "Bearer " + session);
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request));
    }

    private Activity privateEvent() {
        Activity a = event(true);
        a.setIsPublic(false);
        a.setShareToken("current");
        a.setWhitelist("[\"visitor\"]");
        return events.save(a);
    }

    @Test
    void invitationRequiredEvenForWhitelistedUserAndPublicSearchCannotExposeIt() {
        privateEvent();
        ActivityQueryRequest query = new ActivityQueryRequest();
        query.setOrganizerId("owner");
        query.setIsPublic(false);
        assertEquals(0, activities.getActivityList(query, "visitor").getTotalElements());
        assertEquals(1, activities.getActivityList(query, "owner").getTotalElements());
        assertThrows(BusinessException.class, () -> activities.getActivityDetail("weekly", null, "current", true));
        assertThrows(BusinessException.class, () -> activities.getActivityDetail("weekly", "visitor", null, false));
        assertThrows(BusinessException.class, () -> service.createRegistration(request("a"), "visitor"));
        var req = request("a");
        req.setShareToken("expired");
        assertThrows(BusinessException.class, () -> service.createRegistration(req, "visitor"));
        req.setShareToken("current");
        assertEquals("approved", service.createRegistration(req, "visitor").getStatus());
        assertEquals("approved", activities.getActivityDetail("weekly", "visitor", null, false).getRegistrationStatus());
    }

    @Test
    void legacyLoginGrantBoundToAccountSessionAndCurrentInvitation() {
        privateEvent();
        login("first");
        activities.getActivityDetail("weekly", "guest", "current", true);
        assertThrows(BusinessException.class, () -> service.createRegistration(request("a"), "other"));
        login("second");
        assertThrows(BusinessException.class, () -> service.createRegistration(request("a"), "guest"));
        login("first");
        Activity e = events.findById("weekly").orElseThrow();
        e.setShareToken("changed");
        events.save(e);
        assertThrows(BusinessException.class, () -> service.createRegistration(request("a"), "guest"));
        activities.getActivityDetail("weekly", "guest", "changed", true);
        assertEquals("pending", service.createRegistration(request("a"), "guest").getStatus());
        e = events.findById("weekly").orElseThrow();
        e.setEndTime(LocalDateTime.now().minusMinutes(1));
        events.save(e);
        assertEquals("pending", activities.getActivityDetail("weekly", "guest", null, false).getMyRegistration().status());
        assertThrows(BusinessException.class, () -> activities.getActivityDetail("weekly", "other", "changed", true));
    }

    @Test
    void descriptionFieldsRoundTripOmittedAndCleared() throws Exception {
        String description = """
                [{"id":"desc_1","label":"集合点","value":"东门"},{"id":"desc_2","label":"装备","value":"水杯"}]
                """;
        var create = new CreateActivityRequest();
        create.setDescriptionFields(description);
        create.setTitle("周末");
        create.setTotal(5);
        create.setStartTime(LocalDateTime.now().plusDays(1));
        create.setEndTime(LocalDateTime.now().plusDays(2));
        when(ids.generateActivityId()).thenReturn("weekly");
        Activity e = mapper.toEntity(create, "owner");
        events.save(e);
        Activity loaded = events.findById("weekly").orElseThrow();
        var update = new UpdateActivityRequest();
        mapper.updateEntity(loaded, update);
        assertEquals(json.readTree(description), json.readTree(mapper.toVO(loaded, "owner").getDescriptionFields()));
        update.setDescriptionFields("[]");
        mapper.updateEntity(loaded, update);
        assertEquals("[]", loaded.getDescriptionFields());
        update.setDescriptionFields("{}");
        assertThrows(BusinessException.class, () -> mapper.updateEntity(loaded, update));
    }

    @Test
    void scopedPermissionsRequireCurrentAppointmentAndAreBoundToTheEvent() {
        Activity a = event(false);
        a.setAdministrators("[\"admin\"]");
        a.setWhitelist("[\"alice\"]");
        events.saveAndFlush(a);
        assertThrows(BusinessException.class, () -> management.removeAdministrator("weekly", "admin", "admin"));
        assertThrows(BusinessException.class, () -> management.addAdministrator("weekly", "someone", "admin"));
        assertThrows(BusinessException.class, () -> management.changeGrant("weekly", "admin", "admin", ActivityPermissions.Right.LISTS, true));
        assertThrows(BusinessException.class, () -> management.changeGrant("weekly", "owner", "guest", ActivityPermissions.Right.LISTS, true));
        assertThrows(BusinessException.class, () -> management.getWhitelist("weekly", "admin"));
        assertThrows(BusinessException.class, () -> management.removeFromBlacklist("weekly", "other", "admin"));
        assertNull(activities.getActivityDetail("weekly", "admin", null, false).getWhitelist());
        var granted = management.saveGrants("weekly", "owner", "admin", java.util.Map.of(
                ActivityPermissions.Right.LISTS, true, ActivityPermissions.Right.EXPORT, true));
        assertTrue(granted.lists() && granted.export());
        var overview = json.valueToTree(management.overview("weekly", "admin", null));
        assertTrue(overview.path("scoped").asBoolean());
        assertTrue(overview.path("lists").asBoolean());
        assertFalse(overview.path("stopOnly").asBoolean());
        assertNotNull(activities.getActivityDetail("weekly", "admin", null, false).getWhitelist());
        management.getWhitelist("weekly", "admin");
        Activity b = event(false);
        b.setId("next");
        b.setAdministrators("[\"admin\"]");
        events.saveAndFlush(b);
        assertThrows(BusinessException.class, () -> management.getWhitelist("next", "admin"));
        management.changeGrant("weekly", "owner", "admin", ActivityPermissions.Right.LISTS, false);
        assertThrows(BusinessException.class, () -> management.getBlacklist("weekly", "admin"));
        management.changeGrant("weekly", "owner", "admin", ActivityPermissions.Right.EXPORT, true);
        management.removeAdministrator("weekly", "admin", "owner");
        assertThrows(BusinessException.class, () -> management.getAccess("weekly", "admin", null));
        assertTrue(events.findById("weekly").orElseThrow().getManagementGrants().isEmpty());
    }

    @Test
    void administratorMayEditOnlyAllowedFieldsAndCannotSmuggleFeeOrGroupChanges() {
        var a = event(false);
        a.setAdministrators("[\"admin\"]");
        events.saveAndFlush(a);
        var edit = new UpdateActivityRequest();
        edit.setDescription("东门集合");
        activities.updateActivity("weekly", edit, "admin");
        assertEquals("东门集合", events.findById("weekly").orElseThrow().getDescription());
        edit.setPlace("新地点");
        assertThrows(BusinessException.class, () -> activities.updateActivity("weekly", edit, "admin"));
        management.changeGrant("weekly", "owner", "admin", ActivityPermissions.Right.SCHEDULE, true);
        activities.updateActivity("weekly", edit, "admin");
        edit.setFee(java.math.BigDecimal.ONE);
        assertThrows(BusinessException.class, () -> activities.updateActivity("weekly", edit, "admin"));
        edit.setFee(null);
        edit.setGroups("[]");
        assertThrows(BusinessException.class, () -> activities.updateActivity("weekly", edit, "admin"));
        edit.setGroups(null);
        management.changeGrant("weekly", "owner", "admin", ActivityPermissions.Right.SCHEDULE, false);
        assertThrows(BusinessException.class, () -> activities.updateActivity("weekly", edit, "admin"));
        var ended = events.findById("weekly").orElseThrow();
        ended.setEndTime(LocalDateTime.now().minusDays(1));
        events.saveAndFlush(ended);
        assertThrows(BusinessException.class, () -> management.changeGrant("weekly", "owner", "admin",
                ActivityPermissions.Right.SCHEDULE, true));
    }

    // 只为 H2 提供本测试使用的字符串数组成员判断，MySQL 实例直接运行原生查询。
    public static String jsonQuote(String id) throws Exception {
        return new ObjectMapper().writeValueAsString(id);
    }

    public static boolean jsonContains(String json, String value) throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        List<?> members = json == null ? null : mapper.readValue(json, List.class);
        return members != null && members.contains(mapper.readValue(value, String.class));
    }

    @Test
    void exportChecksCurrentScopeAndConsumesOnlyOnceEvenWhenConcurrent() throws Exception {
        try (var connection = dataSource.getConnection()) {
            if ("H2".equals(connection.getMetaData().getDatabaseProductName())) {
                var name = RegistrationFlowTest.class.getName();
                try (var sql = connection.createStatement()) {
                    sql.execute("CREATE ALIAS IF NOT EXISTS JSON_QUOTE FOR '" + name + ".jsonQuote'");
                    sql.execute("CREATE ALIAS IF NOT EXISTS JSON_CONTAINS FOR '" + name + ".jsonContains'");
                }
            }
        }
        json.findAndRegisterModules();
        var a = event(false);
        a.setAdministrators("[\"admin\"]");
        events.saveAndFlush(a);
        var other = event(false);
        other.setId("other");
        other.setAdministrators("[\"admin\"]");
        events.saveAndFlush(other);
        var owned = event(false);
        owned.setId("mine");
        owned.setOrganizerId("admin");
        events.saveAndFlush(owned);
        service.createRegistration(request("a"), "member");
        var right = ActivityPermissions.Right.EXPORT;
        assertEquals(1, exports.getExportSummary("admin", null, null).getActivityCount());
        management.changeGrant("weekly", "owner", "admin", right, true);
        // 先验证组织者使用旧客户端导出不消费管理员授权，同时在并发持锁前初始化工作簿组件。
        var previousExports = exports.getExportHistory("owner", 0, 5).getTotalElements();
        var ownerFile = exports.exportCreatedAndManagedActivities("owner", null, null, null);
        assertTrue(ownerFile.content().length > 0);
        assertEquals(previousExports + 1, exports.getExportHistory("owner", 0, 5).getTotalElements());
        var summary = exports.getExportSummary("admin", null, null);
        assertEquals(2, summary.getActivityCount());
        assertEquals(1, summary.getSingleUseCount());
        assertEquals(3, summary.getActivities().size());
        assertNull(summary.getActivities().stream().filter(item -> "locked".equals(item.source())).findFirst().orElseThrow().registrationCount());
        assertEquals(1, summary.getRegistrationCount());
        management.changeGrant("weekly", "owner", "admin", right, false);
        management.changeGrant("weekly", "owner", "admin", right, true);
        assertThrows(BusinessException.class, () -> exports.exportCreatedAndManagedActivities("admin", null, null, summary.getScopeVersion()));
        var version = exports.getExportSummary("admin", null, null).getScopeVersion();
        Runnable export = () -> {
            var file = exports.exportCreatedAndManagedActivities("admin", null, null, version);
            try (var book = new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(file.content()))) {
                var table = book.getSheetAt(0);
                assertEquals(2, table.getPhysicalNumberOfRows() - 2);
                assertEquals(4, table.getRow(1).getLastCellNum());
                assertTrue((table.getRow(2).getCell(3).toString() + table.getRow(3).getCell(3)).contains("测试"));
            } catch (java.io.IOException ex) {
                throw new AssertionError(ex);
            }
        };
        race(export, export);
        assertThrows(BusinessException.class, export::run);
        assertEquals(1, exports.getExportSummary("admin", null, null).getActivityCount());
        var history = exports.getExportHistory("admin", 0, 5);
        assertEquals(1, history.getTotalElements());
        var row = history.getContent().get(0);
        assertEquals(1, row.getActivityCount());
        assertEquals(0, row.getRegistrationCount());
        assertEquals("mine", row.getActivityList().get(0).getActivityId());
    }

    private Activity onsite(int count) {
        Activity a = event(false);
        a.setAdministrators("[\"admin\"]");
        a.setHasGroups(false);
        a.setGroups(null);
        a.setTotal(30);
        a.setLatitude(new java.math.BigDecimal("30"));
        a.setLongitude(new java.math.BigDecimal("120"));
        a.setCheckinRadius(300);
        a.setStartTime(LocalDateTime.now(StatisticsPeriod.ZONE).withNano(0).minusMinutes(15));
        a.setEndTime(a.getStartTime().plusHours(2));
        events.saveAndFlush(a);
        for (int i = 0; i < count; i++) {
            records.saveAndFlush(com.activityassistant.model.Registration.builder().id("r" + i)
                    .name("成员" + i).userId("u" + i).activityId("weekly").status("approved").build());
        }
        return a;
    }

    private SupplementRegistrationRequest offlineMember(String name) {
        var request = new SupplementRegistrationRequest();
        request.setName(name);
        request.setCustomData("{\"_supplementOperatorId\":\"forged\",\"extra\":\"水杯\"}");
        return request;
    }

    @Test
    void offlineArrivalsCountOnceAndKeepRealOperatorAndTime() throws Exception {
        var activity = onsite(0);
        var start = activity.getStartTime();
        var plain = service.createManualSupplementRegistration("weekly", offlineMember("仅报名"), "owner");
        assertNull(plain.getCheckinTime());
        var first = service.createManualSupplementWithArrival("weekly",
                new ManualArrivalRequest(offlineMember("提前"), start.minusMinutes(30)), "owner");
        assertFalse(first.late());
        assertEquals(2, first.approvedCount());
        assertEquals(1, first.checkedCount());
        var atLimit = service.createManualSupplementWithArrival("weekly",
                new ManualArrivalRequest(offlineMember("准时"), start.plusMinutes(10)), "admin");
        assertFalse(atLimit.late());
        var actual = start.plusMinutes(10).plusSeconds(1);
        var late = service.createManualSupplementWithArrival("weekly",
                new ManualArrivalRequest(offlineMember("迟到"), actual), "admin");
        assertTrue(late.late());
        assertEquals(4, late.approvedCount());
        assertEquals(3, late.checkedCount());
        var stored = records.findById(late.registrationId()).orElseThrow();
        assertTrue(stored.getUserId().startsWith("offline-"));
        assertEquals("late", stored.attendanceStatus());
        assertEquals(actual, stored.attendanceTime());
        assertEquals("admin", json.readTree(stored.getCustomData()).get("_supplementOperatorId").asText());
        var audit = requests.findByRegistrationIdAndStatus(stored.getId(), "approved").orElseThrow();
        assertEquals("manual_supplement", audit.getIssue());
        assertEquals("admin", audit.getReviewedBy());
        assertEquals(late.reviewedAt(), audit.getReviewedAt());
        assertEquals(actual, audit.getArrivalTime());
        var checkin = arrivals.findById(audit.getCheckinId()).orElseThrow();
        assertTrue(checkin.getIsValid());
        assertNull(checkin.getLatitude());
        assertNull(checkin.getDistance());
        var overview = checkins.getActivityCheckinOverview("weekly", "all", 0, 20, "owner");
        assertEquals(3, overview.getManualCount());
        assertEquals(1, overview.getManualLateCount());
        assertEquals(0, overview.getPendingCount());
        assertEquals(1, overview.getUncheckedCount());
        assertEquals(3, checkins.history("weekly", 0, 10, "admin").getTotalElements());
        assertEquals(75.0, statistics.getActivityStatistics("weekly", "owner").getCheckinStats().getRate());
        var version = exports.getExportSummary("owner", null, null).getScopeVersion();
        var file = exports.exportCreatedAndManagedActivities("owner", null, null, version);
        try (var book = new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(file.content()))) {
            var sheet = book.getSheetAt(1);
            var counts = new java.util.HashMap<String, Integer>();
            for (int i = 1; i <= sheet.getLastRowNum(); i++) counts.merge(sheet.getRow(i).getCell(6).toString(), 1, Integer::sum);
            assertEquals(java.util.Map.of("人工确认 · 准时", 2, "人工确认 · 迟到", 1, "未签到", 1), counts);
        }
    }

    @Test
    void invalidManualTimeOrPermissionCannotLeaveRegistrationOrGroupChanges() throws Exception {
        var a = onsite(0);
        a.setHasGroups(true);
        a.setGroups(GROUPS);
        a.setTotal(3);
        events.saveAndFlush(a);
        var form = offlineMember("现场");
        form.setGroupId("a");
        service.createManualSupplementRegistration("weekly", form, "admin");
        var start = a.getStartTime();
        var request = new ManualArrivalRequest(form, start);
        assertThrows(BusinessException.class, () -> service.createManualSupplementWithArrival("weekly", request, "guest"));
        for (var bad : java.util.Arrays.asList(null, start.minusMinutes(30).minusSeconds(1),
                start.withNano(1), a.getEndTime(), start.plusMinutes(45))) {
            assertThrows(BusinessException.class, () -> service.createManualSupplementWithArrival("weekly",
                    new ManualArrivalRequest(form, bad), "owner"));
        }
        checkCounts(1, 1);
        assertEquals(0, arrivals.count());
        assertEquals(0, requests.count());
        service.createManualSupplementWithArrival("weekly", request, "admin");
        checkCounts(2, 2);
        assertEquals(1, arrivals.count());
    }

    @Test
    void directSupplementRequiresOpenWindowEvenWithEarlierArrival() {
        var a = onsite(0);
        var request = new ManualArrivalRequest(offlineMember("现场"), a.getStartTime());
        for (String status : List.of("finished", "cancelled", "draft", "pending")) {
            a.setStatus(status);
            events.saveAndFlush(a);
            assertThrows(BusinessException.class, () -> service.createManualSupplementWithArrival("weekly", request, "owner"));
        }
        a.setStatus("published");
        a.setNeedCheckin(false);
        events.saveAndFlush(a);
        assertThrows(BusinessException.class, () -> service.createManualSupplementWithArrival("weekly", request, "owner"));
        a.setNeedCheckin(true);
        a.setIsHidden(true);
        events.saveAndFlush(a);
        assertThrows(BusinessException.class, () -> service.createManualSupplementWithArrival("weekly", request, "owner"));
        a.setIsHidden(false);
        a.setEndTime(a.getStartTime().plusMinutes(12));
        events.saveAndFlush(a);
        var error = assertThrows(BusinessException.class, () -> service.createManualSupplementWithArrival("weekly", request, "owner"));
        assertEquals(4003, error.getCode());
        assertEquals(0, records.count());
        assertEquals(0, arrivals.count());
        assertEquals(0, requests.count());
        assertEquals(0, events.findById("weekly").orElseThrow().getJoined());
        service.createManualSupplementRegistration("weekly", request.registration(), "owner");
        assertEquals(1, records.count());
        assertEquals(0, arrivals.count());
    }

    @Test
    void failureDuringArrivalWriteRollsBackSupplement() {
        var a = onsite(0);
        when(ids.generateCheckinId()).thenThrow(new IllegalStateException("模拟写入中断"));
        var request = new ManualArrivalRequest(offlineMember("现场"), a.getStartTime());
        assertThrows(IllegalStateException.class, () -> service.createManualSupplementWithArrival("weekly", request, "owner"));
        assertEquals(0, records.count());
        assertEquals(0, arrivals.count());
        assertEquals(0, requests.count());
        assertEquals(0, events.findById("weekly").orElseThrow().getJoined());
    }

    private CreateCheckinRequest gps(String lat) {
        return CreateCheckinRequest.builder().activityId("weekly").latitude(new java.math.BigDecimal(lat))
                .longitude(new java.math.BigDecimal("120")).build();
    }

    private VerificationRequest explanation() {
        return new VerificationRequest("unavailable", "已到东门");
    }

    @Test
    void removalClosesRequestAndReapplicationCannotReviveIt() {
        onsite(1);
        var v = checkins.apply("weekly", explanation(), "u0");
        service.cancelRegistration("r0", "u0");
        assertEquals("cancelled", requests.findById(v.id()).orElseThrow().getStatus());
        service.createRegistration(request(null), "u0");
        assertThrows(BusinessException.class, () -> checkins.review("weekly", v.id(),
                new VerificationRequest.Decision(true, null, null), "admin"));
        assertEquals(0, records.countApprovedPending("weekly"));
        assertEquals(1, records.countApprovedWithoutCheckin("weekly"));
    }

    @Test
    void disabledHiddenAndPendingAreNotEligible() {
        var a = onsite(1);
        a.setNeedCheckin(false);
        events.saveAndFlush(a);
        assertThrows(BusinessException.class, () -> checkins.createCheckin(gps("30"), "u0"));
        a.setNeedCheckin(true);
        a.setIsHidden(true);
        events.saveAndFlush(a);
        assertThrows(BusinessException.class, () -> checkins.apply("weekly", explanation(), "u0"));
        a.setIsHidden(false);
        events.saveAndFlush(a);
        var r = records.findById("r0").orElseThrow();
        r.setStatus("pending");
        records.saveAndFlush(r);
        assertThrows(BusinessException.class, () -> checkins.createCheckin(gps("30"), "u0"));
        assertThrows(BusinessException.class, () -> checkins.apply("weekly", explanation(), "u0"));
    }

    @Test
    void exactBoundariesAndInvalidStates() {
        var a = onsite(1);
        var start = a.getStartTime();
        assertFalse(ActivityStatusUtils.canCheckin(a, start.minusMinutes(30).minusSeconds(1)));
        assertTrue(ActivityStatusUtils.canCheckin(a, start.minusMinutes(30)));
        assertFalse(ActivityStatusUtils.isLate(a, start.plusMinutes(10)));
        assertTrue(ActivityStatusUtils.isLate(a, start.plusMinutes(10).plusSeconds(1)));
        assertFalse(ActivityStatusUtils.canCheckin(a, a.getEndTime()));
        assertThrows(BusinessException.class, () -> checkins.apply("weekly", explanation(), "stranger"));
        for (String state : List.of("draft", "pending", "cancelled", "finished")) {
            a.setStatus(state);
            events.saveAndFlush(a);
            assertThrows(BusinessException.class, () -> checkins.createCheckin(gps("30"), "u0"));
            assertThrows(BusinessException.class, () -> checkins.apply("weekly", explanation(), "u0"));
        }
    }

    @Test
    void historicalInvalidDoesNotBlockRetryAndGpsClosesPending() {
        var a = onsite(1);
        var row = records.findById("r0").orElseThrow();
        row.setCheckinTime(a.getStartTime());
        row.setCheckinStatus("late");
        records.saveAndFlush(row);
        arrivals.saveAndFlush(Checkin.builder().id("legacy").activityId("weekly").registrationId("r0")
                .userId("u0").checkinTime(a.getStartTime()).isLate(true).isValid(false).distance(620).build());
        assertFalse(checkins.getMyActivityCheckinStatus("weekly", "u0").isChecked());
        assertEquals("pending", records.findById("r0").orElseThrow().attendanceStatus());
        assertThrows(BusinessException.class, () -> checkins.createCheckin(gps("30.00270"), "u0"));
        assertEquals(1, arrivals.count());
        var v = checkins.apply("weekly", explanation(), "u0");
        assertEquals(v.id(), checkins.apply("weekly", explanation(), "u0").id());
        assertEquals(1, records.countApprovedPending("weekly"));
        checkins.createCheckin(gps("30"), "u0");
        assertEquals("closed", checkins.history("weekly", 0, 10, "admin").getContent().get(0).status());
        assertEquals(2, arrivals.count());
        assertFalse(arrivals.findById("legacy").orElseThrow().getIsValid());
        assertTrue(checkins.getMyActivityCheckinStatus("weekly", "u0").isChecked());
        assertEquals(1, records.countApprovedWithCheckin("weekly"));
        assertEquals(0, records.countApprovedOutOfRangeCheckins("weekly"));
        assertEquals(0, records.countApprovedPending("weekly"));
        assertEquals("late", records.findById("r0").orElseThrow().attendanceStatus());
    }

    @Test
    void racingManualAndGpsHaveOneWinner() throws Exception {
        onsite(1);
        var v = checkins.apply("weekly", explanation(), "u0");
        race(() -> checkins.createCheckin(gps("30"), "u0"), () -> checkins.review("weekly", v.id(),
                new VerificationRequest.Decision(true, null, null), "admin"));
        assertEquals(1, arrivals.count());
        assertEquals(1, records.countApprovedWithCheckin("weekly"));
        assertEquals(0, records.countApprovedPending("weekly"));
        assertEquals(1, checkins.history("weekly", 0, 10, "owner").getTotalElements());
    }

    @Test
    void decisionRequiresCurrentManagerAndRealTimeAndCanFollowEnd() {
        var a = onsite(2);
        a.setLatitude(null);
        events.saveAndFlush(a);
        assertThrows(BusinessException.class, () -> checkins.createCheckin(gps("30"), "u0"));
        var id = checkins.apply("weekly", explanation(), "u0").id();
        var yes = new VerificationRequest.Decision(true, null, null);
        assertThrows(BusinessException.class, () -> checkins.review("weekly", id, yes, "u1"));
        assertThrows(BusinessException.class, () -> checkins.history("weekly", 0, 10, "u1"));
        assertThrows(BusinessException.class, () -> checkins.review("weekly", id,
                new VerificationRequest.Decision(false, null, " "), "admin"));
        for (var time : List.of(a.getEndTime(), a.getStartTime().minusMinutes(31), a.getStartTime().plusHours(1))) {
            assertThrows(BusinessException.class, () -> checkins.review("weekly", id,
                    new VerificationRequest.Decision(true, time, null), "admin"));
        }
        checkins.review("weekly", id, new VerificationRequest.Decision(false, null, "未见本人"), "admin");
        assertEquals("未见本人", checkins.getMyActivityCheckinStatus("weekly", "u0").getVerification().reason());
        var next = checkins.apply("weekly", explanation(), "u0");
        a.setEndTime(next.requestedAt().plusSeconds(1));
        while (LocalDateTime.now(StatisticsPeriod.ZONE).isBefore(a.getEndTime())) {
            java.util.concurrent.locks.LockSupport.parkNanos(10_000_000L);
        }
        a.setStatus("finished");
        a.setAdministrators("[]");
        events.saveAndFlush(a);
        assertThrows(BusinessException.class, () -> checkins.apply("weekly", explanation(), "u1"));
        assertThrows(BusinessException.class, () -> checkins.review("weekly", next.id(), yes, "admin"));
        var result = checkins.review("weekly", next.id(), yes, "owner");
        assertEquals(next.requestedAt(), result.arrivalTime());
        assertEquals("owner", requests.findById(next.id()).orElseThrow().getReviewedBy());
        assertNull(arrivals.findAll().get(0).getLatitude());
        assertEquals(1, records.countApprovedManualLate("weekly"));
    }

    @Test
    void countsRosterPersonalAndWorkbookAgree() throws Exception {
        var a = onsite(20);
        for (int i = 0; i < 17; i++) {
            arrivals.save(Checkin.builder().id("c" + i).activityId("weekly").registrationId("r" + i)
                    .userId("u" + i).checkinTime(a.getStartTime().plusMinutes(i < 15 ? 2 : 11))
                    .isLate(i >= 15).build());
        }
        var v = checkins.apply("weekly", explanation(), "u17");
        checkins.apply("weekly", explanation(), "u18");
        a.setEndTime(a.getStartTime().plusMinutes(13));
        events.saveAndFlush(a);
        checkins.review("weekly", v.id(), new VerificationRequest.Decision(true,
                a.getStartTime().plusMinutes(10), null), "admin");
        var roster = checkins.getActivityCheckinOverview("weekly", "pending", 0, 20, "owner");
        assertEquals(1, roster.getPendingCount());
        assertEquals("u18", roster.getParticipants().getContent().get(0).getUserId());
        assertEquals(1, roster.getUncheckedCount());
        assertEquals(18, roster.getCheckedCount());
        assertEquals(2, roster.getLateCount());
        assertEquals(1, roster.getManualCount());
        assertEquals(0, roster.getManualLateCount());
        var stats = statistics.getActivityStatistics("weekly", "admin").getCheckinStats();
        assertEquals(90.0, stats.getRate());
        assertEquals(18, stats.getTotal());
        var other = event(false);
        other.setId("no-gps");
        other.setStartTime(a.getStartTime());
        other.setEndTime(a.getEndTime());
        other.setNeedCheckin(false);
        events.saveAndFlush(other);
        for (String member : List.of("u17", "u18", "empty")) {
            users.save(com.activityassistant.model.User.builder().id(member).openid(member).nickname(member).build());
            records.save(com.activityassistant.model.Registration.builder().id("other" + member)
                    .name(member).userId(member).activityId("no-gps").status("approved").build());
        }
        assertNull(statistics.getUserStatistics("empty", "empty").getCheckinRate());
        assertEquals(0.0, statistics.getUserStatistics("u18", "u18").getCheckinRate());
        var mine = statistics.getUserStatistics("u17", "u17");
        assertEquals(1, mine.getEligibleActivities());
        assertEquals(100.0, mine.getCheckinRate());
        var version = exports.getExportSummary("owner", null, null).getScopeVersion();
        var file = exports.exportCreatedAndManagedActivities("owner", null, null, version);
        try (var book = new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(file.content()))) {
            var sheet = book.getSheetAt(1);
            var counts = new java.util.HashMap<String, Integer>();
            for (int i = 1; i <= sheet.getLastRowNum(); i++) counts.merge(sheet.getRow(i).getCell(6).toString(), 1, Integer::sum);
            assertEquals(java.util.Map.of("准时", 15, "迟到", 2, "人工确认 · 准时", 1,
                    "待核实", 1, "未签到", 1, "无需签到", 3), counts);
        }
    }
}
