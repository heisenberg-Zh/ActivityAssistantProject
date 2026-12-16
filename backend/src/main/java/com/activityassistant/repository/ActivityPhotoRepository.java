package com.activityassistant.repository;

import com.activityassistant.model.ActivityPhoto;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface ActivityPhotoRepository extends JpaRepository<ActivityPhoto, String> {

    List<ActivityPhoto> findByActivityIdAndDeletedFalseOrderByCreatedAtAsc(String activityId);

    long countByActivityIdAndDeletedFalse(String activityId);

    Optional<ActivityPhoto> findByIdAndActivityIdAndDeletedFalse(String id, String activityId);
}
