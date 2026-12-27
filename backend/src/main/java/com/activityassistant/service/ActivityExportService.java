package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import com.activityassistant.dto.response.ActivityExportSummaryVO;
import com.activityassistant.dto.response.ActivityExportHistoryActivityVO;
import com.activityassistant.dto.response.ActivityExportHistoryPageVO;
import com.activityassistant.dto.response.ActivityExportHistoryVO;
import com.activityassistant.model.Activity;
import com.activityassistant.model.ActivityExportHistory;
import com.activityassistant.model.Registration;
import com.activityassistant.model.User;
import com.activityassistant.repository.ActivityRepository;
import com.activityassistant.repository.ActivityExportHistoryRepository;
import com.activityassistant.repository.RegistrationRepository;
import com.activityassistant.repository.UserRepository;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.Font;
import org.apache.poi.ss.usermodel.HorizontalAlignment;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.usermodel.VerticalAlignment;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Isolation;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;

/**
 * Activity registration export service.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ActivityExportService {

    private static final DateTimeFormatter FILE_DATE_FORMATTER = DateTimeFormatter.BASIC_ISO_DATE;
    private static final DateTimeFormatter TITLE_DATE_FORMATTER = DateTimeFormatter.ofPattern("yyyy.MM.dd");
    private static final DateTimeFormatter ACTIVITY_DATE_FORMATTER = DateTimeFormatter.ofPattern("yyyy年MM月dd日");
    private static final String[] SUMMARY_HEADERS = {
            "序号", "活动日期", "参与人数", "参加人员（部门-姓名-场地）"
    };
    private static final String[] DETAIL_HEADERS = {
            "活动序号", "活动标题", "报名序号", "报名分组", "所属部门-姓名", "报名状态", "签到状态", "到场时间"
    };

    private final ActivityRepository activityRepository;
    private final ActivityExportHistoryRepository exportHistoryRepository;
    private final RegistrationRepository registrationRepository;
    private final UserRepository userRepository;
    private final ObjectMapper objectMapper;
    private final ActivityPermissions permissions;
    private final EntityManager entityManager;

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public ExportFile exportCreatedAndManagedActivities(String userId, LocalDate startDate, LocalDate endDate, String scopeVersion) {
        ExportData exportData = loadExportData(userId, startDate, endDate, true);
        if (permissions.scoped() && (exportData.activities().isEmpty()
                || scopeVersion != null && !scopeVersion.equals(version(userId, exportData)))) {
            throw new BusinessException(409, "原导出范围已失效，请重新确认");
        }
        Map<String, List<Registration>> registrationsByActivityId = exportData.registrations().stream()
                .collect(Collectors.groupingBy(Registration::getActivityId));
        Map<String, User> userById = loadUsers(exportData.registrations());

        byte[] content = buildSummaryWorkbook(exportData.activities(), registrationsByActivityId, userById, startDate, endDate);
        recordExportHistory(userId, startDate, endDate, exportData, registrationsByActivityId);
        exportData.activities().forEach(a -> permissions.consumeExport(a, userId));
        return new ExportFile(buildFilename(startDate, endDate), content);
    }

    public ActivityExportHistoryPageVO getExportHistory(String userId, int page, int size) {
        int safePage = Math.max(page, 0);
        int safeSize = Math.min(Math.max(size, 1), 20);
        Page<ActivityExportHistory> historyPage = exportHistoryRepository
                .findByUserIdOrderByExportedAtDescIdDesc(userId,
                        PageRequest.of(safePage, safeSize, Sort.unsorted()));
        List<ActivityExportHistoryVO> records = historyPage.getContent().stream()
                .map(this::toHistoryVO)
                .collect(Collectors.toList());
        if (permissions.scoped()) filterHistory(userId, records);
        String continuationStartDate = exportHistoryRepository
                .findFirstByUserIdOrderByExportedAtDescIdDesc(userId)
                .map(history -> history.getEffectiveEndDate().plusDays(1).toString())
                .orElse(null);
        return ActivityExportHistoryPageVO.builder()
                .content(records)
                .page(safePage)
                .size(safeSize)
                .totalElements(historyPage.getTotalElements())
                .totalPages(historyPage.getTotalPages())
                .hasNext(historyPage.hasNext())
                .continuationStartDate(continuationStartDate)
                .build();
    }

    private void recordExportHistory(String userId,
                                     LocalDate startDate,
                                     LocalDate endDate,
                                     ExportData exportData,
                                     Map<String, List<Registration>> registrationsByActivityId) {
        List<ActivityExportHistoryActivityVO> activitySnapshots = exportData.activities().stream()
                .map(activity -> ActivityExportHistoryActivityVO.builder()
                        .activityId(activity.getId())
                        .title(activity.getTitle())
                        .activityDate(activity.getStartTime() == null ? null : activity.getStartTime().toLocalDate())
                        .registrationCount(registrationsByActivityId.getOrDefault(activity.getId(), Collections.emptyList()).size())
                        .build())
                .collect(Collectors.toList());
        LocalDate effectiveEndDate = endDate == null
                ? LocalDate.now(ZoneId.of("Asia/Shanghai"))
                : endDate;
        try {
            exportHistoryRepository.save(ActivityExportHistory.builder()
                    .userId(userId)
                    .startDate(startDate)
                    .endDate(endDate)
                    .effectiveEndDate(effectiveEndDate)
                    .rangeText(buildRangeText(startDate, endDate))
                    .activityCount(exportData.activities().size())
                    .registrationCount(exportData.registrations().size())
                    .activitySnapshotJson(objectMapper.writeValueAsString(activitySnapshots))
                    .build());
        } catch (Exception e) {
            log.error("保存活动导出记录失败", e);
            throw new BusinessException(500, "导出记录保存失败，请稍后重试");
        }
    }

    private ActivityExportHistoryVO toHistoryVO(ActivityExportHistory history) {
        List<ActivityExportHistoryActivityVO> activities;
        try {
            activities = objectMapper.readValue(history.getActivitySnapshotJson(),
                    new TypeReference<List<ActivityExportHistoryActivityVO>>() {});
        } catch (Exception e) {
            log.warn("解析活动导出记录快照失败, id={}", history.getId(), e);
            activities = Collections.emptyList();
        }
        return ActivityExportHistoryVO.builder()
                .id(history.getId())
                .startDate(history.getStartDate() == null ? null : history.getStartDate().toString())
                .endDate(history.getEndDate() == null ? null : history.getEndDate().toString())
                .effectiveEndDate(history.getEffectiveEndDate())
                .rangeText(history.getRangeText())
                .activityCount(history.getActivityCount())
                .registrationCount(history.getRegistrationCount())
                .activityList(activities)
                .exportedAt(history.getExportedAt())
                .build();
    }

    // 历史记录保留本人的操作时间与日期范围，场次明细及计数按当前权限重新计算。
    private void filterHistory(String userId, List<ActivityExportHistoryVO> records) {
        Set<String> ids = records.stream().flatMap(row -> row.getActivityList().stream())
                .map(ActivityExportHistoryActivityVO::getActivityId).filter(Objects::nonNull).collect(Collectors.toSet());
        Set<String> visible = activityRepository.findAllById(ids).stream()
                .filter(a -> !Boolean.TRUE.equals(a.getIsDeleted()) && permissions.access(a, userId).export())
                .map(Activity::getId).collect(Collectors.toSet());
        for (var record : records) {
            var allowed = record.getActivityList().stream().filter(a -> visible.contains(a.getActivityId())).toList();
            record.setActivityList(allowed);
            record.setActivityCount(allowed.size());
            record.setRegistrationCount(allowed.stream().mapToInt(a -> Objects.requireNonNullElse(a.getRegistrationCount(), 0)).sum());
        }
    }

    // 确认后如有授权或名单变化要求重新确认。版本号本身不授予权限。
    private String version(String userId, ExportData data) {
        List<String> keys = new java.util.ArrayList<>();
        keys.add(userId);
        for (var a : data.activities()) keys.add("a:" + a.getId() + ":" + permissions.exportVersion(a, userId));
        for (var row : data.registrations()) keys.add("r:" + row.getId());
        try {
            var digest = java.security.MessageDigest.getInstance("SHA-256");
            return java.util.HexFormat.of().formatHex(digest.digest(String.join("\n", keys)
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    public ActivityExportSummaryVO getExportSummary(String userId, LocalDate startDate, LocalDate endDate) {
        ExportData exportData = loadExportData(userId, startDate, endDate, false);
        var counts = exportData.registrations().stream().collect(Collectors.groupingBy(
                Registration::getActivityId, Collectors.summingInt(row -> 1)));
        var items = exportData.candidates().stream().map(a -> {
            String source = userId.equals(a.getOrganizerId()) ? "owner"
                    : !permissions.scoped() ? "managed" : permissions.access(a, userId).export() ? "once" : "locked";
            return new ActivityExportSummaryVO.ScopeItem(a.getId(), a.getTitle(),
                    a.getStartTime() == null ? "" : a.getStartTime().toLocalDate().toString(), source,
                    "locked".equals(source) ? null : counts.getOrDefault(a.getId(), 0));
        }).toList();
        return ActivityExportSummaryVO.builder()
                .activities(items)
                .singleUseCount((int) items.stream().filter(item -> "once".equals(item.source())).count())
                .scopeVersion(permissions.scoped() ? version(userId, exportData) : null)
                .activityCount(exportData.activities().size())
                .registrationCount(exportData.registrations().size())
                .rangeText(buildRangeText(startDate, endDate))
                .build();
    }

    private ExportData loadExportData(String userId, LocalDate startDate, LocalDate endDate, boolean generating) {
        if (startDate != null && endDate != null && startDate.isAfter(endDate)) {
            throw new BusinessException(400, "开始日期不能晚于结束日期");
        }

        LocalDateTime startTime = startDate == null ? null : startDate.atStartOfDay();
        LocalDateTime endTime = endDate == null ? null : endDate.plusDays(1).atStartOfDay();
        List<Activity> candidates = activityRepository.findExportableActivities(userId, startTime, endTime);
        List<Activity> activities = candidates;
        if (permissions.scoped()) {
            activities = activities.stream().filter(a -> permissions.access(a, userId).export()).toList();
            if (generating) {
                // 候选查询已经加载了实体，按固定顺序加锁并重新读取最新授权。
                activities.stream().sorted(java.util.Comparator.comparing(Activity::getId))
                        .forEach(a -> entityManager.refresh(a, LockModeType.PESSIMISTIC_WRITE));
                for (Activity a : activities) {
                    if (Boolean.TRUE.equals(a.getIsDeleted()) || !permissions.access(a, userId).export()
                            || startTime != null && a.getStartTime().isBefore(startTime)
                            || endTime != null && !a.getStartTime().isBefore(endTime)) {
                        throw new BusinessException(409, "原导出范围已失效，请重新确认");
                    }
                }
            }
        }
        List<String> activityIds = activities.stream().map(Activity::getId).collect(Collectors.toList());
        List<Registration> registrations = activityIds.isEmpty()
                ? Collections.emptyList()
                : registrationRepository.findApprovedExportRegistrationsByActivityIds(activityIds);
        return new ExportData(activities, registrations, candidates);
    }

    private Map<String, User> loadUsers(List<Registration> registrations) {
        Set<String> userIds = registrations.stream()
                .map(Registration::getUserId)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
        if (userIds.isEmpty()) {
            return Collections.emptyMap();
        }
        return userRepository.findAllById(userIds).stream()
                .collect(Collectors.toMap(User::getId, user -> user));
    }

    private byte[] buildSummaryWorkbook(List<Activity> activities,
                                        Map<String, List<Registration>> registrationsByActivityId,
                                        Map<String, User> userById,
                                        LocalDate startDate,
                                        LocalDate endDate) {
        try (Workbook workbook = new XSSFWorkbook(); ByteArrayOutputStream outputStream = new ByteArrayOutputStream()) {
            Sheet sheet = workbook.createSheet("活动明细记录表");
            CellStyle titleStyle = createTitleStyle(workbook);
            CellStyle headerStyle = createHeaderStyle(workbook);
            CellStyle wrapStyle = createWrapStyle(workbook);

            Row titleRow = sheet.createRow(0);
            Cell titleCell = titleRow.createCell(0);
            titleCell.setCellValue("活动明细记录（" + buildTitleRangeText(startDate, endDate) + "）");
            titleCell.setCellStyle(titleStyle);
            sheet.addMergedRegion(new CellRangeAddress(0, 0, 0, SUMMARY_HEADERS.length - 1));

            writeSummaryHeader(sheet, headerStyle);

            int rowIndex = 2;
            int activityIndex = 1;
            for (Activity activity : activities) {
                Map<String, String> groupNameById = parseGroupNames(activity.getGroups());
                List<Registration> registrations = registrationsByActivityId.getOrDefault(activity.getId(), Collections.emptyList());
                List<String> participants = new ArrayList<>();

                int participantIndex = 1;
                for (Registration registration : registrations) {
                    User user = userById.get(registration.getUserId());
                    Map<String, String> customData = parseCustomData(registration.getCustomData());
                    String participant = buildParticipantLine(
                            participantIndex++,
                            customData,
                            registration,
                            user,
                            resolveGroupName(groupNameById, registration.getGroupId())
                    );
                    if (!isBlank(participant)) {
                        participants.add(participant);
                    }
                }

                Row row = sheet.createRow(rowIndex++);
                writeCell(row, 0, activityIndex++);
                writeCell(row, 1, formatActivityDate(activity));
                writeCell(row, 2, participants.size());
                Cell participantCell = row.createCell(3);
                String participantText = String.join("\n", participants);
                participantCell.setCellValue(participantText);
                participantCell.setCellStyle(wrapStyle);

                int lineCount = countTextLines(participantText);
                if (lineCount > 0) {
                    row.setHeightInPoints(calculateParticipantRowHeight(sheet, lineCount));
                }
            }

            sheet.createFreezePane(0, 2);
            sheet.setColumnWidth(0, 2400);
            sheet.setColumnWidth(1, 5200);
            sheet.setColumnWidth(2, 3200);
            sheet.setColumnWidth(3, 24000);
            appendAttendanceSheet(workbook, activities, registrationsByActivityId, userById);

            workbook.write(outputStream);
            return outputStream.toByteArray();
        } catch (IOException e) {
            log.error("生成活动汇总导出文件失败", e);
            throw new BusinessException(500, "生成导出文件失败");
        }
    }

    private void appendAttendanceSheet(Workbook workbook, List<Activity> activities,
                                       Map<String, List<Registration>> registrationsByActivityId,
                                       Map<String, User> userById) {
            Sheet sheet = workbook.createSheet("活动报名明细");
            CellStyle headerStyle = createHeaderStyle(workbook);
            writeDetailHeader(sheet, headerStyle);

            int rowIndex = 1;
            int activityIndex = 1;
            for (Activity activity : activities) {
                Map<String, String> groupNameById = parseGroupNames(activity.getGroups());
                List<Registration> registrations = registrationsByActivityId.getOrDefault(activity.getId(), Collections.emptyList());

                if (registrations.isEmpty()) {
                    Row row = sheet.createRow(rowIndex++);
                    writeCell(row, 0, activityIndex);
                    writeCell(row, 1, activity.getTitle());
                    activityIndex++;
                    continue;
                }

                int registrationIndex = 1;
                boolean enabled = com.activityassistant.util.ActivityStatusUtils.checkinEnabled(activity);
                for (Registration registration : registrations) {
                    User user = userById.get(registration.getUserId());
                    Map<String, String> customData = parseCustomData(registration.getCustomData());
                    Row row = sheet.createRow(rowIndex++);

                    writeCell(row, 0, activityIndex);
                    writeCell(row, 1, activity.getTitle());
                    writeCell(row, 2, registrationIndex++);
                    writeCell(row, 3, resolveGroupName(groupNameById, registration.getGroupId()));
                    writeCell(row, 4, buildDepartmentAndName(customData, registration, user));
                    writeCell(row, 5, formatRegistrationStatus(registration.getStatus()));
                    writeCell(row, 6, enabled ? formatCheckinStatus(registration, registration.getVerificationStatus()) : "无需签到");
                    if (enabled && registration.attendanceTime() != null) {
                        writeCell(row, 7, registration.attendanceTime().toString().replace('T', ' '));
                    }
                }
                activityIndex++;
            }

            for (int i = 0; i < DETAIL_HEADERS.length; i++) {
                sheet.setColumnWidth(i, i == 1 || i == 4 ? 8800 : i >= 6 ? 6200 : 3600);
            }
            sheet.createFreezePane(0, 1);

    }

    private CellStyle createHeaderStyle(Workbook workbook) {
        Font font = workbook.createFont();
        font.setBold(true);
        CellStyle style = workbook.createCellStyle();
        style.setFont(font);
        style.setAlignment(HorizontalAlignment.CENTER);
        style.setVerticalAlignment(VerticalAlignment.CENTER);
        return style;
    }

    private CellStyle createTitleStyle(Workbook workbook) {
        Font font = workbook.createFont();
        font.setBold(true);
        CellStyle style = workbook.createCellStyle();
        style.setFont(font);
        style.setAlignment(HorizontalAlignment.CENTER);
        style.setVerticalAlignment(VerticalAlignment.CENTER);
        return style;
    }

    private CellStyle createWrapStyle(Workbook workbook) {
        CellStyle style = workbook.createCellStyle();
        style.setWrapText(true);
        style.setVerticalAlignment(VerticalAlignment.TOP);
        return style;
    }

    private void writeSummaryHeader(Sheet sheet, CellStyle headerStyle) {
        Row header = sheet.createRow(1);
        for (int i = 0; i < SUMMARY_HEADERS.length; i++) {
            Cell cell = header.createCell(i);
            cell.setCellValue(SUMMARY_HEADERS[i]);
            cell.setCellStyle(headerStyle);
        }
    }

    private void writeDetailHeader(Sheet sheet, CellStyle headerStyle) {
        Row header = sheet.createRow(0);
        for (int i = 0; i < DETAIL_HEADERS.length; i++) {
            Cell cell = header.createCell(i);
            cell.setCellValue(DETAIL_HEADERS[i]);
            cell.setCellStyle(headerStyle);
        }
    }

    private void writeCell(Row row, int column, Object value) {
        Cell cell = row.createCell(column);
        if (value instanceof Number number) {
            cell.setCellValue(number.doubleValue());
            return;
        }
        cell.setCellValue(value == null ? "" : String.valueOf(value));
    }

    private Map<String, String> parseGroupNames(String groupsJson) {
        if (isBlank(groupsJson)) {
            return Collections.emptyMap();
        }
        try {
            JsonNode root = objectMapper.readTree(groupsJson);
            if (!root.isArray()) {
                return Collections.emptyMap();
            }
            Map<String, String> result = new HashMap<>();
            for (JsonNode node : root) {
                String id = textValue(node, "id");
                String name = textValue(node, "name");
                if (!isBlank(id) && !isBlank(name)) {
                    result.put(id, name);
                }
            }
            return result;
        } catch (Exception e) {
            log.warn("解析活动分组失败，异常类型={}", e.getClass().getSimpleName());
            return Collections.emptyMap();
        }
    }

    private Map<String, String> parseCustomData(String customDataJson) {
        if (isBlank(customDataJson)) {
            return Collections.emptyMap();
        }
        try {
            Map<String, Object> parsed = objectMapper.readValue(customDataJson, new TypeReference<LinkedHashMap<String, Object>>() {});
            if (parsed == null) return Collections.emptyMap();
            Map<String, String> result = new HashMap<>();
            parsed.forEach((key, value) -> {
                if (key == null || key.startsWith("_")) {
                    return;
                }
                result.put(key, value == null ? "" : String.valueOf(value).trim());
            });
            return result;
        } catch (Exception e) {
            log.warn("解析报名自定义字段失败，异常类型={}", e.getClass().getSimpleName());
            return Collections.emptyMap();
        }
    }

    private String textValue(JsonNode node, String fieldName) {
        JsonNode value = node.get(fieldName);
        return value == null || value.isNull() ? "" : value.asText("").trim();
    }

    private String resolveGroupName(Map<String, String> groupNameById, String groupId) {
        if (isBlank(groupId)) {
            return "";
        }
        return groupNameById.getOrDefault(groupId, groupId);
    }

    private String buildDepartmentAndName(Map<String, String> customData, Registration registration, User user) {
        String department = firstNonBlank(customData.get("custom_2"), customData.get("所属部门"));
        String name = firstNonBlank(customData.get("custom_1"), customData.get("真实姓名"), registration.getName(), user == null ? null : user.getNickname());
        if (isBlank(department)) {
            return name;
        }
        if (isBlank(name)) {
            return department;
        }
        return department + "-" + name;
    }

    private String buildParticipantLine(int index,
                                        Map<String, String> customData,
                                        Registration registration,
                                        User user,
                                        String groupName) {
        String department = firstNonBlank(customData.get("custom_2"), customData.get("所属部门"));
        String name = firstNonBlank(customData.get("custom_1"), customData.get("真实姓名"), registration.getName(), user == null ? null : user.getNickname());
        String participant = joinNonBlank("-", department, name, groupName);
        if (isBlank(participant)) {
            return "";
        }
        return index + ". " + participant;
    }

    private String formatActivityDate(Activity activity) {
        if (activity == null || activity.getStartTime() == null) {
            return "";
        }
        return ACTIVITY_DATE_FORMATTER.format(activity.getStartTime().toLocalDate());
    }

    private String joinNonBlank(String delimiter, String... values) {
        return java.util.Arrays.stream(values)
                .filter(value -> !isBlank(value))
                .map(String::trim)
                .collect(Collectors.joining(delimiter));
    }

    private int countTextLines(String text) {
        if (isBlank(text)) {
            return 0;
        }
        return text.split("\\R", -1).length;
    }

    private float calculateParticipantRowHeight(Sheet sheet, int lineCount) {
        float defaultHeight = sheet.getDefaultRowHeightInPoints();
        if (lineCount <= 1) {
            return defaultHeight;
        }
        if (lineCount <= 5) {
            return Math.max(defaultHeight, lineCount * 15.0f + 2.0f);
        }
        if (lineCount <= 15) {
            return Math.max(defaultHeight, lineCount * 14.2f + 3.0f);
        }
        return Math.min(409.0f, Math.max(defaultHeight, lineCount * 13.8f + 6.0f));
    }

    private String formatRegistrationStatus(String status) {
        if (status == null) {
            return "";
        }
        return switch (status) {
            case "approved" -> "已通过";
            case "pending" -> "待审核";
            case "rejected" -> "已拒绝";
            case "cancelled" -> "已取消";
            case "removed" -> "已移除";
            default -> status;
        };
    }

    private String formatCheckinStatus(Registration row, String state) {
        if (row.attendanceTime() == null) return "pending".equals(state) ? "待核实" : "未签到";
        return ("approved".equals(state) ? "人工确认 · " : "")
                + ("late".equals(row.attendanceStatus()) ? "迟到" : "准时");
    }

    private String firstNonBlank(String... values) {
        for (String value : values) {
            if (!isBlank(value)) {
                return value.trim();
            }
        }
        return "";
    }

    private boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }

    private String buildFilename(LocalDate startDate, LocalDate endDate) {
        if (startDate == null && endDate == null) {
            return "activity_summary_all.xlsx";
        }
        String start = startDate == null ? "start" : FILE_DATE_FORMATTER.format(startDate);
        String end = endDate == null ? "all" : FILE_DATE_FORMATTER.format(endDate);
        return "activity_summary_" + start + "_" + end + ".xlsx";
    }

    private String buildTitleRangeText(LocalDate startDate, LocalDate endDate) {
        if (startDate == null && endDate == null) {
            return "全部活动";
        }
        String start = startDate == null ? "开始" : TITLE_DATE_FORMATTER.format(startDate);
        String end = endDate == null ? "不限" : TITLE_DATE_FORMATTER.format(endDate);
        return start + "-" + end;
    }

    private String buildRangeText(LocalDate startDate, LocalDate endDate) {
        if (startDate == null && endDate == null) {
            return "全部活动";
        }
        String start = startDate == null ? "最早活动开始日期" : startDate.toString();
        String end = endDate == null ? "不限结束日期" : endDate.toString();
        return start + " 至 " + end;
    }

    public record ExportFile(String filename, byte[] content) {
    }

    private record ExportData(List<Activity> activities, List<Registration> registrations, List<Activity> candidates) {
    }
}
