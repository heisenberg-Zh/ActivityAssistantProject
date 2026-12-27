package com.activityassistant.repository;

import com.activityassistant.model.Registration;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/**
 * 报名数据访问层
 *
 * @author Claude
 * @since 2025-11-11
 */
@Repository
public interface RegistrationRepository extends JpaRepository<Registration, String>, JpaSpecificationExecutor<Registration> {

    @Query("select r.activityId from Registration r where r.id = :id")
    Optional<String> findActivityIdByRegistrationId(@Param("id") String id);

    interface GroupCount {
        String getGroupId();
        long getApprovedCount();
    }

    @Query("select r.groupId as groupId, count(r) as approvedCount from Registration r " +
           "where r.activityId = :id and r.status = 'approved' group by r.groupId")
    List<GroupCount> approvedCounts(@Param("id") String id);

    /**
     * 根据活动ID和用户ID查询报名记录
     *
     * @param activityId 活动ID
     * @param userId     用户ID
     * @return 报名记录
     */
    Optional<Registration> findByActivityIdAndUserId(String activityId, String userId);

    /**
     * 检查用户是否已报名活动
     *
     * @param activityId 活动ID
     * @param userId     用户ID
     * @return 是否已报名
     */
    boolean existsByActivityIdAndUserId(String activityId, String userId);

    /**
     * 检查用户是否已报名活动（指定状态）
     *
     * @param activityId 活动ID
     * @param userId     用户ID
     * @param status     报名状态
     * @return 是否已报名
     */
    boolean existsByActivityIdAndUserIdAndStatus(String activityId, String userId, String status);

    /**
     * 检查用户是否在活动中存在报名记录（指定多个状态）
     */
    boolean existsByActivityIdAndUserIdAndStatusIn(String activityId, String userId, List<String> statuses);

    /**
     * 查询用户的报名记录（指定多个状态）
     */
    List<Registration> findByUserIdAndStatusIn(String userId, List<String> statuses);

    /**
     * 查询用户在指定活动集合中的报名记录（指定多个状态）
     */
    List<Registration> findByUserIdAndActivityIdInAndStatusIn(String userId, List<String> activityIds, List<String> statuses);

    /**
     * 根据活动ID查询报名列表（分页）
     *
     * @param activityId 活动ID
     * @param pageable   分页参数
     * @return 报名列表
     */
    Page<Registration> findByActivityId(String activityId, Pageable pageable);

    /**
     * 根据活动ID和状态查询报名列表
     *
     * @param activityId 活动ID
     * @param status     报名状态
     * @param pageable   分页参数
     * @return 报名列表
     */
    Page<Registration> findByActivityIdAndStatus(String activityId, String status, Pageable pageable);

    /** 查询签到管理名单：仅包含已通过报名，并按真实签到记录筛选。 */
    @Query("""
            SELECT r
            FROM Registration r
            WHERE r.activityId = :activityId
              AND r.status = 'approved'
              AND (
                :checkinFilter = 'all'
                OR (:checkinFilter = 'unchecked' AND r.effectiveTime IS NULL AND coalesce(r.verificationStatus, '') <> 'pending')
                OR (:checkinFilter = 'pending' AND r.effectiveTime IS NULL AND r.verificationStatus = 'pending')
                OR (:checkinFilter = 'late' AND r.effectiveStatus = 'late')
                OR (:checkinFilter = 'out_of_range' AND r.effectiveTime IS NULL AND EXISTS (SELECT c.id FROM Checkin c WHERE c.registrationId = r.id AND c.activityId = r.activityId AND c.userId = r.userId AND c.isValid = false))
              )
            """)
    Page<Registration> findCheckinManagementPage(
            @Param("activityId") String activityId,
            @Param("checkinFilter") String checkinFilter,
            Pageable pageable
    );

    @Query("""
            SELECT COUNT(r) FROM Registration r WHERE r.activityId = :activityId AND r.status = 'approved'
            AND r.effectiveTime IS NOT NULL
            """)
    long countApprovedWithCheckin(@Param("activityId") String activityId);

    @Query("""
            SELECT COUNT(r) FROM Registration r WHERE r.activityId = :activityId AND r.status = 'approved'
            AND r.effectiveTime IS NULL AND coalesce(r.verificationStatus, '') <> 'pending'
            """)
    long countApprovedWithoutCheckin(@Param("activityId") String activityId);

    @Query("""
            SELECT COUNT(r) FROM Registration r WHERE r.activityId = :activityId AND r.status = 'approved'
            AND r.effectiveStatus = 'late'
            """)
    long countApprovedLateCheckins(@Param("activityId") String activityId);

    @Query("""
            SELECT COUNT(r) FROM Registration r WHERE r.activityId = :activityId AND r.status = 'approved'
            AND r.effectiveTime IS NULL AND EXISTS (SELECT c.id FROM Checkin c WHERE c.registrationId = r.id AND c.activityId = r.activityId AND c.userId = r.userId AND c.isValid = false)
            """)
    long countApprovedOutOfRangeCheckins(@Param("activityId") String activityId);

    @Query("""
            SELECT COUNT(r) FROM Registration r WHERE r.activityId = :activityId AND r.status = 'approved'
            AND r.effectiveTime IS NULL AND r.verificationStatus = 'pending'
            """)
    long countApprovedPending(@Param("activityId") String activityId);

    @Query("""
            SELECT COUNT(r) FROM Registration r WHERE r.activityId = :activityId AND r.status = 'approved'
            AND r.effectiveTime IS NOT NULL AND r.verificationStatus = 'approved'
            """)
    long countApprovedManual(@Param("activityId") String activityId);

    @Query("""
            SELECT COUNT(r) FROM Registration r WHERE r.activityId = :activityId AND r.status = 'approved'
            AND r.effectiveStatus = 'late' AND r.verificationStatus = 'approved'
            """)
    long countApprovedManualLate(@Param("activityId") String activityId);

    /**
     * Query all registrations for export by activity IDs.
     */
    @Query("""
            SELECT r
            FROM Registration r
            WHERE r.activityId IN :activityIds
            ORDER BY r.activityId ASC, r.registeredAt ASC, r.id ASC
            """)
    List<Registration> findExportRegistrationsByActivityIds(@Param("activityIds") List<String> activityIds);

    /**
     * Query approved registrations for summary export by activity IDs.
     */
    @Query("""
            SELECT r
            FROM Registration r
            WHERE r.activityId IN :activityIds
              AND r.status = 'approved'
            ORDER BY r.activityId ASC, r.registeredAt ASC, r.id ASC
            """)
    List<Registration> findApprovedExportRegistrationsByActivityIds(@Param("activityIds") List<String> activityIds);

    /**
     * 查询活动内指定用户的报名记录（单一状态）
     */
    List<Registration> findByActivityIdAndStatusAndUserIdIn(String activityId, String status, List<String> userIds);

    /**
     * 根据用户ID查询报名列表（分页）
     *
     * @param userId   用户ID
     * @param pageable 分页参数
     * @return 报名列表
     */
    Page<Registration> findByUserId(String userId, Pageable pageable);

    /**
     * 根据用户ID和状态查询报名列表
     *
     * @param userId   用户ID
     * @param status   报名状态
     * @param pageable 分页参数
     * @return 报名列表
     */
    Page<Registration> findByUserIdAndStatus(String userId, String status, Pageable pageable);

    /**
     * 统计活动的报名人数（按状态）
     *
     * @param activityId 活动ID
     * @param status     报名状态
     * @return 报名人数
     */
    long countByActivityIdAndStatus(String activityId, String status);

    /**
     * 统计活动的总报名人数
     *
     * @param activityId 活动ID
     * @return 报名人数
     */
    long countByActivityId(String activityId);

    /**
     * 统计用户的报名次数
     *
     * @param userId 用户ID
     * @return 报名次数
     */
    long countByUserId(String userId);

    /**
     * 统计用户在特定状态下的报名次数
     *
     * @param userId 用户ID
     * @param status 报名状态
     * @return 报名次数
     */
    long countByUserIdAndStatus(String userId, String status);

    /**
     * 根据活动ID和分组ID查询报名列表
     *
     * @param activityId 活动ID
     * @param groupId    分组ID
     * @param pageable   分页参数
     * @return 报名列表
     */
    Page<Registration> findByActivityIdAndGroupId(String activityId, String groupId, Pageable pageable);

    /**
     * 统计分组的报名人数
     *
     * @param activityId 活动ID
     * @param groupId    分组ID
     * @return 报名人数
     */
    long countByActivityIdAndGroupId(String activityId, String groupId);

    /**
     * 批量更新报名状态
     *
     * @param ids    报名ID列表
     * @param status 新状态
     * @return 影响的行数
     */
    @Modifying
    @Query("UPDATE Registration r SET r.status = :status WHERE r.id IN :ids")
    int batchUpdateStatus(@Param("ids") List<String> ids, @Param("status") String status);

    /**
     * 删除活动的所有报名记录
     *
     * @param activityId 活动ID
     * @return 影响的行数
     */
    @Modifying
    @Query("DELETE FROM Registration r WHERE r.activityId = :activityId")
    int deleteByActivityId(@Param("activityId") String activityId);

    /**
     * 查询某活动下指定状态的用户ID列表（用于消息通知等）
     */
    @Query("SELECT r.userId FROM Registration r WHERE r.activityId = :activityId AND r.status = :status")
    List<String> findUserIdsByActivityIdAndStatus(@Param("activityId") String activityId, @Param("status") String status);

    /**
     * Query user IDs by activity and multiple statuses for notification scenarios
     */
    @Query("SELECT r.userId FROM Registration r WHERE r.activityId = :activityId AND r.status IN :statuses")
    List<String> findUserIdsByActivityIdAndStatusIn(@Param("activityId") String activityId, @Param("statuses") List<String> statuses);

    /**
     * 查询某系列活动下用户最近一次报名记录
     */
    @Query("""
            SELECT r
            FROM Registration r
            JOIN Activity a ON r.activityId = a.id
            WHERE a.seriesId = :seriesId
              AND r.userId = :userId
              AND r.status IN :statuses
            ORDER BY r.registeredAt DESC
            """)
    List<Registration> findLatestBySeriesIdAndUserId(
            @Param("seriesId") String seriesId,
            @Param("userId") String userId,
            @Param("statuses") List<String> statuses,
            Pageable pageable
    );
}
