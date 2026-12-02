# Database Migrations
This directory contains versioned incremental migrations (003+, etc.).
Executed in alphabetical order by `backend/scripts/migrate.js`.

- `012_Provider_Schedules.sql`: Thêm `Providers.ScheduleCustom` (BIT, mặc định 0) và hai bảng `dbo.ProviderSchedules`, `dbo.ProviderDaysOff` cho lịch làm việc theo tuần và ngày nghỉ của cơ sở.
