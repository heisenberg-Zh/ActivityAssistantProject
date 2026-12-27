package com.activityassistant.repository;

import com.activityassistant.model.Activity;
import com.activityassistant.model.Checkin;
import com.activityassistant.model.Registration;
import com.activityassistant.model.Review;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.LocalDateTime;

/** Aggregated, time-aware queries used by the personal statistics dashboard. */
@Repository
public interface StatisticsQueryRepository extends JpaRepository<Activity, String> {

    @Query("SELECT COUNT(a) FROM Activity a WHERE a.organizerId = :userId AND a.isDeleted = false " +
            "AND (:start IS NULL OR a.createdAt >= :start) AND (:end IS NULL OR a.createdAt < :end)")
    long countCreatedActivities(@Param("userId") String userId,
                                @Param("start") LocalDateTime start,
                                @Param("end") LocalDateTime end);

    @Query("SELECT COUNT(DISTINCT a.id) FROM Registration r JOIN Activity a ON a.id = r.activityId " +
            "WHERE r.userId = :userId AND r.status = 'approved' AND a.isDeleted = false " +
            "AND a.status <> 'cancelled' " +
            "AND (:start IS NULL OR a.startTime >= :start) AND (:end IS NULL OR a.startTime < :end)")
    long countApprovedActivities(@Param("userId") String userId,
                                @Param("start") LocalDateTime start,
                                @Param("end") LocalDateTime end);

    @Query("SELECT COUNT(DISTINCT a.id) FROM Registration r JOIN Activity a ON a.id = r.activityId " +
            "WHERE r.userId = :userId AND r.status = 'approved' AND a.isDeleted = false " +
            "AND a.needCheckin = true AND a.status IN ('published','ongoing','finished') AND a.endTime <= :asOf " +
            "AND (:start IS NULL OR a.startTime >= :start) " +
            "AND (:end IS NULL OR a.startTime < :end)")
    long countCompletedApprovedActivities(@Param("userId") String userId,
                                         @Param("start") LocalDateTime start,
                                         @Param("end") LocalDateTime end,
                                         @Param("asOf") LocalDateTime asOf);

    @Query("SELECT COUNT(DISTINCT a.id) FROM Registration r JOIN Activity a ON a.id = r.activityId " +
            "WHERE r.userId = :userId AND r.status = 'approved' AND r.effectiveTime IS NOT NULL AND a.isDeleted = false " +
            "AND a.needCheckin = true AND a.status IN ('published','ongoing','finished') AND a.endTime <= :asOf " +
            "AND (:start IS NULL OR a.startTime >= :start) " +
            "AND (:end IS NULL OR a.startTime < :end)")
    long countCheckedInCompletedActivities(@Param("userId") String userId,
                                          @Param("start") LocalDateTime start,
                                          @Param("end") LocalDateTime end,
                                          @Param("asOf") LocalDateTime asOf);

    @Query("SELECT COUNT(r) FROM Registration r JOIN Activity a ON a.id = r.activityId " +
            "WHERE a.organizerId = :userId AND a.isDeleted = false AND r.status = 'approved' " +
            "AND (:start IS NULL OR a.createdAt >= :start) AND (:end IS NULL OR a.createdAt < :end)")
    long countSubmittedRegistrationsForCreatedActivities(@Param("userId") String userId,
                                                         @Param("start") LocalDateTime start,
                                                         @Param("end") LocalDateTime end);

    @Query("SELECT COUNT(DISTINCT a.id) FROM Registration r JOIN Activity a ON a.id = r.activityId " +
            "WHERE r.userId = :userId AND r.status = 'approved' AND r.effectiveStatus = 'late' AND a.isDeleted = false " +
            "AND a.needCheckin = true AND a.status IN ('published','ongoing','finished') AND a.endTime <= :asOf " +
            "AND (:start IS NULL OR a.startTime >= :start) " +
            "AND (:end IS NULL OR a.startTime < :end)")
    long countLateCheckins(@Param("userId") String userId, @Param("start") LocalDateTime start,
                           @Param("end") LocalDateTime end, @Param("asOf") LocalDateTime asOf);


    @Query("SELECT COUNT(r) FROM Registration r JOIN Activity a ON a.id = r.activityId " +
            "WHERE a.organizerId = :userId AND a.isDeleted = false AND a.needCheckin = true AND a.status <> 'cancelled' " +
            "AND r.status = 'approved' AND r.effectiveTime IS NULL " +
            "AND EXISTS (SELECT c.id FROM Checkin c WHERE c.registrationId = r.id AND c.activityId = r.activityId AND c.userId = r.userId AND c.isValid = false) " +
            "AND (:start IS NULL OR a.createdAt >= :start) AND (:end IS NULL OR a.createdAt < :end)")
    long countInvalidCheckins(@Param("userId") String userId,
                              @Param("start") LocalDateTime start,
                              @Param("end") LocalDateTime end);

    @Query("SELECT COUNT(r) FROM Review r JOIN Activity a ON a.id = r.activityId " +
            "WHERE a.organizerId = :userId AND a.isDeleted = false AND r.isDeleted = false " +
            "AND (:start IS NULL OR r.createdAt >= :start) AND (:end IS NULL OR r.createdAt < :end)")
    long countReviewsForCreatedActivities(@Param("userId") String userId,
                                         @Param("start") LocalDateTime start,
                                         @Param("end") LocalDateTime end);

    @Query("SELECT AVG(r.rating) FROM Review r JOIN Activity a ON a.id = r.activityId " +
            "WHERE a.organizerId = :userId AND a.isDeleted = false AND r.isDeleted = false " +
            "AND (:start IS NULL OR r.createdAt >= :start) AND (:end IS NULL OR r.createdAt < :end)")
    Double averageRatingForCreatedActivities(@Param("userId") String userId,
                                             @Param("start") LocalDateTime start,
                                             @Param("end") LocalDateTime end);
}
