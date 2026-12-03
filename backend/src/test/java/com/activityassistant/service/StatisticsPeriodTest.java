package com.activityassistant.service;

import com.activityassistant.exception.BusinessException;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

class StatisticsPeriodTest {

    private final LocalDateTime now = LocalDateTime.of(2026, 12, 1, 14, 30);

    @Test
    void weekStartsOnMondayAndUsesExclusiveEnd() {
        StatisticsPeriod period = StatisticsPeriod.resolve("week", now);
        assertEquals(LocalDateTime.of(2026, 11, 30, 0, 0), period.start());
        assertEquals(LocalDateTime.of(2026, 12, 7, 0, 0), period.end());
    }

    @Test
    void monthAndYearUseCalendarBoundaries() {
        StatisticsPeriod month = StatisticsPeriod.resolve("month", now);
        StatisticsPeriod year = StatisticsPeriod.resolve("year", now);
        assertEquals(LocalDateTime.of(2026, 12, 1, 0, 0), month.start());
        assertEquals(LocalDateTime.of(2027, 1, 1, 0, 0), month.end());
        assertEquals(LocalDateTime.of(2026, 1, 1, 0, 0), year.start());
        assertEquals(LocalDateTime.of(2027, 1, 1, 0, 0), year.end());
    }

    @Test
    void allTimeHasNoBoundariesAndInvalidPeriodIsRejected() {
        StatisticsPeriod all = StatisticsPeriod.resolve("all", now);
        assertNull(all.start());
        assertNull(all.end());
        assertThrows(BusinessException.class, () -> StatisticsPeriod.resolve("quarter", now));
    }
}
