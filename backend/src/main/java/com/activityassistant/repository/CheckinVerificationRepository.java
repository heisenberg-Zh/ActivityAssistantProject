package com.activityassistant.repository;

import com.activityassistant.model.CheckinVerification;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;
import java.util.Optional;

public interface CheckinVerificationRepository extends JpaRepository<CheckinVerification, Long> {
    Optional<CheckinVerification> findFirstByRegistrationIdOrderBySequenceIdDesc(String registrationId);
    Optional<CheckinVerification> findByRegistrationIdAndStatus(String registrationId, String status);
    List<CheckinVerification> findByRegistrationIdInOrderBySequenceIdDesc(List<String> ids);
    Page<CheckinVerification> findByActivityIdAndStatusNotOrderByReviewedAtDescSequenceIdDesc(
            String activityId, String status, Pageable pageable);
    void deleteByActivityId(String activityId);
}
