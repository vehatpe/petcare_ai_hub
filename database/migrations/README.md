# Database Migrations
This directory contains versioned incremental migrations (003+, etc.).
Executed in alphabetical order by `backend/scripts/migrate.js`.

- `012_Provider_Schedules.sql`: Thêm `Providers.ScheduleCustom` (BIT, mặc định 0) và hai bảng `dbo.ProviderSchedules`, `dbo.ProviderDaysOff` cho lịch làm việc theo tuần và ngày nghỉ của cơ sở.
- `013_Reviews.sql`: Tạo bảng `dbo.Reviews` (`ReviewId`, `BookingId` UNIQUE, `UserId`, `ProviderId`, `Rating` 1–5, `Comment` NVARCHAR(500), `CreatedAt`) và index `IX_Reviews_Provider_Created (ProviderId, CreatedAt DESC)`. Ba khóa ngoại (`Bookings`, `Users`, `Providers`) đều `NO ACTION` để tránh multiple cascade paths; mọi script dọn dẹp phải xóa `Reviews` TRƯỚC `Bookings`/`Users`/`Providers`.
