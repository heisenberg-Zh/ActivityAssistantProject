package com.activityassistant.model;

import jakarta.persistence.*;
import lombok.*;
import java.time.LocalDateTime;

@Entity
@Table(name = "checkin_verifications")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CheckinVerification {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long sequenceId;
    @Column(nullable = false, length = 36)
    private String activityId;
    @Column(nullable = false, length = 36)
    private String registrationId;
    @Column(nullable = false, length = 36)
    private String userId;
    @Column(nullable = false, length = 24)
    private String issue;
    @Column(nullable = false, length = 120)
    private String explanation;
    @Column(nullable = false)
    private LocalDateTime requestedAt;
    @Column(nullable = false, length = 16)
    private String status;
    @Column(length = 36)
    private String reviewedBy;
    private LocalDateTime reviewedAt;
    @Column(length = 80)
    private String reason;
    private LocalDateTime arrivalTime;
    @Column(length = 36)
    private String checkinId;

    public void close(String result, String actor, LocalDateTime now) {
        status = result;
        reviewedBy = actor;
        reviewedAt = now;
    }
}
