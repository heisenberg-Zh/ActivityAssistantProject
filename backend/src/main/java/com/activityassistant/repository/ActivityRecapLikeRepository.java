package com.activityassistant.repository;

import com.activityassistant.model.ActivityRecapLike;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ActivityRecapLikeRepository extends JpaRepository<ActivityRecapLike, Long> {
    boolean existsByRecapIdAndUserId(String recapId, String userId);
    long countByRecapId(String recapId);
    void deleteByRecapIdAndUserId(String recapId, String userId);
    void deleteByRecapId(String recapId);
}
