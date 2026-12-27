package com.activityassistant.dto.response;

import java.time.LocalDateTime;

/** 同一事务内保存的结果和本场人数，不向客户端返回线下身份或操作账号 ID。 */
public record ManualArrivalVO(String registrationId, LocalDateTime arrivalTime, LocalDateTime reviewedAt,
                              boolean late, long approvedCount, long checkedCount) {}
