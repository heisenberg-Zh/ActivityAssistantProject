package com.activityassistant.repository;

import com.activityassistant.model.ActivityExportHistory;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface ActivityExportHistoryRepository extends JpaRepository<ActivityExportHistory, String> {

    Page<ActivityExportHistory> findByUserIdOrderByExportedAtDescIdDesc(String userId, Pageable pageable);

    Optional<ActivityExportHistory> findFirstByUserIdOrderByExportedAtDescIdDesc(String userId);
}
