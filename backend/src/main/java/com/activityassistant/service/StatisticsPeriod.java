package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;

import static com.activityassistant.constant.ErrorCode.INVALID_PARAMETER;

/** Calendar boundaries for the statistics dashboard, using China Standard Time. */
record StatisticsPeriod(String key, LocalDateTime start, LocalDateTime end, LocalDateTime asOf) {
    static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");

    static StatisticsPeriod resolve(String period, LocalDateTime now) {
        LocalDate today = now.toLocalDate();
        LocalDate startDate;
        LocalDate endDate;
        switch (period) {
            case "week" -> {
                startDate = today.with(DayOfWeek.MONDAY);
                endDate = startDate.plusWeeks(1);
            }
            case "month" -> {
                startDate = today.withDayOfMonth(1);
                endDate = startDate.plusMonths(1);
            }
            case "year" -> {
                startDate = today.withDayOfYear(1);
                endDate = startDate.plusYears(1);
            }
            case "all" -> {
                return new StatisticsPeriod(period, null, null, now);
            }
            default -> throw new BusinessException(INVALID_PARAMETER,
                    "统计周期无效，仅支持 week、month、year、all");
        }
        return new StatisticsPeriod(period, startDate.atStartOfDay(), endDate.atStartOfDay(), now);
    }
}
