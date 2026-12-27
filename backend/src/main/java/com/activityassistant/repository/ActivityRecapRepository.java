package com.activityassistant.repository;

import com.activityassistant.model.ActivityRecap;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface ActivityRecapRepository extends JpaRepository<ActivityRecap, String> {
    Optional<ActivityRecap> findByActivityId(String activityId);
    Optional<ActivityRecap> findByShareTokenAndStatus(String shareToken, String status);
    @org.springframework.data.jpa.repository.Query("select r.activityId from ActivityRecap r where r.shareToken = :token and r.status = 'PUBLISHED'")
    Optional<String> publishedActivityId(@org.springframework.data.repository.query.Param("token") String token);

    boolean existsByActivityIdAndStatus(String activityId, String status);

    long countByActivityId(String activityId);
}
