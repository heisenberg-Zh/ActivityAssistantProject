package com.activityassistant.dto.response;

import com.activityassistant.model.CheckinVerification;
import java.time.LocalDateTime;

/** 不返回审核人账号、成员坐标或联系方式。 */
public record VerificationVO(Long id, String name, String issue, String explanation,
                             LocalDateTime requestedAt, String status, LocalDateTime reviewedAt,
                             String reason, LocalDateTime arrivalTime) {
    public static VerificationVO from(CheckinVerification v, String name) {
        return new VerificationVO(v.getSequenceId(), name, v.getIssue(), v.getExplanation(),
                v.getRequestedAt(), v.getStatus(), v.getReviewedAt(), v.getReason(), v.getArrivalTime());
    }
}
